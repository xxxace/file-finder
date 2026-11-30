/**
 * 管理助手 · 站点规则模型 + 存储 + 页面内抽取脚本生成
 * ===========================================================================
 * 设计要点（对应 PRD §5 D3/D4、§7）：
 *   - 站点提取逻辑 = 「数据」不是「代码」：每站一条 JSON 规则，字段用**有序候选链**，
 *     运行时依次试、命中即用（把旧 avatar-finder 里 data-src→data-poster→preview 的
 *     手写 fallback 泛化成通用机制）。
 *   - 抽取在**页面内**用 document.querySelector 执行（见 buildExtractScript），
 *     所以不需要 cheerio、也不涉及跨栈 cookie（PRD D1/D4）。
 *   - 存储是明文 JSON（`~/.file-finder/assistant/rules.json`），不走 nedb 加密库：
 *     规则量小、要能手改/导入导出；并发写用串行队列 + tmp→rename 原子写兜住。
 */
import * as fsp from 'node:fs/promises';
import * as fs from 'node:fs';
import path from 'node:path';
import { applyQueryTransform, expandUrl, type QueryTransform } from './urlTemplate';

// 查询词的变换方式原本定义在本文件；为了让 `buildStepScript` 复用模板引擎（且不成环），
// 已搬到 `urlTemplate.ts` —— 这里转出去，既有调用方（`index.ts` 等）的 import 路径不用改。
export { applyQueryTransform };
export type { QueryTransform };

export type CandidateKind = 'css' | 'meta' | 'xpath' | 'regex' | 'script';

/** 单个字段的一次抽取尝试：按顺序依次试，命中即用 */
export interface FieldCandidate {
    kind: CandidateKind;
    /** css: 选择器；meta: meta 的 name/property；xpath: XPath 表达式；regex: 正则；script: JS 函数体/表达式 */
    selector: string;
    /** css/xpath: 取哪个属性（默认 src；'text' 取文本；'bg' 取背景图 url） */
    attr?: string;
    /**
     * `actors` 用：在**同一个节点**上取站内链接的属性（`href`）。
     * 节点自己是 `<a>` 就直接取；否则往下一层找第一个 `<a>` —— 站点两种写法都常见。
     */
    linkAttr?: string;
    /**
     * `true` = 这个候选**收集全部命中值**（`tags` 用）。
     * 缺省保持老行为（只取第一个命中），所以旧规则里的字段语义一个字没变。
     */
    multi?: boolean;
    /** regex: 取第几个捕获组（默认 1） */
    group?: number;
}

export interface FieldRule {
    candidates: FieldCandidate[];
}

/**
 * 采集能力 —— **完成/停止判据按它能干什么来定**，不是一刀切「必须有封面」。
 * 缺省（老规则没写这个字段）= `['cover', 'metadata']`，与改造前行为一致。
 */
export type RuleCapability = 'cover' | 'metadata' | 'actor-avatar';

/**
 * 锁定的 10 项影片字段契约（`work_key` 由 L2 识别器生成，不在这里）。
 * 规则编辑器、抽取脚本、`library.sqlite`、预览详情卡共用这一份定义。
 */
export interface SiteFields {
    cover?: FieldRule;
    title?: FieldRule;
    /** 成对抓取名字与站内链接（`attr: 'text'` + `linkAttr: 'href'`） */
    actors?: FieldRule;
    releaseDate?: FieldRule;
    duration?: FieldRule;
    director?: FieldRule;
    studio?: FieldRule;
    series?: FieldRule;
    /** 类别 / 标签列表（候选带 `multi: true` 才收全部） */
    tags?: FieldRule;
    summary?: FieldRule;
    /** 旧规则兼容：只有单演员字段时合成出一条 `actors` */
    actress?: FieldRule;
    actressLink?: FieldRule;
}

/**
 * 演员头像检索（`actor-avatar` 能力）。
 * 两种模式：① 演员已有 `actor_site_refs` ⇒ 直接抓主页（`profileAvatar`）；
 * ② 否则走搜索列表（`listSelector` 容器 + 项内 name/avatar/link 子选择器）。
 */
export interface ActorSearchSpec {
    listSelector: string;
    nameSelector: string;
    /** 项内名字取哪个属性；缺省 = 文本 */
    nameAttr?: string;
    avatarSelector: string;
    /** 头像取哪个属性；缺省 = `src|data-src` */
    avatarAttr?: string;
    /** 链接在项内哪个子节点上；缺省 = 列表项节点自己 */
    linkSelector?: string;
    /** 链接属性；缺省 `href` */
    linkAttr?: string;
    /** 主页模式：已知 `/star/xxx` 时直接抽这一张 */
    profileAvatar?: FieldRule;
}

/**
 * 动作序列的一步（P3.1 + 扩展）。
 * ⚠️ **有副作用：每步只允许执行一次** —— 与幂等、可反复重试的抽取脚本不同，
 * 绝不能塞进 `runExtract` 的轮询循环。
 */
export type ActionStep =
    | { act: 'type'; selector: string; value: string }   // value 支持 {q}
    | { act: 'click'; selector: string }
    | { act: 'press'; selector?: string; key: string }   // 按键（如 Enter）
    | { act: 'goto'; url: string }                       // 跳转 URL（支持 {q}）
    | { act: 'wait'; selector?: string; ms?: number };

