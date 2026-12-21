/**
 * 逐帧舞台 —— 一个 `requestAnimationFrame` 循环，负责把时间喂给所有动画对象。
 *
 * ## 为什么要有它（与 `spring.ts` 同一条理由）
 *
 * 一次爆开里，包装、撕条、光流、5 张卡、240 片彩带**必须共享同一个 `t` 与同一个 `dt`**。
 * 各自起 `setTimeout` / `transition` 时间轴，就会：撕条还差 3 帧、卡片已经飞了、
 * 彩带早了 40ms —— 观感上就是"不齐"，而且调不回来。
 *
 * ## 三条纪律
 *
 * ① **`dt` 必须夹到 0.05**：切到后台再回来，`dt` 会是好几秒，弹簧会一步飞出去。
 * ② **`prefers-reduced-motion` 时 `dt = 0`**：物理不跑，但循环仍在，调用方据此把元素
 *    直接摆到终态（不是"不渲染"，是"不运动"）。
 * ③ **必须能停**：外壳是 KeepAlive，切页不卸载组件 —— 不停就是后台一直跑 rAF。
 *    `onDeactivated` / `onBeforeUnmount` 已接好，调用方只管 `start()`。
 */
import { onBeforeUnmount, onDeactivated } from 'vue';

export interface StageHandle {
    /** 开始（重复调用无害） */
    start: () => void;
    /** 停止（重复调用无害） */
    stop: () => void;
    /** 离散状态变化后补画一帧（reduced-motion 停表时用） */
    kick: () => void;
    readonly running: boolean;
    /** 用户要求减少动态效果 —— 调用方应跳过物理直接把元素摆到终态 */
    readonly reduce: boolean;
}

export function useStage(onFrame: (dt: number, t: number) => void): StageHandle {
    const mq = typeof window !== 'undefined'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    let reduce = mq?.matches ?? false;

    let raf = 0;
    let last = 0;
    let t = 0;
    let running = false;
    let warmFrames = 2;

    const shouldStopLoop = () => reduce || (typeof document !== 'undefined' && document.hidden);

    const loop = (now: number) => {
        raf = 0;
        if (!running) return;
        if (shouldStopLoop()) {
            onFrame(0, t);
            return;
        }
        const raw = last ? (now - last) / 1000 : 0;
        last = now;
        let dt = Math.min(0.05, raw);
        // 冷启动防抖：首两帧可能经历 DOM 插入与着色器编译耗时，夹紧 dt 避免物理弹簧突跳
        if (warmFrames > 0) {
            warmFrames -= 1;
            dt = Math.min(dt, 1 / 60);
        }
        t += dt;
        onFrame(dt, t);
        if (running && !shouldStopLoop()) {
            raf = requestAnimationFrame(loop);
        }
    };

    const schedule = () => {
        if (raf || !running) return;
        if (shouldStopLoop()) {
            onFrame(0, t);
            return;
        }
        last = 0;
        warmFrames = 2;
        raf = requestAnimationFrame(loop);
    };

    const start = () => {
        if (running) {
            if (reduce) onFrame(0, t);
            return;
        }
        running = true;
        schedule();
    };

    const kick = () => {
        if (!running) return;
        if (shouldStopLoop()) onFrame(0, t);
        else schedule();
    };

    const stop = () => {
        running = false;
        if (raf) cancelAnimationFrame(raf);
        raf = 0;
    };

    const onVisibility = () => {
        if (!running) return;
        if (document.hidden) {
            if (raf) {
                cancelAnimationFrame(raf);
                raf = 0;
            }
            last = 0;
        } else {
            schedule();
        }
    };

    const onMotionChange = (e: MediaQueryListEvent) => {
        reduce = e.matches;
        if (!running) return;
        if (reduce) {
            if (raf) {
                cancelAnimationFrame(raf);
                raf = 0;
            }
            onFrame(0, t);
        } else {
            schedule();
        }
    };

    if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', onVisibility);
    }
    mq?.addEventListener?.('change', onMotionChange);

    const cleanup = () => {
        stop();
        if (typeof document !== 'undefined') {
            document.removeEventListener('visibilitychange', onVisibility);
        }
        mq?.removeEventListener?.('change', onMotionChange);
    };

    onDeactivated(stop);
    onBeforeUnmount(cleanup);

    return {
        start,
        stop,
        kick,
        get running() {
            return running;
        },
        get reduce() {
            return reduce;
        },
    };
}
