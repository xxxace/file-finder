/**
 * javdb 站点适配器（元数据抓取）
 * ===========================================================================
 * **为什么是固定函数，而不是规则里的 CSS 选择器**：javdb 的字段是
 * `<strong>键:</strong>` + 值的键值对结构，用选择器等于给每个字段配一条路径，
 * 站一改版要改 N 条；按键名扫一遍 `.panel-block` 只改一处。
 *
 * 两步流程：**搜索拿站内 id（`/v/xxxx`）→ 详情页抽字段**。
 * ⚠️ 站内 id 与番号**无关**（是一串随机字符），不能拿番号直接拼详情页 URL。
 *
 * ⚠️ 番号在 `h2.title.is-4` 的**第一个 `strong`**，标题在 `strong.current-title`。
 *    两个分开取：第一个 strong 在部分页面是空壳。
 * ⚠️ 封面不进请求：`covers/<id 前两位>/<id>.jpg` 是确定性的，直接算出来。
 * ⚠️ 演员与标签**按链接特征取，不按键名取** —— 键名有繁简/措辞差异，`href` 没有。
 */
import { normalizeCode } from '../textNormalize';
import { metadataReady } from '../rules';
import type { WorkMetadataInput } from '../../libraryRepo';
import type { SiteRule } from '../rules';

export const JAVDB_SITE_ID = 'javdb';
export const JAVDB_ORIGIN = 'https://javdb.com';

export function javdbSearchUrl(query: string): string {
    return `${JAVDB_ORIGIN}/search?q=${encodeURIComponent(query)}&f=all`;
}

export function javdbDetailUrl(id: string): string {
    return `${JAVDB_ORIGIN}/v/${id}`;
}

/** 封面地址是确定性的：`covers/<id 前两位>/<id>.jpg`（实测命中，不发请求） */
export function javdbCoverUrl(id: string): string {
    return `https://c0.jdbstatic.com/covers/${id.slice(0, 2)}/${id}.jpg`;
}

export interface JavdbHit {
    id: string;
    code: string;
    title: string;
}

export interface JavdbMeta {
    code: string;
    title: string;
    releaseDate: string;
    duration: string;
    director: string;
    studio: string;
    publisher: string;
    series: string;
    tags: string[];
    actors: { name: string; link?: string }[];
    /** 抽取层的固定键（脚本恒返回 0 / []），为了让本类型直接兼容 `ExtractedFields` */
    imgCount: number;
    sampleSrcs: string[];
}

const EMPTY_META: JavdbMeta = {
    code: '',
    title: '',
    releaseDate: '',
    duration: '',
    director: '',
    studio: '',
    publisher: '',
    series: '',
    tags: [],
    actors: [],
    imgCount: 0,
    sampleSrcs: [],
};

/**
 * 搜索结果页脚本：把结果卡片的 (id, 番号, 标题) 全带回来，由 Node 侧决定用哪个。
 *
 * ⚠️ 必须回 `rendered`：`runExtract` 的默认就绪判据是 `!!data`，
 *    而空结果的返回值也是对象（恒真）⇒ 会在**页面还没渲染**时就被判成"抽完了"，
 *    于是每次都拿到空列表、全部误报"查无"。这个字段是"还没加载"与"确实没有"的分界。
 */
export function buildJavdbSearchScript(): string {
    return `(function(){
  var out = [], seen = {};
  var list = document.querySelector('.movie-list');
  var items = document.querySelectorAll('.movie-list .item');
  for (var i = 0; i < items.length; i++) {
    var a = items[i].querySelector('a[href^="/v/"]');
    if (!a) continue;
    var m = (a.getAttribute('href') || '').match(/^\\/v\\/([A-Za-z0-9]{3,10})/);
    if (!m || seen[m[1]]) continue;
    seen[m[1]] = 1;
    var codeEl = items[i].querySelector('.video-title strong');
    out.push({
      id: m[1],
      code: codeEl ? String(codeEl.textContent || '').trim() : '',
      title: a.getAttribute('title') || ''
    });
    if (out.length >= 8) break;
  }
  return { items: out, count: out.length, rendered: !!list };
})()`;
}

/** 详情页脚本：键值对按关键字归类，演员/标签**只在各自的块内取** */
export function buildJavdbExtractScript(): string {
    return `(function(){
  function txt(el){ return el ? String(el.textContent || '').replace(/\\s+/g, ' ').trim() : ''; }
  var meta = {
    code:'', title:'', releaseDate:'', duration:'', director:'',
    studio:'', publisher:'', series:'', tags:[], actors:[]
  };
  var h2 = document.querySelector('h2.title.is-4');
  if (h2) {
    var first = h2.querySelector('strong');
    if (first && !first.classList.contains('current-title')) meta.code = txt(first);
    meta.title = txt(h2.querySelector('strong.current-title'));
  }
  var blocks = document.querySelectorAll('.panel-block');
  for (var i = 0; i < blocks.length; i++) {
    var b = blocks[i];
    var kEl = b.querySelector('strong');
    if (!kEl) continue;
    var key = txt(kEl).replace(/[:：]\\s*$/, '');
    if (!key) continue;
    if (key.indexOf('演員') >= 0 || key.indexOf('演员') >= 0) {
      var as = b.querySelectorAll('a[href^="/actors/"]');
      for (var j = 0; j < as.length; j++) {
        var nm = txt(as[j]);
        if (nm) meta.actors.push({ name: nm, link: as[j].getAttribute('href') || '' });
      }
      continue;
    }
    if (key.indexOf('類別') >= 0 || key.indexOf('类别') >= 0 || key.indexOf('標籤') >= 0 || key.indexOf('标签') >= 0) {
      var ts = b.querySelectorAll('a');
      for (var k = 0; k < ts.length; k++) { var tg = txt(ts[k]); if (tg) meta.tags.push(tg); }
      continue;
    }
    var valEl = b.querySelector('span.value');
    var v = valEl ? txt(valEl) : '';
    if (!v) {
      var la = b.querySelectorAll('a');
      var buf = [];
      for (var q = 0; q < la.length; q++) { var t = txt(la[q]); if (t) buf.push(t); }
      v = buf.join(' / ');
    }
    if (!v) continue;
    if (key.indexOf('日期') >= 0) meta.releaseDate = v;
    else if (key.indexOf('時長') >= 0 || key.indexOf('片長') >= 0) meta.duration = v;
    else if (key.indexOf('導演') >= 0) meta.director = v;
    else if (key.indexOf('片商') >= 0) meta.studio = v;
    else if (key.indexOf('發行') >= 0) meta.publisher = v;
    else if (key.indexOf('系列') >= 0) meta.series = v;
  }
  meta.imgCount = 0;
  meta.sampleSrcs = [];
  return meta;
})()`;
}