/**
 * 卡口（门槛）的判据：**任一命中**即算"这一页是它"。
 *
 * ⚠️ `css` 要写**容器**（`#age-verify` / `.modal--login`），不是"要点的那个按钮" ——
 * 只写按钮级选择器会在正常页误点（2026-11-27 判据 1）。动作落在容器内（`do`）。
 * `url` / `text` 是抗"类名随机化"的降级判据，别省。
 */
export interface GateWhen { css?: string; url?: string; text?: string }

/**
 * 一条卡口 = 一条可维护的「特征 → 动作」记录。
 * `on` 由**维护者**标注（不是运行时猜）：`auto` 自动过，`human` 停下交给人。
 */
export interface Gate {
    id: string;
    name: string;
    when: GateWhen[];
    on: 'auto' | 'human';
    /** 复用 ActionStep 的动词，不新造动作类型 */
    act?: 'click' | 'type' | 'press' | 'wait';
    /** 容器内目标；`when` 的作用域由调用方拼成选择器列表兜住 */
    do?: string;
    value?: string;
    key?: string;
    hint?: string;
}

/** 一条候选流程。哈希 URL 的站只能靠「搜索 → 点进详情」，直连流程会排在后面 */
export interface Flow { id: string; name?: string; steps: ActionStep[] }

export interface SiteRule {
    id: string;
    name: string;
    enabled: boolean;
    /** 详情页 URL 模板，{q} 为查询词，如 https://www.javbus.com/{q} */
    detailUrl: string;
    /** MVP 统一走隐藏窗口（S1 实测：这是唯一能过 CF 的通道） */
    transport: 'browser';
    needsCookie?: boolean;
    queryTransform?: QueryTransform;
    /**
     * 这个站能干什么（缺省 = `['cover','metadata']`，向后兼容）。
     * 抓取端按任务能力筛站：补封面只问 cover、补资料只问 metadata。
     */
    capabilities?: RuleCapability[];
    /** `actor-avatar` 能力的检索规格 */
    actorSearch?: ActorSearchSpec;
    /** 最近一次试跑是否已通过（仅作 UI 状态展示，不阻塞草稿保存） */
    verified?: boolean;
    verifiedAt?: string;
    /** 动作序列（可空）。缺省 = 行为与现在完全一致（纯 URL 型的站零改动） */
    steps?: ActionStep[];
    /**
     * 自定义抽取脚本（页面内 IIFE 源码，返回 `ExtractedFields`）。
     * 给了它就**完全替代** `fields` 里的选择器 —— 键值对结构的站点（javdb 那种
     * `<strong>键:</strong>` + 值）用函数表达比配 N 条选择器稳，改版只改一处。
     *
     * ⚠️ 返回值必须自带 `imgCount` / `sampleSrcs`（给 0 / [] 即可）：
     *    `isExtractReady` 与试跑面板直接读这两个键，缺了会被当成"没抽到"。
     */
    script?: string;
    /** 卡口库（站级，所有流程共用）。空 ⇒ 执行时一次都不扫，零开销 */
    gates?: Gate[];
    /** 候选流程（按顺序试，第一条抽出封面即胜）。缺省 ⇒ 由 `steps` 包成一条 direct 流程 */
    flows?: Flow[];
    fields: SiteFields;
}

/** 这条规则能不能干这件事（缺省能力 = cover + metadata） */
export function hasCapability(rule: SiteRule, cap: RuleCapability): boolean {
    const caps = rule.capabilities?.length ? rule.capabilities : (['cover', 'metadata'] as RuleCapability[]);
    return caps.includes(cap);
}

/** 规则 → 候选流程。老规则的 `steps` 在这里被包成唯一一条 direct 流程（v1 兼容的唯一入口） */
export function flowsOf(rule: SiteRule): Flow[] {
    if (Array.isArray(rule.flows) && rule.flows.length) {
        return rule.flows.map(f => ({ ...f, steps: Array.isArray(f.steps) ? f.steps : [] }));
    }
    return [{ id: 'direct', steps: Array.isArray(rule.steps) ? rule.steps : [] }];
}

export type ActorGender = 'female' | 'male' | 'unknown';

export interface ExtractedActor {
    name: string;
    link?: string;
    gender?: ActorGender;
}

/**
 * 从页面抽出的原始字段值（试跑面板要显示这些）。
 * 与 `SiteFields` 一一对应；`imgCount` / `sampleSrcs` 只用于排查"页面取到没"。
 */
export interface ExtractedFields {
    cover?: string;
    title?: string;
    actors?: ExtractedActor[];
    releaseDate?: string;
    duration?: string;
    director?: string;
    studio?: string;
    series?: string;
    tags?: string[];
    summary?: string;
    /** 页面 <img> 数量与样例（排查"页面取到没 / 选择器对不对"用） */
    imgCount: number;
    sampleSrcs: string[];
}

/** 抽取模式（由 `capabilities` 推出的**任务**视角，不是规则视角） */
export type ExtractMode = 'cover' | 'metadata' | 'cover+metadata';

