<template>
    <button
        type="button"
        class="copy-btn"
        :class="{ 'is-copied': copied }"
        :aria-label="tip"
        v-tip="tip"
        @click.stop="copy"
    >
        <n-icon :component="copied ? CheckmarkOutline : CopyOutline" :size="13" />
    </button>
</template>

<script setup lang="ts">
/**
 * 复制一段文本（番号 / 标题）的唯一小组件。
 *
 * 宿主只管摆放与显隐（静息不可见，hover / 键盘游标由宿主的 scoped 选择器亮出）；
 * 这里管：点击隔离、既有 `copyText` IPC、成功原地变 ✓ 约 1.2s、失败才提示。
 *
 * ⚠️ 宿主不能用 `display:none` 隐藏 —— 那样键盘永远 tab 不到；靠 `opacity` + 这里
 *    自己的 `:focus-visible { opacity: 1 }`。
 * ⚠️ `text` 变了必须清定时器并复位 ✓：检查器 / 详情会切作品，否则 ✓ 会留在新番号上。
 */
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { ipcRenderer } from 'electron';
import { NIcon } from 'naive-ui';
import { CheckmarkOutline, CopyOutline } from '@vicons/ionicons5';
import useNotify from '@/hooks/useNotify';

const props = defineProps<{
    text: string;
    /** 动作名：悬停提示与 aria-label（如「复制番号」「复制标题」） */
    label: string;
}>();

const COPY_FEEDBACK_MS = 1200;

const notify = useNotify();
const copied = ref(false);
let timer: number | null = null;

const clearTimer = () => {
    if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
    }
};

const tip = computed(() => (copied.value ? '已复制' : props.label));

watch(() => props.text, () => {
    clearTimer();
    copied.value = false;
});
onBeforeUnmount(clearTimer);

async function copy() {
    const text = props.text;
    if (!text) return;
    let err: unknown = null;
    try {
        err = await ipcRenderer.invoke('copyText', text);
    } catch (e) {
        err = e;
    }
    if (err) {
        notify('error', '复制失败', String(err));
        return;
    }
    copied.value = true;
    clearTimer();
    timer = window.setTimeout(() => {
        copied.value = false;
        timer = null;
    }, COPY_FEEDBACK_MS);
}
</script>

<style scoped>
.copy-btn {
    position: relative;
    flex: none;
    width: 18px;
    height: 18px;
    padding: 0;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--ff-text-2);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    opacity: 0;
    transition: opacity 140ms var(--ff-ease-move), color 140ms var(--ff-ease-move),
        background-color 140ms var(--ff-ease-move);
}

.copy-btn::before {
    content: '';
    position: absolute;
    inset: -3px;
}

.copy-btn:hover {
    color: var(--ff-text-1);
    background: var(--ff-ctl-hover);
}

.copy-btn:focus-visible {
    opacity: 1;
    color: var(--ff-text-1);
    background: var(--ff-ctl-hover);
    outline: 2px solid var(--ff-focus-ring);
    outline-offset: 1px;
}

.copy-btn.is-copied {
    opacity: 1;
    color: var(--ff-text-1);
}
</style>
