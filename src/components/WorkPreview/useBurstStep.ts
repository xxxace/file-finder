import { onBeforeUnmount, ref } from 'vue';

export const BURST_GAP_MS = 180;
export const BURST_QUIET_MS = 240;

/**
 * 连翻状态判定（文件视图与演员详情共用）：
 * 连续第 3 步起进入 `bursting`（瞬时收起资料卡并跳过中间查询），
 * 停稳 `BURST_QUIET_MS` 后恢复，由宿主补一次当前条目的资料查询。
 *
 * 除布尔契约外，这里还公开「连击链长 / 方向 / 步进序号」——
 * 预览氛围（`PreviewSpeedAura`）按链长分级给能量：第 2 步预热、第 3 步起巡航。
 * ⚠️ `BURST_GAP_MS` / `BURST_QUIET_MS` / `bursting` 的语义**不许改**：
 *    资料卡开合与高清升级都挂在它们上面（见 `WorkDetailOverlay` / `index.vue` 的补查）。
 */
export function useBurstStep() {
    const bursting = ref(false);
    /** 连击链长：0 = 单步/静止；1 = 预热；>= 2 与 `bursting` 同步为 true */
    const burstChain = ref(0);
    /** 最近一次步进的方向（+1 = 下一条，-1 = 上一条），氛围组件据此做迎风非对称 */
    const burstDir = ref<-1 | 1>(1);
    /** 每次 `noteStep` 递增。氛围只认它 —— 高清图升级也会换 `src`，不能混为一谈 */
    const stepSeq = ref(0);

    let lastStepAt = 0;
    let settleTimer: number | undefined;

    function clearTimer() {
        window.clearTimeout(settleTimer);
        settleTimer = undefined;
    }

    function resetBurst() {
        clearTimer();
        lastStepAt = 0;
        burstChain.value = 0;
        bursting.value = false;
    }

    function noteStep(dir: -1 | 1 = 1, holding = false) {
        const now = performance.now();
        const gap = now - lastStepAt;
        // 点按严格卡 180ms 连击阈值（正常节奏点按绝不误触）；
        // 长按触发系统重复事件（e.repeat）时允许跨过 ~500ms 首次重复延迟，确保每次长按都稳稳秒起。
        const inChain = gap < BURST_GAP_MS || (holding && gap < 700);
        burstChain.value = inChain ? burstChain.value + 1 : 0;
        lastStepAt = now;
        burstDir.value = dir;
        stepSeq.value += 1;
        if (burstChain.value >= 2) bursting.value = true;
        clearTimer();
        settleTimer = window.setTimeout(() => {
            settleTimer = undefined;
            lastStepAt = 0;
            burstChain.value = 0;
            bursting.value = false;
        }, BURST_QUIET_MS);
    }

    onBeforeUnmount(clearTimer);

    return { bursting, burstChain, burstDir, stepSeq, noteStep, resetBurst, clearTimer };
}

export default useBurstStep;