/**
 * 这批字段算不算「抓够了」—— 决定轮询在什么时候停。
 *
 * ⚠️ 这是**解除单柱死锁**的那一处：原先所有站点一律 `!!f.cover` 才算命中，
 * 素人片 / FC2 页面天然没有演员或系列，补资料的站点永远等不到"命中"，
 * 把备用站点一轮一轮耗尽。现在按任务能力判：
 *   - `cover`           → 抓到封面即满足；
 *   - `metadata`        → `title` + 至少 1 项有效详情（演员/日期/片长/导演/片商/系列/标签/简介）；
 *   - `cover+metadata`  → 有封面就算主目标达成（顺带落本次已抽到的全部字段）。
 */
export function isExtractReady(fields: ExtractedFields | null | undefined, mode: ExtractMode): boolean {
    if (!fields) return false;
    const hasCover = !!fields.cover;
    if (mode === 'cover') return hasCover;
    const metaReady = metadataReady(fields);
    if (mode === 'metadata') return metaReady;
    return hasCover || metaReady;
}

function nonEmptyList(v: unknown): string[] {
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()) : [];
}

/**
 * 「页面抽到可用的资料了吗」—— 只决定**轮询什么时候停**，不决定"够不够"。
 *
 * ⚠️ 保持宽松是故意的：这个判据要的是"页面渲染出来了"，等太久纯属浪费预算。
 *    用它的地方是 `isExtractReady`（轮询）与 `markMetaComplete`。
 * ⚠️ "够不够齐"是另一回事 —— 半残记录不靠这里拦，靠**只让全字段源参与补资料**
 *    （见 `index.ts` 的 `withBuiltinSources`），以及待补清单兜底。
 */
export function metadataReady(fields: ExtractedFields): boolean {
    if (!fields.title) return false;
    return Boolean(
        (fields.actors?.length ?? 0) > 0
        || fields.releaseDate
        || fields.duration
        || fields.director
        || fields.studio
        || fields.series
        || nonEmptyList(fields.tags).length > 0
        || fields.summary,
    );
}

/** 把 `YYYY/MM/DD`、`2020年1月1日`、`2020.01.01` 统一成 `YYYY-MM-DD`；认不出就原样返回 */
export function normalizeReleaseDate(raw?: string): string | undefined {
    if (!raw) return undefined;
    const m = /(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]?\s*(\d{1,2})?/.exec(raw);
    if (!m) return raw.trim() || undefined;
    const y = m[1];
    const mo = m[2].padStart(2, '0');
    const d = (m[3] ?? '1').padStart(2, '0');
    return `${y}-${mo}-${d}`;
}

/** 老规则只有 `actress` / `actressLink` 时，合成一条 `actors`（单人或空） */
export function actorsOf(fields: ExtractedFields): ExtractedActor[] {
    if (fields.actors?.length) return fields.actors;
    return [];
}

/** 封面黑名单：抽到这些路径的图不算封面（否则会把站点 logo 当命中——S1 的假阳性教训） */
const COVER_BLACKLIST = 'logo|theme|banner|spinner|placeholder|icon|1px|pixel|loading|ajax|sprite';

/**
 * 生成一段**在页面内执行**的抽取脚本，返回 ExtractedFields。
 * 候选链按 kind 分派：css / meta / regex；封面额外过黑名单。
 */
/**
 * 一条规则该用哪段抽取脚本 —— **试跑与实际抓取共用这一个出口**。
 *
 * 不共用的话会出现最难受的一类 bug：试跑面板一切正常，真跑却全是空，
 * 因为两条路各拿了一份脚本（2026-11-27 的教训）。
 */
export function buildRuleScript(rule: SiteRule): string {
    return rule.script && rule.script.trim() ? rule.script : buildExtractScript(rule.fields);
}

