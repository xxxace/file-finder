import { onBeforeUnmount, ref } from 'vue';

export const SHARP_DELAY_READY_MS = 300;
export const SHARP_DELAY_BUILD_MS = 300;

/**
 * 缩略图 → 清晰大图的延迟升级器（文件视图与演员详情共用）：
 * - 延迟 (> 100ms 键盘连发锁) 才发请求：长按方向键连翻时中间条目一张都不白下；
 * - 复用同一个 `Image` 元素（`decoding = 'async'`）：换 `src` 时浏览器自动中止上一次未完成请求，
 *   任何时刻最多只有一张大图在下载与后台解码。
 */
export function useSharpLoader(currentKey: () => string) {
    const sharpKey = ref('');
    const sharpLoader = new Image();
    sharpLoader.decoding = 'async';

    let sharpTimer: number | undefined;
    let sharpSeq = 0;

    function cancel() {
        window.clearTimeout(sharpTimer);
        sharpTimer = undefined;
    }

    function reset() {
        cancel();
        sharpSeq += 1;
        sharpKey.value = '';
    }

    function schedule(key: string, bigUrl: string, delay = SHARP_DELAY_READY_MS) {
        reset();
        if (!key || !bigUrl) return;
        sharpTimer = window.setTimeout(() => {
            const seq = ++sharpSeq;
            sharpLoader.onload = () => {
                if (seq !== sharpSeq || currentKey() !== key) return;
                sharpKey.value = key;
            };
            sharpLoader.src = bigUrl;
        }, delay);
    }

    function dispose() {
        cancel();
        sharpSeq += 1;
        sharpLoader.onload = null;
        sharpLoader.src = 'data:,';
    }

    onBeforeUnmount(dispose);

    return { sharpKey, schedule, cancel, reset, dispose };
}

export default useSharpLoader;