/**
 * 从搜索结果里挑出**番号完全一致**的那条。
 *
 * ⚠️ 这是"不猜"的落点：搜 `ABC-123` 会返回一堆同厂片，**只接受归一化后相等的**。
 * 一条都没中 ⇒ `not_found`；中多条 ⇒ `ambiguous`（罕见，交给人）。两种都不自动写库。
 */
export function pickJavdbHit(
    hits: JavdbHit[],
    query: string,
): { hit?: JavdbHit; reason: 'ok' | 'not_found' | 'ambiguous' } {
    const q = normalizeCode(query);
    if (!q) return { reason: 'not_found' };
    const matched = hits.filter((h) => normalizeCode(h.code) === q);
    if (matched.length === 1) return { hit: matched[0], reason: 'ok' };
    if (matched.length === 0) return { reason: 'not_found' };
    return { reason: 'ambiguous' };
}

/**
 * 必备项判据**不在这里另写一份** —— 直接复用 `metadataReady`。
 * 两处各写一套的下场是"抓取觉得齐、落库觉得不齐"，`meta_updated_at` 与轮询判据打架。
 */
export function isJavdbComplete(meta: JavdbMeta): boolean {
    return metadataReady(meta);
}

/**
 * 抓取结果 → 落库入参。
 *
 * ⚠️ `workKey` 用**调用方给的写法**（文件名里那份），不用站点上的写法：
 * 主键是同一部片的身份，换来源再抓时必须落在同一行。
 * ⚠️ `markMetaComplete` 只在七项齐时为 true —— 它决定下次还要不要重抓。
 */
export function toJavdbWorkInput(workKey: string, raw: Partial<JavdbMeta> | null | undefined): WorkMetadataInput {
    const meta: JavdbMeta = { ...EMPTY_META, ...(raw || {}) };
    return {
        workKey,
        title: meta.title || null,
        releaseDate: meta.releaseDate || null,
        duration: meta.duration || null,
        director: meta.director || null,
        studio: meta.studio || null,
        series: meta.series || null,
        tags: meta.tags.length ? meta.tags : null,
        summary: null,
        actors: meta.actors.length ? meta.actors : undefined,
        metaSource: JAVDB_SITE_ID,
        markMetaComplete: isJavdbComplete(meta),
    };
}

/**
 * 内置源规则 —— **不进 `rules.json`，由抓取端直接前置**。
 *
 * 为什么不走用户规则：javdb 的详情页地址不含番号（站内 id 是随机串，与番号无关），
 * 用户配不出 `{q}` 模板；抽取又是键值对结构，选择器表达不了。这类站就是"每站一段代码"，
 * 由我生成、我替换，主人不需要看懂。
 */
export function javdbRule(): SiteRule {
    return {
        id: JAVDB_SITE_ID,
        name: 'javdb',
        enabled: true,
        transport: 'browser',
        detailUrl: `${JAVDB_ORIGIN}/search?q={q}&f=all`,
        capabilities: ['metadata'],
        script: buildJavdbExtractScript(),
        fields: {},
    };
}

export interface ResolveResult {
    url?: string;
    reason: 'ok' | 'not_found' | 'ambiguous' | 'aborted' | 'blocked' | 'error';
    detail: string;
}

/**
 * 预解析：搜索页 → 详情页地址。**只在番号完全匹配时给地址**，其余一律交回上层记日志。
 *
 * `run` 由调用方注入（真实路径传 `runExtract`，单测传桩），本模块因此不依赖 `siteFetch`，
 * 也不持有任何浏览器资源。
 */
export async function resolveJavdbDetailUrl(
    query: string,
    run: (url: string, script: string) => Promise<{ ok: boolean; data?: unknown; err?: string }>,
): Promise<ResolveResult> {
    const res = await run(javdbSearchUrl(query), buildJavdbSearchScript());
    if (!res.ok) {
        if (res.err === 'aborted') return { reason: 'aborted', detail: 'aborted' };
        if (res.err === 'cloudflare') return { reason: 'blocked', detail: 'cloudflare' };
        return { reason: 'error', detail: res.err || 'search-failed' };
    }
    const items = ((res.data as { items?: JavdbHit[] } | undefined)?.items ?? []).filter(
        (x): x is JavdbHit => Boolean(x && typeof x.id === 'string'),
    );
    const picked = pickJavdbHit(items, query);
    if (!picked.hit) return { reason: picked.reason, detail: `候选 ${items.length} 条` };
    return { url: javdbDetailUrl(picked.hit.id), reason: 'ok', detail: picked.hit.id };
}