export function buildExtractScript(fields: SiteFields): string {
    return `(function(){
      var FIELDS = ${JSON.stringify(fields)};
      var BAD = new RegExp(${JSON.stringify(COVER_BLACKLIST)}, 'i');
      function rawSrc(el){
        if(!el) return '';
        var s = el.getAttribute('src') || el.getAttribute('data-src') || el.getAttribute('data-original') || el.getAttribute('data-404-fallback') || '';
        if(!s && el.getAttribute('srcset')) s = el.getAttribute('srcset').split(',')[0].trim().split(' ')[0];
        if(s && s.indexOf('//')===0) s = 'https:' + s;
        return s;
      }
      function extractBg(el){
        try {
          var bg = (el.style && el.style.backgroundImage) || getComputedStyle(el).backgroundImage || '';
          var m = /url\\(\\s*["']?([^"')]+)["']?\\s*\\)/i.exec(bg);
          return m ? m[1].trim() : '';
        } catch(e){ return ''; }
      }
      function looksUrl(v){
        if(!v) return false;
        if(/^data:/i.test(v)) return true;
        return !/[\\s{};()'"]/.test(v);
      }
      function abs(v){
        if(!v) return '';
        if(/^(https?:|data:|blob:)/i.test(v)) return v;
        if(v.indexOf('//')===0) return 'https:' + v;
        try { return new URL(v, document.baseURI).href; } catch(e) { return v; }
      }
      function validVal(v, opts){
        if(!v) return '';
        var isCover = !!(opts && opts.cover), isUrl = !!(opts && opts.url);
        if(isUrl && !looksUrl(v)) return '';
        if(isUrl) v = abs(v);
        if(isCover && BAD.test(v)) return '';
        return v;
      }
      function readElAttr(el, attrSpec, opts){
        if(!el) return '';
        var A = attrSpec || 'src';
        if(A === 'text') return validVal((el.textContent||'').trim(), opts);
        if(A === 'html') return validVal((el.innerHTML||'').trim(), opts);
        if(A === 'bg') return validVal(extractBg(el), opts);
        var keys = A.split('|');
        for(var i=0;i<keys.length;i++){
          var k = keys[i].replace(/^\\s+|\\s+$/g,'');
          var v = '';
          if(k === 'bg') v = extractBg(el);
          else if(k === 'style') {
            var st = el.getAttribute('style') || '';
            var sm = /url\\(\\s*["']?([^"')]+)["']?\\s*\\)/i.exec(st);
            v = sm ? sm[1].trim() : st;
          } else {
            v = el.getAttribute(k) || '';
            if(k === 'srcset' && v) v = v.split(',')[0].replace(/\\s+/g,' ').trim().split(' ')[0];
          }
          var ok = validVal(v, opts);
          if(ok) return ok;
        }
        return '';
      }
      function docsList(){
        var list = [document];
        try {
          var frames = document.querySelectorAll('iframe');
          for(var i=0;i<frames.length && i<5;i++){
            try { if(frames[i].contentDocument) list.push(frames[i].contentDocument); } catch(e){}
          }
        } catch(e){}
        return list;
      }
      function tryCss(c, opts){
        var docs = docsList();
        for(var d=0; d<docs.length; d++){
          var els = docs[d].querySelectorAll(c.selector);
          for(var i=0; i<els.length && i<20; i++){
            var v = readElAttr(els[i], c.attr, opts);
            if(v) return v;
          }
        }
        return '';
      }
      function tryXpath(c, opts){
        var docs = docsList();
        for(var d=0; d<docs.length; d++){
          try {
            var snap = docs[d].evaluate(c.selector, docs[d], null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
            for(var i=0; i<snap.snapshotLength && i<20; i++){
              var n = snap.snapshotItem(i);
              if(!n) continue;
              var v = '';
              if(n.nodeType === 1) v = readElAttr(n, c.attr, opts);
              else v = validVal((n.textContent || n.nodeValue || '').trim(), opts);
              if(v) return v;
            }
          } catch(e){}
        }
        return '';
      }
      function tryMeta(c, opts){
        var el = document.querySelector('meta[name="'+c.selector+'"],meta[property="'+c.selector+'"]');
        return validVal(el ? (el.getAttribute('content')||'').trim() : '', opts);
      }
      function tryRegex(c, opts){
        var m = new RegExp(c.selector, 'i').exec(document.documentElement.outerHTML);
        if(!m) return '';
        return validVal((m[c.group||1]||'').trim(), opts);
      }
      function tryScript(c, opts){
        var code = String(c.selector || '').trim();
        if(!code) return '';
        var fn;
        try {
          fn = /\breturn\b/.test(code) ? new Function('doc', 'win', code) : new Function('doc', 'win', 'return (' + code + ')');
        } catch(e){
          try { fn = new Function('doc', 'win', code); } catch(e2){ return ''; }
        }
        var r = fn(document, window);
        return validVal(r == null ? '' : String(r).trim(), opts);
      }
      function runField(fr, opts){
        if(!fr || !fr.candidates) return '';
        for(var i=0;i<fr.candidates.length;i++){
          var c = fr.candidates[i], v = '';
          try {
            v = c.kind==='css' ? tryCss(c, opts)
              : c.kind==='meta' ? tryMeta(c, opts)
              : c.kind==='xpath' ? tryXpath(c, opts)
              : c.kind==='regex' ? tryRegex(c, opts)
              : c.kind==='script' ? tryScript(c, opts) : '';
          } catch(e){ v=''; }
          if(v) return v;
        }
        return '';
      }
      /** 取一个节点的全部命中（css / xpath），最多 40 个 */
      function nodesOf(c){
        var out = [];
        try {
          if(c.kind==='css'){
            var q = document.querySelectorAll(c.selector);
            for(var i=0;i<q.length && i<40;i++) out.push(q[i]);
          } else if(c.kind==='xpath'){
            var snap = document.evaluate(c.selector, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
            for(var j=0;j<snap.snapshotLength && j<40;j++){
              var n = snap.snapshotItem(j);
              if(n && n.nodeType===1) out.push(n);
              else if(n && n.textContent) out.push(n);
            }
          }
        } catch(e){}
        return out;
      }
      /** 多值字段（tags）：候选带 multi 才收全部，否则保持"只取第一个"的老语义 */
      function runMulti(fr, opts){
        if(!fr || !fr.candidates) return [];
        for(var i=0;i<fr.candidates.length;i++){
          var c = fr.candidates[i], vals = [];
          if(c.multi){
            var nodes = nodesOf(c);
            for(var k=0;k<nodes.length;k++){
              var v = nodes[k].nodeType===1 ? readElAttr(nodes[k], c.attr || 'text', opts) : validVal((nodes[k].textContent||'').trim(), opts);
              if(v) vals.push(v);
            }
          } else {
            var one = runField({candidates:[c]}, opts);
            if(one) vals.push(one);
          }
          if(vals.length){
            var seen = Object.create(null), uniq = [];
            for(var m=0;m<vals.length;m++){ if(!seen[vals[m]]){ seen[vals[m]]=1; uniq.push(vals[m]); } }
            return uniq;
          }
        }
        return [];
      }
      /** 同一节点上的链接：自己带就取自己，否则往下找第一个 <a>（站点两种写法都常见） */
      function readLink(el, spec){
        if(!el || !spec) return '';
        var v = el.getAttribute(spec) || '';
        if(v) return abs(v);
        var a = null;
        try { a = el.querySelector && el.querySelector('a'); } catch(e){}
        if(a){ v = a.getAttribute(spec) || ''; if(v) return abs(v); }
        return '';
      }
      /**
       * 成对抽演员：名字与链接**取自同一个节点**，所以永远不会错位。
       * 某一项没有链接也照样收（素人站常见），只是 link 为空。
       */
      function runActors(fr){
        if(!fr || !fr.candidates) return [];
        for(var i=0;i<fr.candidates.length;i++){
          var c = fr.candidates[i], list = [], seenIdx = Object.create(null);
          var nodes = nodesOf(c);
          for(var k=0;k<nodes.length;k++){
            var el = nodes[k];
            if(el.nodeType!==1) continue;
            var name = readElAttr(el, c.attr || 'text', null);
            if(!name) continue;
            var link = c.linkAttr ? readLink(el, c.linkAttr) : '';
            var existing = seenIdx[name];
            if(existing !== undefined){
              if(link && !list[existing].link) list[existing].link = link;
              continue;
            }
            seenIdx[name] = list.length;
            list.push(link ? { name: name, link: link } : { name: name });
          }
          if(list.length) return list;
        }
        return [];
      }
      var actors = runActors(FIELDS.actors);
      if(!actors.length){
        var aName = runField(FIELDS.actress, null);
        var aLink = runField(FIELDS.actressLink, {url:true});
        if(aName) actors = [aLink ? { name: aName, link: aLink } : { name: aName }];
        else if(aLink) actors = [{ name: '', link: aLink }];
      }
      var out = {
        cover: runField(FIELDS.cover, {cover:true, url:true}),
        title: runField(FIELDS.title, null),
        actors: actors,
        releaseDate: runField(FIELDS.releaseDate, null),
        duration: runField(FIELDS.duration, null),
        director: runField(FIELDS.director, null),
        studio: runField(FIELDS.studio, null),
        series: runField(FIELDS.series, null),
        tags: runMulti(FIELDS.tags, null),
        summary: runField(FIELDS.summary, null),
        imgCount: document.images.length,
        sampleSrcs: []
      };
      for(var k=0;k<document.images.length && out.sampleSrcs.length<8;k++){
        var s = rawSrc(document.images[k]);
        if(s) out.sampleSrcs.push(s.slice(0,200));
      }
      return out;
    })()`;
}

