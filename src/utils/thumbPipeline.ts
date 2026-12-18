/**
 * 缩略图同步直出与轻量预解码管线（零 Vue 依赖）。
 *
 * 设计约束：
 * 1. 不通过响应式 `:data-loaded` 绑定驱动可见性（否则 LRU 淘汰或 `v-memo` 复用会把
 *    已就绪图片洗成 `opacity: 0`）：改为在 `<img>` 挂载 `:ref="mountThumbImg"` 时同步
 *    检查 `complete && naturalWidth > 0`，浏览器缓存命中当帧即刻置 `data-loaded="1"`；
 * 2. 全局仅保存有限 URL 集合与离线预取 `Image` 对象，绝不持有挂载中的 Vue DOM 节点；
 * 3. `overscan` 预取按 `scope` 隔离方向状态，并发上限为 2，且延迟到 `requestAnimationFrame`
 *    之后再启动，保证可视区 DOM `<img>` 与分页 JSON 请求永远优先占用 HTTP/1.1 通道。
 */

const MAX_DECODED_URLS = 1500;
const MAX_KEEP_ALIVE_IMAGES = 64;
const MAX_PREFETCH_CONCURRENCY = 2;
const MAX_PENDING_PER_SCOPE = 32;

const decodedUrls = new Map<string, true>();
/**
 * 「补图队列里新生成、即将挂载的封面」URL 集合。
 * 只有这些图加载完成后才打 `data-reveal` 播放显影；打开已缓存目录时图虽异步到达，
 * 但不在集合里 ⇒ 直接显示，不重放显影。
 */
const revealUrls = new Set<string>();
const prefetchKeepAlive = new Map<string, HTMLImageElement>();
const inFlightUrls = new Set<string>();
const scopeQueues = new Map<string, string[]>();
const lastCenterByScope = new Map<string, number>();

let activeScope = '';
let activePrefetch = 0;
let pumpRafId: number | null = null;

function touchLru<V>(map: Map<string, V>, key: string, value: V, limit: number): void {
    if (map.has(key)) map.delete(key);
    map.set(key, value);
    if (map.size > limit) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
    }
}

function findCoverBox(img: HTMLImageElement): HTMLElement | null {
    const parent = img.parentElement;
    if (parent && parent.classList.contains('card-cover')) return parent;
    return typeof img.closest === 'function' ? img.closest<HTMLElement>('.card-cover') : null;
}

/** 长宽比与 3:2（1.5）偏差超过此阈值时，`object-fit: contain` 会产生明显留白，激活同源降采样氛围衬底 */
const COVER_GAP_RATIO_THRESHOLD = 0.12;

function updateCoverGapFlag(img: HTMLImageElement, cover: HTMLElement | null): void {
    if (!cover || !img.classList.contains('card-img')) return;
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    if (w > 0 && h > 0 && Math.abs(w / h - 1.5) > COVER_GAP_RATIO_THRESHOLD) {
        cover.dataset.gap = '1';
    } else {
        delete cover.dataset.gap;
    }
}

function markElementLoaded(img: HTMLImageElement, reveal = false): void {
    img.dataset.loaded = '1';
    // 只有「补图队列里生成出来的封面」才打 reveal：触发封面径向显影动画（见 list.less）
    if (reveal && img.classList.contains('card-img')) {
        img.dataset.reveal = '1';
        // 动画结束即摘属性：mask / 动画只在这 560ms 内存在，之后交还底层样式（不压 hover）
        img.addEventListener('animationend', () => {
            delete img.dataset.reveal;
        }, { once: true });
    }
    const cover = findCoverBox(img);
    if (cover) {
        cover.dataset.loaded = '1';
        updateCoverGapFlag(img, cover);
    }
}

/** 标记某张封面是补图队列新生成的：它首次加载完成时播放显影（一次性，消费即删） */
export function expectThumbReveal(url?: string | null): void {
    if (url) revealUrls.add(url);
}

/** 换屏/离开时清掉尚未消费的显影意图，避免下次打开已缓存目录时误重放 */
export function clearThumbReveal(): void {
    revealUrls.clear();
}

