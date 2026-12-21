<!--
  已激活筛选的**单行**胶囊条 —— 投射到 44px 顶栏的中间万能槽。

  ⚠️ 高度纪律：顶栏是定高 44px + `flex-wrap: nowrap` 的，这条任何情况下都不许换行，
     也不许把胶囊撑高（胶囊 24px，上下留给高光/焦点环仍在 44px 内）。
     所以列表容器 `flex-wrap: nowrap` + `overflow-x: auto`、胶囊 `flex: 0 0 auto`：
     条数再多只横向滚动，既不会把顶栏顶高，也不会把右边的「清空」挤出去。
  ⚠️ 滚动条必须藏起来：8px 的条在 44px 顶栏里会贴着胶囊上下各压掉一块，看着像胶囊缺角。
  ⚠️ 整颗胶囊是一个 `<button>`（点哪都算移除），**且胶囊里不许再放 × 图标**：
     一颗胶囊只有一个动作，放叉会暗示"必须点叉"，用户点标签发现也能删就被误导；
     嵌一个 × 按钮更是 button 套 button（非法 DOM，读屏念两遍）。
     可移除性靠 hover 变色 + `title` / `aria-label`（"移除筛选：X"）表达。
-->
<template>
    <!-- ⚠️ 没有任何内容时**整块不渲染**：它被 Teleport 进顶栏中间槽，而顶栏是按
         "槽里有没有子元素" 决定是否让位给默认页标题的（`.shell-center-slot:not(:empty)`）。
         只要留下一颗空 div，槽就永远"非空"，页面标题就再也回不来了。 -->
    <div v-if="chips.length || emptyText || titlePrefix || total !== undefined" class="chipbar">
        <div v-if="!chips.length" class="chipbar-empty">
            <span v-if="emptyText">{{ emptyText }}</span>
            <template v-else>
                <span v-if="titlePrefix" class="chipbar-title">{{ titlePrefix }}</span>
                <span v-if="titlePrefix && total !== undefined" class="chipbar-sep" aria-hidden="true">›</span>
                <template v-if="total !== undefined">
                    <span>共</span>
                    <span class="chipbar-badge">{{ total }}</span>
                    <span>项</span>
                </template>
            </template>
        </div>

        <template v-else>
            <div ref="scrollEl" class="chips-scroll" @wheel.prevent="onWheel">
                <button
                    v-for="chip in chips"
                    :key="chip.id"
                    type="button"
                    class="chip"
                    :aria-label="`移除筛选：${chip.group || ''} ${chip.label}`.trim()"
                    :title="`移除筛选：${chip.label}`"
                    @click="emit('remove', chip.id)"
                >
                    <span v-if="chip.group" class="chip-group">{{ chip.group }}</span>
                    <span class="chip-label">{{ chip.label }}</span>
                </button>
            </div>

            <span v-if="total !== undefined" class="chipbar-badge" v-tip="'当前筛选命中数'">{{ total }}</span>
            <button type="button" class="chipbar-clear" @click="emit('clear')">清空</button>
        </template>
    </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import type { ActiveFilterChip } from '../../../shared/contracts';

defineProps<{
    chips: ActiveFilterChip[];
    total?: number;
    emptyText?: string;
    titlePrefix?: string;
}>();

const emit = defineEmits<{
    (e: 'remove', id: string): void;
    (e: 'clear'): void;
}>();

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
    display: inline-flex;
    align-items: center;
    gap: 6px;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.chipbar-title {
    flex: 0 0 auto;
    font-size: var(--ff-fs-body);
    font-weight: 500;
    color: var(--ff-text-1);
}

.chipbar-sep {
    flex: 0 0 auto;
    font-size: var(--ff-fs-body);
    line-height: 1;
    color: var(--ff-text-muted);
    transform: translateY(-0.5px);
    user-select: none;
}

.chipbar-badge {
    flex: 0 0 auto;
    height: 18px;
    min-width: 18px;
    padding: 0 6px;
    box-sizing: border-box;
    border-radius: 999px;
    background: var(--ff-tag-bg);
    color: var(--ff-text-1);
    font-size: var(--ff-fs-meta);
    line-height: 18px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    text-align: center;
}

.chip {
    flex: 0 0 auto;
    max-width: 240px;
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

.chip-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.chip:hover {
    background: var(--ff-ctl-on);
}

.chip:focus-visible {
    outline: 2px solid var(--ff-focus-ring);
    outline-offset: 1px;
}

/* 组名与值之间靠间距分开，不画 1px 竖线：24px 高的胶囊里任何一条线都会读成"断裂" */
.chip-group {
    color: var(--ff-text-2);
    font-size: var(--ff-fs-eyebrow);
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
    outline: 2px solid var(--ff-focus-ring);
    outline-offset: 1px;
}
</style>