/**
 * 演员搜索列表的抽取脚本（`actor-avatar` 能力的记忆模式）。
 *
 * 与 `buildExtractScript` 分开的原因：它是**列表**语义 —— 要一次拿到整页候选
 * （名字 / 头像 / 站内链接），匹配交给 L2 的 `textNormalize` 做简繁日汉字对齐，
 * 而不是在页面里判"哪个是目标"。判据留在 Node 侧才可测、可复算。
 */
export function buildActorListExtractScript(spec: ActorSearchSpec): string {
    return `(function(){
      var SPEC = ${JSON.stringify(spec)};
      function abs(v){
        if(!v) return '';
        if(/^(https?:|data:|blob:)/i.test(v)) return v;
        if(v.indexOf('//')===0) return 'https:' + v;
        try { return new URL(v, document.baseURI).href; } catch(e) { return v; }
      }
      function read(node, sel, attr){
        if(!node) return '';
        var el = sel ? node.querySelector(sel) : node;
        if(!el) return '';
        var a = attr || 'text';
        if(a === 'text') return (el.textContent || '').trim();
        var v = '';
        var keys = a.split('|');
        for(var i=0;i<keys.length;i++){
          var k = keys[i].replace(/^\\s+|\\s+$/g,'');
          v = el.getAttribute(k) || '';
          if(k === 'srcset' && v) v = v.split(',')[0].replace(/\\s+/g,' ').trim().split(' ')[0];
          if(v) break;
        }
        if(!v && a.indexOf('src') >= 0){
          var s = el.getAttribute('srcset');
          if(s) v = s.split(',')[0].replace(/\\s+/g,' ').trim().split(' ')[0];
        }
        return abs(v.replace(/^\\s+|\\s+$/g,''));
      }
      var out = { items: [], imgCount: document.images.length, sampleSrcs: [], rendered: false };
      try {
        var list = document.querySelectorAll(SPEC.listSelector);
        for(var i=0;i<list.length && i<40;i++){
          var node = list[i];
          var name = read(node, SPEC.nameSelector, SPEC.nameAttr);
          var avatar = read(node, SPEC.avatarSelector, SPEC.avatarAttr || 'src|data-src');
          var link = read(node, SPEC.linkSelector || '', SPEC.linkAttr || 'href');
          if(!link){
            // 列表项是容器（div 里包一个 a）时也认：往下找第一个链接
            var aEl = null;
            try { aEl = node.querySelector && node.querySelector('a'); } catch(e){}
            if(aEl) link = read(aEl, '', SPEC.linkAttr || 'href');
          }
          if(!name || !avatar) continue;
          out.items.push({ name: name, avatarUrl: avatar, link: link });
        }
        out.rendered = out.items.length > 0 || (document.readyState === 'complete' && !!document.querySelector('.alert, .empty, footer, #footer, .movie-list'));
      } catch(e){}
      for(var k=0;k<document.images.length && out.sampleSrcs.length<8;k++){
        var src = document.images[k].getAttribute('src') || '';
        if(src) out.sampleSrcs.push(src.slice(0,200));
      }
      return out;
    })()`;
}