function takeReveal(img: HTMLImageElement, src: string): boolean {
    if (!revealUrls.has(src)) return false;
    revealUrls.delete(src);
    return img.classList.contains('card-img');
}

export function markThumbReady(url?: string | null): void {
    if (!url) return;
    touchLru(decodedUrls, url, true, MAX_DECODED_URLS);
}

/**
 * `<img :ref="mountThumbImg">` 回调：
 * 浏览器已同步命中解码缓存时，在首帧绘制前直接写入 `data-loaded="1"`，跳过淡入等待。
 */
export function mountThumbImg(el: unknown): void {
    if (typeof HTMLImageElement === 'undefined' || !(el instanceof HTMLImageElement)) return;
    if (el.complete && el.naturalWidth > 0) {
        const src = el.currentSrc || el.src;
        if (src) {
            touchLru(decodedUrls, src, true, MAX_DECODED_URLS);
            // 挂载即就绪 = 已经拿得到的图，直接显示；顺手消费掉显影意图避免残留
            revealUrls.delete(src);
        }
        markElementLoaded(el);
    } else if (el.classList.contains('card-img')) {
        // 复用节点切换新图期间先清掉旧卡的留白标记，避免加载完成前闪出上一张的氛围底
        const cover = findCoverBox(el);
        if (cover) delete cover.dataset.gap;
    }
}

/**
 * `<img>` `@load` 统一入口：
 * - 若预取保活对象仍持有该位图且元素已就绪，立即同步置 `data-loaded="1"`；
 * - 否则异步 `img.decode()` 后再显示，避免把解码耗时塞进绘制帧。
 */
export function handleThumbLoad(e: Event): void {
    const img = (e.currentTarget ?? e.target) as HTMLImageElement | null;
    if (!img) return;
    // 挂载时已同步标就绪（切回缓存目录等）⇒ load 事件是迟到的重复通知，别再打 data-reveal 重放显影
    if (img.dataset.loaded === '1') return;
    const src = img.currentSrc || img.src;
    if (src && prefetchKeepAlive.has(src) && img.complete && img.naturalWidth > 0) {
        touchLru(decodedUrls, src, true, MAX_DECODED_URLS);
        markElementLoaded(img, takeReveal(img, src));
        return;
    }

    const finish = () => {
        if (!img.isConnected) return;
        const activeSrc = img.currentSrc || img.src;
        if (src && activeSrc && activeSrc !== src) return;
        if (activeSrc) {
            touchLru(decodedUrls, activeSrc, true, MAX_DECODED_URLS);
            markElementLoaded(img, takeReveal(img, activeSrc));
            return;
        }
        markElementLoaded(img);
    };
    if (typeof img.decode === 'function') {
        void img.decode().then(finish, finish);
    } else {
        finish();
    }
}

export function handleThumbError(e: Event): void {
    const img = (e.currentTarget ?? e.target) as HTMLImageElement | null;
    if (!img) return;
    const src = img.currentSrc || img.src;
    if (src) revealUrls.delete(src);
    markElementLoaded(img);
}

function nextQueuedUrl(): string | undefined {
    if (activeScope) {
        const q = scopeQueues.get(activeScope);
        if (q && q.length > 0) return q.shift();
        if (q && q.length === 0) scopeQueues.delete(activeScope);
    }
    for (const [scope, q] of scopeQueues.entries()) {
        if (q.length > 0) {
            activeScope = scope;
            return q.shift();
        }
        scopeQueues.delete(scope);
    }
    return undefined;
}

function pumpPrefetchQueue(): void {
    if (typeof Image === 'undefined') {
        scopeQueues.clear();
        return;
    }
    while (activePrefetch < MAX_PREFETCH_CONCURRENCY) {
        const url = nextQueuedUrl();
        if (!url) break;
        if (decodedUrls.has(url) || inFlightUrls.has(url)) continue;

        activePrefetch += 1;
        inFlightUrls.add(url);

        const img = new Image();
        img.decoding = 'async';

        const settle = (ok: boolean) => {
            inFlightUrls.delete(url);
            activePrefetch = Math.max(0, activePrefetch - 1);
            if (ok && img.naturalWidth > 0) {
                touchLru(decodedUrls, url, true, MAX_DECODED_URLS);
                touchLru(prefetchKeepAlive, url, img, MAX_KEEP_ALIVE_IMAGES);
            }
            pumpPrefetchQueue();
        };

        img.onload = () => {
            if (typeof img.decode === 'function') {
                void img.decode().then(() => settle(true), () => settle(false));
            } else {
                settle(true);
            }
        };
        img.onerror = () => settle(false);
        img.src = url;
    }
}

