<!--
  已激活筛选的**单行**胶囊条 —— 投射到 44px 顶栏的中间万能槽。

  ⚠️ 高度纪律：顶栏是定高 44px + `flex-wrap: nowrap` 的，这条任何情况下都不许换行，
     也不许把胶囊撑高（胶囊 24px，上下留给高光/焦点环仍在 44px 内）。
     所以列表容器 `flex-wrap: nowrap` + `overflow-x: auto`、胶囊 `flex: 0 0 auto`：
     条数再多只横向滚动，既不会把顶栏顶高，也不会把右边的「清空」挤出去。
  ⚠️ 滚动条必须藏起来：8px 的条在 44px 顶栏里会贴着胶囊上下各压掉一块，看着像胶囊缺角。
  ⚠️ 整颗胶囊是一个 `<button>`（点哪都算移除）：胶囊里再嵌一个 × 按钮就是 button 套 button，
     非法 DOM 且读屏会念两遍；× 只是那颗按钮里的视觉提示。
-->
<template>
    <!-- ⚠️ 没有任何内容时**整块不渲染**：它被 Teleport 进顶栏中间槽，而顶栏是按
         "槽里有没有子元素" 决定是否让位给默认页标题的（`.shell-center-slot:not(:empty)`）。
         只要留下一颗空 div，槽就永远"非空"，页面标题就再也回不来了。 -->
    <div v-if="chips.length || emptyHint" class="chipbar">
        <span v-if="!chips.length" class="chipbar-empty">{{ emptyHint }}</span>

        <template v-else>
            <div ref="scrollEl" class="chips-scroll" @wheel.prevent="onWheel">
                <button
                    v-for="chip in chips"
                    :key="chip.id"
                    type="button"
                    class="chip"
                    :aria-label="`移除筛选：${chip.group || ''} ${chip.label}`.trim()"
                    @click="emit('remove', chip.id)"
                >
                    <span v-if="chip.group" class="chip-group">{{ chip.group }}</span>
                    <span class="chip-label">{{ chip.label }}</span>
                    <span class="chip-x" aria-hidden="true">×</span>
                </button>
            </div>

            <button type="button" class="chipbar-clear" @click="emit('clear')">清空</button>
        </template>
    </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import type { ActiveFilterChip } from '../../../shared/contracts';

const props = defineProps<{
    chips: ActiveFilterChip[];
    total?: number;
    emptyText?: string;
}>();

const emit = defineEmits<{
    (e: 'remove', id: string): void;
    (e: 'clear'): void;
}>();

/** 没条件时左侧那行轻提示；`total` 只给数字不猜单位（作品叫「部」、演员叫「位」） */
const emptyHint = computed(() => {
    if (props.emptyText) return props.emptyText;
    return props.total === undefined ? '' : `共 ${props.total} 项`;
});

const scrollEl = ref<HTMLElement | null>(null);

/** 竖向滚轮转成横向滚动。`deltaY` 为 0 时别接管（触控板左右滑本来就该走原生） */
const onWheel = (e: WheelEvent) => {
    const el = scrollEl.value;
    if (!el || !e.deltaY) return;
    el.scrollLeft += e.deltaY;
};
</script>

<style scoped>
.chipbar {
    width: 100%;
    min-width: 0;
    height: 100%;
    display: flex;
    align-items: center;
    gap: 6px;
    overflow: hidden;
}

.chips-scroll {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: 6px;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
}

.chips-scroll::-webkit-scrollbar {
    display: none;
}

.chipbar-empty {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.chip {
    flex: 0 0 auto;
    white-space: nowrap;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 24px;
    padding: 0 8px;
    border: 0;
    border-radius: 999px;
    background: var(--ff-tag-bg);
    color: var(--ff-tag-text);
    font-family: var(--ff-font);
    font-size: var(--ff-fs-meta);
    line-height: 1;
    cursor: pointer;
    transition: background-color var(--ff-dur-hover) ease;
}

.chip:hover {
    background: var(--ff-ctl-on);
}

.chip:focus-visible {
    outline: 2px solid var(--ff-highlight);
    outline-offset: 1px;
}

.chip-group {
    color: var(--ff-text-2);
    font-size: var(--ff-fs-eyebrow);
}

/* 组名与值之间靠间距分开，不画 1px 竖线：24px 高的胶囊里任何一条线都会读成"断裂" */
.chip-x {
    margin-left: 1px;
    font-size: 14px;
    line-height: 1;
    color: var(--ff-text-2);
}

.chip:hover .chip-x {
    color: var(--ff-text-1);
}

/* 末位不收缩：宁可胶囊区出现横向滚动，也不让「清空」被挤成两个字 */
.chipbar-clear {
    flex: 0 0 auto;
    height: 24px;
    padding: 0 10px;
    border: 0;
    border-radius: 999px;
    background: transparent;
    color: var(--ff-text-2);
    font-family: var(--ff-font);
    font-size: var(--ff-fs-meta);
    line-height: 1;
    cursor: pointer;
    transition: color var(--ff-dur-hover) ease, background-color var(--ff-dur-hover) ease;
}

.chipbar-clear:hover {
    background: var(--ff-ctl-hover);
    color: var(--ff-text-1);
}

.chipbar-clear:focus-visible {
    outline: 2px solid var(--ff-highlight);
    outline-offset: 1px;
}
</style>
