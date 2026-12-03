import { onBeforeUnmount, ref } from 'vue';

export const BURST_GAP_MS = 180;
export const BURST_QUIET_MS = 240;

/**
 * 连翻状态判定（文件视图与演员详情共用）：
 * 连续第 3 步起进入 `bursting`（瞬时收起资料卡并跳过中间查询），
 * 停稳 `BURST_QUIET_MS` 后恢复，由宿主补一次当前条目的资料查询。
 */
export function useBurstStep() {
    const bursting = ref(false);
    let lastStepAt = 0;
    let burstChain = 0;
    let settleTimer: number | undefined;

    function clearTimer() {
        window.clearTimeout(settleTimer);
        settleTimer = undefined;
    }

    function resetBurst() {
        clearTimer();
        lastStepAt = 0;
        burstChain = 0;
        bursting.value = false;
    }

    function noteStep() {
        const now = performance.now();
        burstChain = now - lastStepAt < BURST_GAP_MS ? burstChain + 1 : 0;
        lastStepAt = now;
        if (burstChain >= 2) bursting.value = true;
        clearTimer();
        settleTimer = window.setTimeout(() => {
            settleTimer = undefined;
            lastStepAt = 0;
            burstChain = 0;
            bursting.value = false;
        }, BURST_QUIET_MS);
    }

    onBeforeUnmount(clearTimer);

    return { bursting, noteStep, resetBurst, clearTimer };
}

export default useBurstStep;
