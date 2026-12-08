<!--
  侧栏里的多选列表（标签 / 演员 / 年份 / 厂商 / 系列 / 导演共用）。

  ⚠️ `options` 由父级**已经过滤好**再传进来：标签是关键词匹配、演员要过拼音索引
     （`actorSearch` 的 `buildIndex` / `matchIndex`），两种匹配放一起会变成互相打架的分支。
     本组件只负责"渲染哪几行"和"点了谁"。
  ⚠️ 选中项**置顶**：列表按数量倒序、上限 200 行，不置顶的话选中一个冷门标签后被截断，
     用户既看不见它、也没法取消 —— 只能去顶栏点胶囊。搜索态不置顶（结果是"你要找的"，
     再排序会把命中打散）。
-->
<template>
    <div class="fol">
        <input
            v-if="searchable"
            class="fol-search"
            type="text"
            :value="query"
            :placeholder="placeholder || '过滤…'"
            @input="onQuery"
        />

        <div class="fol-list">
            <button
                v-for="row in visible"
                :key="row.value"
                type="button"
                class="fol-row"
                :class="{ 'is-on': selectedSet.has(row.value) }"
                :aria-pressed="selectedSet.has(row.value)"
                @click="emit('toggle', row.value)"
            >
                <span class="fol-box" aria-hidden="true">
                    <n-icon v-if="selectedSet.has(row.value)" :component="CheckmarkOutline" :size="10" />
                </span>
                <span class="fol-label" :title="row.label">{{ row.label }}</span>
                <span v-if="row.count !== undefined" class="fol-count">{{ row.count }}</span>
            </button>

            <p v-if="!rows.length" class="fol-none">{{ emptyText || '没有匹配项' }}</p>
            <p v-else-if="rows.length > visible.length" class="fol-more">
                还有 {{ rows.length - visible.length }} 项，输入关键词缩小范围
            </p>
        </div>
    </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { NIcon } from 'naive-ui';
import { CheckmarkOutline } from '@vicons/ionicons5';
import type { FilterListOption } from './filterState';

const props = withDefaults(defineProps<{
    options: FilterListOption[];
    selected: string[];
    searchable?: boolean;
    query?: string;
    placeholder?: string;
    emptyText?: string;
}>(), { searchable: false, query: '', placeholder: '', emptyText: '' });

const emit = defineEmits<{
    (e: 'update:query', value: string): void;
    (e: 'toggle', value: string): void;
}>();

/** 一屏 DOM 上限。超出的部分靠搜索框缩，而不是靠再加 300 行（侧栏是定宽定高的） */
const MAX_ROWS = 200;

const selectedSet = computed(() => new Set(props.selected));

const rows = computed<FilterListOption[]>(() => {
    const known = new Set(props.options.map((o) => o.value));
    // 词典是快照：外面（如「清空后重查」）留下的值可能已不在 facets 里 —— 仍要能看见并取消
    const orphans: FilterListOption[] = props.selected
        .filter((v) => !known.has(v))
        .map((v) => ({ value: v, label: v }));

    if (props.query.trim()) return [...orphans, ...props.options];

    const pinned = props.options.filter((o) => selectedSet.value.has(o.value));
    const rest = props.options.filter((o) => !selectedSet.value.has(o.value));
    return [...orphans, ...pinned, ...rest];
});

const visible = computed(() => rows.value.slice(0, MAX_ROWS));

const onQuery = (e: Event) => emit('update:query', (e.target as HTMLInputElement).value);
</script>

<style scoped>
.fol {
    display: flex;
    flex-direction: column;
    gap: 4px;
}

.fol-search {
    width: 100%;
    height: 24px;
    padding: 0 8px;
    box-sizing: border-box;
    border: 1px solid transparent;
    border-radius: var(--ff-r-pill);
    background: var(--ff-field);
    color: var(--ff-text-1);
    font-family: var(--ff-font);
    font-size: var(--ff-fs-eyebrow);
    outline: 0;
}

.fol-search::placeholder {
    color: var(--ff-text-2);
}

/* 焦点线是设计系统里三处允许的彩色之一（输入框焦点） */
.fol-search:focus {
    border-color: var(--ff-highlight-line);
}

.fol-list {
    max-height: 168px;
    overflow-y: auto;
    overscroll-behavior: contain;
}

/* 行高 24：一个 236px 的侧栏要能一屏看见 6~7 个选项，28 就只剩 5 个了 */
.fol-row {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    height: 24px;
    padding: 0 4px;
    border: 0;
    border-radius: var(--ff-r-pill);
    background: transparent;
    color: var(--ff-text-2);
    font-family: var(--ff-font);
    font-size: var(--ff-fs-meta);
    text-align: left;
    cursor: pointer;
}

.fol-row:hover {
    background: var(--ff-ctl-hover);
    color: var(--ff-text-1);
}

.fol-row:focus-visible {
    outline: 2px solid var(--ff-highlight);
    outline-offset: -2px;
}

.fol-row.is-on {
    color: var(--ff-text-1);
}

.fol-box {
    flex: 0 0 auto;
    display: grid;
    place-items: center;
    width: 13px;
    height: 13px;
    border: 1px solid var(--ff-line-strong);
    border-radius: 3px;
    color: var(--ff-on-highlight);
    transition: background-color var(--ff-dur-tap) ease, border-color var(--ff-dur-tap) ease;
}

.fol-row.is-on .fol-box {
    border-color: var(--ff-highlight);
    background: var(--ff-highlight);
}

.fol-label {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
}

.fol-count {
    flex: 0 0 auto;
    font-size: var(--ff-fs-eyebrow);
    font-variant-numeric: tabular-nums;
    color: var(--ff-text-2);
}

.fol-none,
.fol-more {
    margin: 4px 4px 2px;
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
    line-height: 1.5;
}
</style>