function schedulePump(): void {
    if (typeof Image === 'undefined') return;
    if (pumpRafId != null) return;
    const run = () => {
        pumpRafId = null;
        pumpPrefetchQueue();
    };
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        pumpRafId = window.requestAnimationFrame(run);
    } else {
        pumpRafId = setTimeout(run, 16) as unknown as number;
    }
}

export function clearThumbPrefetch(scope: string): void {
    scopeQueues.delete(scope);
    lastCenterByScope.delete(scope);
}

/**
 * 更新指定作用域的后台预解码队列：直接覆盖未起飞的旧队列，并在下一帧后低并发启动。
 */
export function prefetchThumbUrls(urls: readonly string[], scope = 'default'): void {
    if (typeof Image === 'undefined') return;
    const next: string[] = [];
    const seen = new Set<string>();
    for (let i = 0; i < urls.length && next.length < MAX_PENDING_PER_SCOPE; i++) {
        const url = urls[i];
        if (!url || seen.has(url) || decodedUrls.has(url) || inFlightUrls.has(url)) continue;
        seen.add(url);
        next.push(url);
    }
    if (next.length === 0) {
        scopeQueues.delete(scope);
        return;
    }
    scopeQueues.set(scope, next);
    activeScope = scope;
    schedulePump();
}

/**
 * 按当前行进方向优先收集 `overscan` 缓冲区的缩略图 URL（跳过已由 DOM `<img>` 拉取的可见区）。
 */
export function prefetchThumbRange(
    scope: string,
    visibleStart: number,
    visibleEnd: number,
    renderStart: number,
    renderEnd: number,
    getUrlAt: (index: number) => string | undefined,
): void {
    if (renderEnd < renderStart) {
        scopeQueues.delete(scope);
        return;
    }
    const center = (visibleStart + visibleEnd) * 0.5;
    const prevCenter = lastCenterByScope.get(scope);
    const forward = prevCenter === undefined ? true : center >= prevCenter;
    lastCenterByScope.set(scope, center);

    const urls: string[] = [];
    const vStart = Math.max(renderStart, visibleStart);
    const vEnd = Math.min(renderEnd, visibleEnd);
    const pushDown = () => {
        for (let i = vEnd + 1; i <= renderEnd; i++) {
            const u = getUrlAt(i);
            if (u) urls.push(u);
        }
    };
    const pushUp = () => {
        for (let i = vStart - 1; i >= renderStart; i--) {
            const u = getUrlAt(i);
            if (u) urls.push(u);
        }
    };
    if (forward) {
        pushDown();
        pushUp();
    } else {
        pushUp();
        pushDown();
    }
    prefetchThumbUrls(urls, scope);
}

/** 根据 `VirtualGrid` 的 `@visible-range` 载荷自动按行进方向预解码 `overscan` 封面。 */
export function prefetchPayloadThumbs(
    scope: string,
    payload: { startRow: number; endRow: number; startIndex: number; endIndex: number; cols: number; isFastScrolling?: boolean },
    getUrlAt: (index: number) => string | undefined,
): void {
    if (payload.isFastScrolling) {
        scopeQueues.delete(scope);
        return;
    }
    const hasVis = payload.endRow >= payload.startRow;
    const visStart = hasVis ? payload.startRow * payload.cols : payload.startIndex;
    const visEnd = hasVis ? (payload.endRow + 1) * payload.cols - 1 : payload.endIndex;
    prefetchThumbRange(scope, visStart, visEnd, payload.startIndex, payload.endIndex, getUrlAt);
}
