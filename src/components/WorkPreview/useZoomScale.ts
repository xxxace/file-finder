import { ref } from 'vue';

export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 6;

/**
 * 预览缩放状态（`usePreview` 与独立详情预览共用同一套倍率曲线）。
 */
export function useZoomScale() {
    const zoomScale = ref(1);

    const setZoom = (v: number) => {
        zoomScale.value = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number(v.toFixed(3))));
    };
    const zoomIn = () => setZoom(zoomScale.value * 1.25);
    const zoomOut = () => setZoom(zoomScale.value / 1.25);
    const resetZoom = () => { zoomScale.value = 1; };
    const stepZoom = (delta: number) => {
        if (delta > 0) zoomIn();
        else if (delta < 0) zoomOut();
        else resetZoom();
    };

    return { zoomScale, setZoom, zoomIn, zoomOut, resetZoom, stepZoom };
}

export default useZoomScale;