/** 演员列表抽取结果（页面 → Node 的中转形状） */
export interface ActorListFields {
    items: { name: string; avatarUrl: string; link: string }[];
    imgCount: number;
    sampleSrcs: string[];
    rendered?: boolean;
}


/**
 * 生成一步动作的页面内脚本。
 *
 * `scope`：卡口动作必须落在 `when` 命中的**容器内**（判据 1）。普通步骤不传。
 * 容器不存在时退回 document —— 但卡口的 `when` 已经命中了才调用，这里只是兜底。
 */
export function buildStepScript(step: ActionStep, query = '', transform?: QueryTransform, scope = ''): string {
    const rootExpr = scope
        ? `(document.querySelector(${JSON.stringify(scope)}) || document)`
        : 'document';

    if (step.act === 'type') {
        const sel = JSON.stringify(step.selector);
        const val = JSON.stringify(expandUrl(step.value || '', query, transform, false));
        return `(function(){
          var root = ${rootExpr};
          var el = root.querySelector(${sel});
          if(!el) return { ok:false, why:'not-found' };
          try { el.focus(); } catch(e){}
          try {
            var d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value');
            if (d && d.set) d.set.call(el, ${val}); else el.value = ${val};
          } catch(e){ el.value = ${val}; }
          try {
            el.dispatchEvent(new Event('input', { bubbles:true }));
            el.dispatchEvent(new Event('change', { bubbles:true }));
          } catch(e){}
          return { ok:true };
        })()`;
    }
    if (step.act === 'click') {
        const sel = JSON.stringify(step.selector);
        return `(function(){
          var root = ${rootExpr};
          var el = root.querySelector(${sel});
          if(!el) return { ok:false, why:'not-found' };
          try { el.scrollIntoView({ block:'center', inline:'center' }); } catch(e){}
          try { el.click(); } catch(e){}
          return { ok:true };
        })()`;
    }
    if (step.act === 'press') {
        const sel = step.selector ? JSON.stringify(step.selector) : 'null';
        const key = JSON.stringify(step.key || 'Enter');
        return `(function(){
          var root = ${rootExpr};
          var el = ${sel} ? root.querySelector(${sel}) : document.activeElement;
          if(!el) return { ok:false, why:'not-found' };
          try { el.focus(); } catch(e){}
          var k = ${key};
          var init = { key: k, code: k === 'Enter' ? 'Enter' : k, keyCode: k === 'Enter' ? 13 : 0, which: k === 'Enter' ? 13 : 0, bubbles: true, cancelable: true };
          var notCancelled = el.dispatchEvent(new KeyboardEvent('keydown', init));
          el.dispatchEvent(new KeyboardEvent('keypress', init));
          el.dispatchEvent(new KeyboardEvent('keyup', init));
          if(k === 'Enter' && notCancelled && el.form) {
            try {
              if(typeof el.form.requestSubmit === 'function') el.form.requestSubmit();
              else el.form.submit();
            } catch(e){}
          }
          return { ok:true };
        })()`;
    }
    if (step.act === 'goto') {
        return JSON.stringify(expandUrl(step.url || '', query, transform));
    }
    const sel = step.selector ? JSON.stringify(step.selector) : 'null';
    const ms = Number(step.ms) > 0 ? Number(step.ms) : 8000;
    return `(async function(){
      var root = ${rootExpr};
      var SEL = ${sel}, MS = ${ms};
      if(!SEL){ await new Promise(function(r){ setTimeout(r, MS); }); return { ok:true }; }
      var t0 = Date.now();
      while (Date.now() - t0 < MS) {
        if (root.querySelector(SEL)) return { ok:true };
        await new Promise(function(r){ setTimeout(r, 200); });
      }
      return { ok:false, why:'timeout' };
    })()`;
}

/**
 * 预置站点规则。
 * - javbus：S1 实测**真命中**（封面 /pics/cover/*.jpg），默认启用。
 * - 其余来自旧 avatar-finder 的 parserMap（真实用过的选择器），但 S1 暴露：
 *   freejavbt/javdock 当前选择器抽到 logo、javwine/javtext 查询方式不对、onejav CF 待破。
 *   故一律 `enabled:false`，等 Phase 1-3 用「规则试跑闸门」按站校准后再开。
 */
