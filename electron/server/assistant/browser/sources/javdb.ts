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
import { normalizeCode } from '../../lib/textNormalize';
import { metadataReady } from '../../stores/rules';
import type { WorkMetadataInput } from '../../../repos/libraryRepo';
import type { SiteRule } from '../../stores/rules';

export const JAVDB_SITE_ID = 'javdb';
export const JAVDB_ORIGIN = 'https://javdb.com';

/**
 * 站点语言固定成英文（`locale=en`）。
 *
 * ⚠️ 实测它**不改变作品标题**（两部片在默认与 en 下 `h2` 逐字相同，都是日文原名），
 *    它改的是**界面文案**：字段名从「番號/演員/類別/時長」变成「ID/Actor(s)/Tags/Duration」。
 *    所以加了这个参数，`buildJavdbExtractScript` 的键名匹配必须**中英双语都认** ——
 *    否则演员、类型、日期全线抽空（比不加更糟）。
 */
const LOCALE = 'locale=en';

export function javdbSearchUrl(query: string): string {
    return `${JAVDB_ORIGIN}/search?q=${encodeURIComponent(query)}&f=all&${LOCALE}`;
}

export function javdbDetailUrl(id: string): string {
    return `${JAVDB_ORIGIN}/v/${id}?${LOCALE}`;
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
    actors: { name: string; link?: string; gender?: 'female' | 'male' | 'unknown' }[];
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
  /**
   * .movie-list 不存在 ⇒ 页面还在渲染（javdb 是客户端渲染，首访尤其慢）。
   *
   * 必须返回 null 让 runExtract 继续轮询。之前返回 {items:[],rendered:false} 是个
   * truthy 对象，轮询当场认定"脚本执行成功"，于是把**空结果**当成"查无此片" —— 一部
   * 明明存在的片被判 not_found（2026-11-29 实测）。
   * 列表在、但确实没有结果（番号不存在）⇒ 返回真值，别再白等到超时。
   */
  if (!list) return null;
  return { items: out, count: out.length, rendered: true };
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
  /**
   * 键名匹配：**中英双语**。
   * 请求带了 locale=en，字段名是 ID/Released Date/Duration/Director/Maker/Publisher/
   * Series/Tags/Actor(s)；不带时是 番號/日期/時長/導演/片商/發行/系列/類別/演員。
   * 只认一边就会在某一种语言下把演员、类型、日期全抽空。
   */
  function has(key, words) {
    var k = String(key).toLowerCase();
    for (var w = 0; w < words.length; w++) {
      if (k.indexOf(words[w].toLowerCase()) >= 0) return true;
    }
    return false;
  }
  var blocks = document.querySelectorAll('.panel-block');
  for (var i = 0; i < blocks.length; i++) {
    var b = blocks[i];
    var kEl = b.querySelector('strong');
    if (!kEl) continue;
    var key = txt(kEl).replace(/[:：]\\s*$/, '');
    if (!key) continue;
    if (has(key, ['演員', '演员', 'Actor'])) {
      var as = b.querySelectorAll('a[href^="/actors/"]');
      for (var j = 0; j < as.length; j++) {
        var nm = txt(as[j]);
        if (!nm) continue;
        /**
         * 性别在链接自己的 class 上：javdb 给女演员挂 actor-female，男演员不挂任何 class。
         * 实测 3 部片一致（女演员带 class、男演员不带）。
         * 原来的写法读下一个兄弟节点的 ♀/♂ —— 那个位置永远是分隔逗号，所以全员 unknown。
         * 补资料切到 javdb 之后，这会让男优混进演员墙（2026-11-29）。
         * ⚠️ 这段在**模板字符串**里，注释中不能出现反引号。
         */
        var cls = as[j].classList;
        var gender = cls.contains('actor-female') ? 'female'
                   : cls.contains('actor-male') ? 'male'
                   : 'male';
        meta.actors.push({ name: nm, link: as[j].getAttribute('href') || '', gender: gender });
      }
      continue;
    }
    if (has(key, ['類別', '类别', '標籤', '标签', 'Tags'])) {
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
    if (has(key, ['日期', 'Release Date', 'Released Date'])) meta.releaseDate = v;
    else if (has(key, ['時長', '片長', '时长', 'Duration'])) meta.duration = v;
    else if (has(key, ['導演', '导演', 'Director'])) meta.director = v;
    else if (has(key, ['片商', 'Maker'])) meta.studio = v;
    else if (has(key, ['發行', '发行', 'Publisher'])) meta.publisher = v;
    else if (has(key, ['系列', 'Series'])) meta.series = v;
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
        // ⚠️ 这里也必须带 locale：URL 上的参数会被同域已有 cookie 盖掉（见 LOCALE 那段），
        //    但"没有 cookie 时"它仍是唯一生效的一处 —— 别只改上面两个函数就以为够了。
        detailUrl: `${JAVDB_ORIGIN}/search?q={q}&f=all&${LOCALE}`,
        capabilities: ['metadata'],
        script: buildJavdbExtractScript(),
        fields: {},
    };
}

export interface ResolveResult {
    url?: string;
    reason: 'ok' | 'not_found' | 'ambiguous' | 'aborted' | 'blocked' | 'login' | 'error';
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
        // 登录页不是"搜不到"：搜索页被导向登录时列表根本不存在，`res.ok` 恒 false。
        // 不单列这一条，上层只能记成 error，界面仍旧是"所有站点都没抽到资料"（2026-11-30）。
        if (res.err === 'login') return { reason: 'login', detail: '搜索页要求登录' };
        return { reason: 'error', detail: res.err || 'search-failed' };
    }
    const items = ((res.data as { items?: JavdbHit[] } | undefined)?.items ?? []).filter(
        (x): x is JavdbHit => Boolean(x && typeof x.id === 'string'),
    );
    const picked = pickJavdbHit(items, query);
    if (!picked.hit) return { reason: picked.reason, detail: `候选 ${items.length} 条` };
    return { url: javdbDetailUrl(picked.hit.id), reason: 'ok', detail: picked.hit.id };
}
