import { onBeforeUnmount, ref } from 'vue';

export const SHARP_DELAY_READY_MS = 120;
export const SHARP_DELAY_BUILD_MS = 300;

/**
 * 缩略图 → 清晰大图的延迟升级器（文件视图与演员详情共用）：
 * - 延迟到点才发请求：**"要不要升级"由调用方的连翻状态决定**（`bursting`），
 *   这里的延迟只是最后一层保险，不再是唯一闸门 —— 原来只有这一层时，
 *   按键锁 100ms 与闸门 120ms 只差一帧，连翻时偶尔会漏一张请求出去；
 * - **请求要能真中止**：光清计时器停不掉已经发出的下载。`reset()` 会记着"当前是不是
 *   有一张在路上"，是就把它掐掉（置 `data:,`）—— 移动盘上白读一次就是一次寻道；
 *   已经下完的那张**不掐**（保住解码好的位图，回退到同一张时不重新下载）；
 * - `onload` 之后还要 `decode()`：字节到齐 ≠ 位图可画，不等它就会空一帧（见下方注释）。
 */
export function useSharpLoader(currentKey: () => string) {
    const sharpKey = ref('');
    const sharpLoader = new Image();
    sharpLoader.decoding = 'async';

    let sharpTimer: number | undefined;
    let sharpSeq = 0;
    /** 有一张正在下载（已置 src、还没 load 完）。只有这种才值得中止 */
    let inFlight = false;

    function cancel() {
        window.clearTimeout(sharpTimer);
        sharpTimer = undefined;
    }

    /** 掐掉在飞的下载。已经下完的留着（内存里那张位图还能复用） */
    function abortInFlight() {
        if (!inFlight) return;
        inFlight = false;
        sharpLoader.onload = null;
        sharpLoader.onerror = null;
        sharpLoader.src = 'data:,';
    }

    function reset() {
        cancel();
        sharpSeq += 1;
        sharpKey.value = '';
        abortInFlight();
    }

    function schedule(key: string, bigUrl: string, delay = SHARP_DELAY_READY_MS) {
        reset();
        if (!key || !bigUrl) return;
        sharpTimer = window.setTimeout(() => {
            const seq = ++sharpSeq;
            const settle = () => {
                if (seq !== sharpSeq || currentKey() !== key) return;
                sharpKey.value = key;
            };
            sharpLoader.onload = () => {
                inFlight = false;
                // ⚠️ `onload` 只代表字节到齐，位图此时可能还没解好。置位后页面上的 `<img>`
                // 会被换上这个大图，解码没完成的那一帧就是空白的（= 闪烁）。
                // 先 `decode()` 解好再置位：赋值那一刻浏览器手里已有完整位图，直接可绘。
                // 失败也照常置位 —— 宁可按老路试一次，也不要让清晰版永远不出现。
                void sharpLoader.decode().then(settle, settle);
            };
            sharpLoader.onerror = () => {
                inFlight = false;
            };
            inFlight = true;
            sharpLoader.src = bigUrl;
        }, delay);
    }

    function dispose() {
        cancel();
        sharpSeq += 1;
        sharpLoader.onload = null;
        sharpLoader.onerror = null;
        sharpLoader.src = 'data:,';
        inFlight = false;
    }

    onBeforeUnmount(dispose);

    return { sharpKey, schedule, cancel, abort: abortInFlight, reset, dispose };
}

export default useSharpLoader;