export const PRESET_RULES: SiteRule[] = [
    {
        id: 'javbus', name: 'javbus', enabled: true, transport: 'browser',
        detailUrl: 'https://www.javbus.com/{q}',
        capabilities: ['cover', 'metadata'],
        fields: {
            cover: { candidates: [
                { kind: 'css', selector: '.movie .photo-frame img', attr: 'src' },
                { kind: 'css', selector: '.screencap .bigImage img', attr: 'src' },
                { kind: 'css', selector: '.movie img', attr: 'src' },
                { kind: 'meta', selector: 'og:image' },
            ] },
            title: { candidates: [
                { kind: 'css', selector: '.movie .photo-info h3', attr: 'text' },
                { kind: 'meta', selector: 'og:title' },
                { kind: 'css', selector: 'h3', attr: 'text' },
            ] },
            // 成对：名字与链接来自同一个 `<a>` ⇒ 多演员时也不会错位。
            // 优先只认 `/star/` 链接（演员列在那半栏里），避免把"導演/片商"当演员。
            actors: { candidates: [
                { kind: 'css', selector: '.movie-information .col-md-9 a[href*="/star/"]', attr: 'text', linkAttr: 'href' },
                { kind: 'css', selector: '.star-name a', attr: 'text', linkAttr: 'href' },
                { kind: 'css', selector: '.movie-information a[href*="/star/"]', attr: 'text', linkAttr: 'href' },
            ] },
            // 「标题: 值」型字段用 XPath 认标签（站点会给简繁两套写法，两条都留）
            releaseDate: { candidates: [
                { kind: 'xpath', selector: '//span[contains(.,"發行日期")]/following-sibling::text()[1]', attr: 'text' },
                { kind: 'xpath', selector: '//span[contains(.,"发行日期")]/following-sibling::text()[1]', attr: 'text' },
            ] },
            duration: { candidates: [
                { kind: 'xpath', selector: '//span[contains(.,"長度")]/following-sibling::text()[1]', attr: 'text' },
                { kind: 'xpath', selector: '//span[contains(.,"长度")]/following-sibling::text()[1]', attr: 'text' },
            ] },
            director: { candidates: [
                { kind: 'xpath', selector: '//span[contains(.,"導演")]/following::a[1]', attr: 'text' },
                { kind: 'xpath', selector: '//span[contains(.,"导演")]/following::a[1]', attr: 'text' },
            ] },
            studio: { candidates: [
                { kind: 'xpath', selector: '//span[contains(.,"製作商")]/following::a[1]', attr: 'text' },
                { kind: 'xpath', selector: '//span[contains(.,"制作商")]/following::a[1]', attr: 'text' },
            ] },
            series: { candidates: [
                { kind: 'xpath', selector: '//span[contains(.,"系列")]/following::a[1]', attr: 'text' },
            ] },
            tags: { candidates: [
                // ⚠️ 这版页面上的两个坑（2026-11-28 实测）：
                //  1. `a.genre` 一条都匹配不到 —— 带 genre 类的是外层 `span`，不是 `a`；
                //  2. `.movie-information` 这个父容器**根本不存在**了（改版），任何带它的选择器全废。
                // 而且 `span.genre a` 会把演员链接一起捞进来（演员的 `<a>` 也在同一种容器里），
                // 所以必须再按 href 筛一次。
                { kind: 'css', selector: 'span.genre a[href*="/genre/"]', attr: 'text', multi: true },
                { kind: 'css', selector: 'a[href*="javbus.com/genre/"]', attr: 'text', multi: true },
                { kind: 'css', selector: 'span.genre a', attr: 'text', multi: true },
                { kind: 'xpath', selector: '//span[contains(.,"類別")]/following-sibling::a', attr: 'text', multi: true },
            ] },
            summary: { candidates: [
                { kind: 'meta', selector: 'description' },
                { kind: 'meta', selector: 'og:description' },
            ] },
        },
    },
    {
        /**
         * 演员头像检索（原来 `javbus.ts` 私有爬虫负责的那件事）。
         * 单独一条规则：URL 语义与"作品详情页"完全不同（`searchstar/{q}`），
         * 混在 javbus 主规则里只能靠 if 分支区分 —— 那就又回到第二套链路。
         */
        id: 'javbus-star', name: 'javbus 演员头像', enabled: true, transport: 'browser',
        detailUrl: 'https://www.javbus.com/searchstar/{q}',
        capabilities: ['actor-avatar'],
        fields: {},
        actorSearch: {
            listSelector: '.avatar-box',
            nameSelector: 'span',
            avatarSelector: 'img',
            avatarAttr: 'src|data-src',
            linkAttr: 'href',
            profileAvatar: { candidates: [
                { kind: 'css', selector: '.avatar-box img', attr: 'src|data-src' },
                { kind: 'css', selector: '.container .avatar img', attr: 'src|data-src' },
                { kind: 'meta', selector: 'og:image' },
            ] },
        },
    },
    {
        id: 'freejavbt', name: 'freejavbt', enabled: false, transport: 'browser',
        detailUrl: 'https://freejavbt.com/{q}',
        capabilities: ['cover'],
        fields: { cover: { candidates: [
            { kind: 'css', selector: '.video-cover', attr: 'data-src' },
            { kind: 'css', selector: '#player0', attr: 'data-poster' },
            { kind: 'meta', selector: 'og:image' },
        ] } },
    },
    {
        id: 'javwine', name: 'javwine', enabled: false, transport: 'browser',
        detailUrl: 'https://jav.wine/{q}',
        capabilities: ['cover'],
        fields: { cover: { candidates: [
            { kind: 'regex', selector: 'url\\(\\s*["\']?([^"\')]+)["\']?\\s*\\)', group: 1 },
            { kind: 'meta', selector: 'og:image' },
        ] } },
    },
    {
        id: 'javdock', name: 'javdock', enabled: false, transport: 'browser',
        detailUrl: 'https://www3.javdock.com/zh/video/{q}',
        capabilities: ['cover'],
        fields: { cover: { candidates: [
            { kind: 'css', selector: '.data-no-lazy.lazyloaded', attr: 'data-404-fallback' },
            { kind: 'meta', selector: 'og:image' },
        ] } },
    },
    {
        id: 'onejav', name: 'onejav', enabled: false, transport: 'browser',
        detailUrl: 'https://onejav.com/torrent/{q}',
        queryTransform: 'strip-dash',
        capabilities: ['cover'],
        fields: { cover: { candidates: [
            { kind: 'css', selector: '.column .image', attr: 'src' },
            { kind: 'meta', selector: 'og:image' },
        ] } },
    },
];

