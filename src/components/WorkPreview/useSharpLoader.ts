import { onBeforeUnmount, ref } from 'vue';

export const SHARP_DELAY_READY_MS = 120;
export const SHARP_DELAY_BUILD_MS = 300;

/**
 * 缩略图 → 清晰大图的延迟升级器（文件视图与演员详情共用）。
 *
 * ## 只下一次：一张高清图有 4 个消费者
 *
 * 同一张高清图在预览里被四处拉过：这个加载器（为了 `decode()` 后瞬时上屏）、
 * 详情浮层的 `<img>`、放大大图的 `<img>`、以及高速氛围层的 WebGL 纹理 `texImg`。
 * 四个 URL 一模一样，但它们**各自发 GET** —— 实测过一次停手冒出 3 个同图请求。
 * 靠浏览器缓存去合并是不可靠的（谁先完成、`crossOrigin` 的条目、`no-store` 的边界都会变），
 * 所以这里改成：**`fetch` 一次拿 blob，再发一个 `blob:` 地址给所有消费者**。
 * 一张图 = 一次网络请求，且与缓存策略无关。
 *
 * ## 其余不变式
 * - 延迟到点才发请求：要不要升级由调用方的连翻状态决定（`bursting`），这里只是最后一层保险。
 * - 真中止：`reset()` / `dispose()` 用 `AbortController` 掐掉在飞请求（`blob:` 换 `src` 停不了下载）。
 * - 先 `decode()` 再置位：字节到齐 ≠ 位图可画，不等它会空一帧。
 */
export function useSharpLoader(currentKey: () => string) {
    /** 已经升级完成的条目身份；空串 = 还在用缩略图 */
    const sharpKey = ref('');
    /** 已升级完成那张图的 URL —— 同一条目刷新后封面/大图指纹会变，只比 key 会把旧 blob 锁死 */
    const sharpUrl = ref('');
    /** 大图的本地 `blob:` 地址。空串 = 还没有可显示的高清版 */
    const sharpSrc = ref('');

    let sharpTimer: number | undefined;
    let sharpSeq = 0;
    let ctl: AbortController | null = null;
    let objectUrl = '';
    /** 正在下载的那张是谁。用它挡住"对同一张重复排期"——重排会 abort 在飞请求，
     *  DevTools 里就多一条被取消、响应空白（假象），而且那一张白下一次 */
    let loadingKey = '';
    let loadingUrl = '';

    function cancel() {
        window.clearTimeout(sharpTimer);
        sharpTimer = undefined;
    }

    function abortInFlight() {
        loadingKey = '';
        loadingUrl = '';
        if (ctl) {
            ctl.abort();
            ctl = null;
        }
    }

    /** 只回收"上一张的" blob：地址一旦 revoke，页面上已经贴着的 `<img>` 会裂 */
    function revokeObjectUrl() {
        if (!objectUrl) return;
        URL.revokeObjectURL(objectUrl);
        objectUrl = '';
        sharpSrc.value = '';
        sharpUrl.value = '';
    }

    function reset() {
        cancel();
        sharpSeq += 1;
        sharpKey.value = '';
        sharpUrl.value = '';
        abortInFlight();
        revokeObjectUrl();
    }

    async function load(key: string, url: string) {
        const my = ++sharpSeq;
        const c = new AbortController();
        ctl = c;
        loadingKey = key;
        loadingUrl = url;
        try {
            const res = await fetch(url, { signal: c.signal });
            if (!res.ok) throw new Error(`preview ${res.status}`);
            const blob = await res.blob();
            if (my !== sharpSeq || currentKey() !== key) return;

            const objUrl = URL.createObjectURL(blob);
            const img = new Image();
            img.src = objUrl;
            // 解不出也照样给：宁可按老路试一次，也不要让清晰版永远不出现
            await img.decode().catch(() => {});
            if (my !== sharpSeq || currentKey() !== key) {
                URL.revokeObjectURL(objUrl);
                return;
            }
            revokeObjectUrl();
            objectUrl = objUrl;
            sharpSrc.value = objUrl;
            sharpUrl.value = url;
            sharpKey.value = key;
        } catch {
            // 失败就让缩略图继续顶着（连翻太快被 abort 也走这里）
        } finally {
            if (ctl === c) ctl = null;
            if (my === sharpSeq) {
                loadingKey = '';
                loadingUrl = '';
            }
        }
    }

    function schedule(key: string, bigUrl: string, delay = SHARP_DELAY_READY_MS) {
        // 同一张：已经在路上、或已经升级好了 ⇒ 一次都不要再排
        // （重排会 abort 掉在飞的那次：DevTools 里看到一条"响应空白"的取消请求，还白下一次）
        if (key && ((key === loadingKey && bigUrl === loadingUrl)
            || (key === sharpKey.value && bigUrl === sharpUrl.value && sharpSrc.value))) return;
        reset();
        if (!key || !bigUrl) return;
        sharpTimer = window.setTimeout(() => {
            sharpTimer = undefined;
            void load(key, bigUrl);
        }, delay);
    }

    function dispose() {
        cancel();
        sharpSeq += 1;
        abortInFlight();
        revokeObjectUrl();
    }

    onBeforeUnmount(dispose);

    return { sharpKey, sharpUrl, sharpSrc, schedule, cancel, abort: abortInFlight, reset, dispose };
}

export default useSharpLoader;
