import { onBeforeUnmount } from 'vue';

const MAX_PRELOAD_CACHE = 16;

/**
 * 预览定向预加载与后台预解码环（LRU）：
 * 翻页时提前拉取并调用 `decode()` 把后续几张缩略图解成位图，
 * 让下一次按键切换瞬间即刻上屏，避免现拉现解造成的卡顿。
 */
export function useImagePreload(maxEntries = MAX_PRELOAD_CACHE) {
    const cache = new Map<string, HTMLImageElement>();

    function touch(url: string, img: HTMLImageElement) {
        cache.delete(url);
        cache.set(url, img);
        while (cache.size > maxEntries) {
            const oldestKey = cache.keys().next().value;
            if (!oldestKey) break;
            const oldest = cache.get(oldestKey);
            cache.delete(oldestKey);
            if (oldest) oldest.src = 'data:,';
        }
    }

    function warm(urls: string[]) {
        for (const url of urls) {
            if (!url) continue;
            const hit = cache.get(url);
            if (hit) {
                touch(url, hit);
                continue;
            }
            const img = new Image();
            img.decoding = 'async';
            img.src = url;
            const ready = img.decode?.();
            if (ready) void ready.catch(() => {});
            touch(url, img);
        }
    }

    function clear() {
        for (const img of cache.values()) {
            img.src = 'data:,';
        }
        cache.clear();
    }

    onBeforeUnmount(clear);

    return { warm, clear };
}

export default useImagePreload;