// ---------------------------------------------------------------------------
// 存储：内存态 + 串行写队列 + 原子写
// ---------------------------------------------------------------------------

const FILE_STORE = new Map<string, SiteRule[]>();
const WRITE_CHAINS = new Map<string, Promise<unknown>>();

function rulesPath(dataDir: string): string {
    return path.join(dataDir, 'assistant', 'rules.json');
}

function queueWrite(file: string, task: () => Promise<void>): Promise<void> {
    const prev = WRITE_CHAINS.get(file) ?? Promise.resolve();
    const next = prev.then(task, task);
    WRITE_CHAINS.set(file, next.catch(() => undefined));
    return next;
}

async function atomicWrite(file: string, text: string): Promise<void> {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    await fsp.writeFile(tmp, text, 'utf8');
    await fsp.rename(tmp, file);
}

export async function loadRules(dataDir: string): Promise<SiteRule[]> {
    const cached = FILE_STORE.get(dataDir);
    if (cached) return cached;

    const file = rulesPath(dataDir);
    let rules: SiteRule[] = [];
    let existed = true;
    if (fs.existsSync(file)) {
        try {
            const parsed: unknown = JSON.parse(await fsp.readFile(file, 'utf8'));
            rules = Array.isArray(parsed) ? (parsed as SiteRule[]) : [];
        } catch {
            rules = PRESET_RULES.map(r => ({ ...r }));
        }
    } else {
        existed = false;
        rules = PRESET_RULES.map(r => ({ ...r }));
    }

    FILE_STORE.set(dataDir, rules);
    if (!existed) {
        await queueWrite(file, () => atomicWrite(file, JSON.stringify(rules, null, 2)));
    }
    return rules;
}

export async function saveRule(dataDir: string, rule: SiteRule): Promise<SiteRule[]> {
    const rules = await loadRules(dataDir);
    const i = rules.findIndex(r => r.id === rule.id);
    if (i >= 0) rules[i] = rule; else rules.push(rule);
    FILE_STORE.set(dataDir, rules);
    await queueWrite(rulesPath(dataDir), () => atomicWrite(rulesPath(dataDir), JSON.stringify(rules, null, 2)));
    return rules;
}

export async function deleteRule(dataDir: string, id: string): Promise<SiteRule[]> {
    const rules = (await loadRules(dataDir)).filter(r => r.id !== id);
    FILE_STORE.set(dataDir, rules);
    await queueWrite(rulesPath(dataDir), () => atomicWrite(rulesPath(dataDir), JSON.stringify(rules, null, 2)));
    return rules;
}

export async function reorderRules(dataDir: string, ids: string[]): Promise<SiteRule[]> {
    const rules = await loadRules(dataDir);
    const byId = new Map(rules.map(r => [r.id, r]));
    const next: SiteRule[] = [];
    for (const id of ids) {
        const r = byId.get(id);
        if (r) { next.push(r); byId.delete(id); }
    }
    for (const r of byId.values()) next.push(r);
    FILE_STORE.set(dataDir, next);
    await queueWrite(rulesPath(dataDir), () => atomicWrite(rulesPath(dataDir), JSON.stringify(next, null, 2)));
    return next;
}

/**
 * 并入外部导入的站点规则（只增不删：本地已有同 id 规则保持不动，缺失的追加）。
 */
export async function mergeRules(dataDir: string, incoming: unknown[]): Promise<number> {
    if (!Array.isArray(incoming) || incoming.length === 0) return 0;

    const rules = await loadRules(dataDir);
    const existingIds = new Set(rules.map(r => r.id));
    let added = 0;

    for (const item of incoming) {
        if (!item || typeof item !== 'object') continue;
        const rule = item as Partial<SiteRule>;
        if (
            typeof rule.id !== 'string' || !rule.id.trim()
            || typeof rule.name !== 'string'
            || typeof rule.detailUrl !== 'string'
            || !rule.fields || typeof rule.fields !== 'object'
        ) {
            continue;
        }
        if (existingIds.has(rule.id)) continue;
        existingIds.add(rule.id);
        rules.push(rule as SiteRule);
        added += 1;
    }

    if (added > 0) {
        FILE_STORE.set(dataDir, rules);
        await queueWrite(rulesPath(dataDir), () => atomicWrite(rulesPath(dataDir), JSON.stringify(rules, null, 2)));
    }
    return added;
}
