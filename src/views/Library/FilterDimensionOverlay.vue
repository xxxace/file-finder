<!--
  片库多维筛选 · 右侧弹出浮层（Dimension Picker Layer）。

  ⚠️ 必须 `Teleport to="body"` + `position: fixed`：`.lib-shell` 设了 `overflow: hidden`，
     如果把浮层放进侧栏 DOM 里会被直接裁切；逃逸到 body 才能自然悬浮在内容区上方。
  ⚠️ 内部维护草稿态（`draftSelected` / `draftMode`），点「确定」一次提交：
     在几百项里连续勾选多个标签或演员时，不会每点一次就发一次列表请求造成画面闪烁。
  ⚠️ 已选项 chips 与下方网格是**同一条规则**：点已选 = 取消。整颗 chip 就是那个按钮，
     **不要在 chip 里再放 ×** —— 有叉就会引导人去找叉，和"点标签也能删"自相矛盾。
-->
<template>
    <Teleport to="body">
        <Transition name="fdo-pop">
            <div
                v-if="open"
                ref="panelRef"
                class="fdo-panel"
                :class="`is-cols-${columns}`"
                :style="panelStyle"
                role="dialog"
                aria-modal="true"
                tabindex="-1"
                :aria-label="`筛选${title}`"
            >
                <header class="fdo-head">
                    <div class="fdo-head-left">
                        <span class="fdo-title">{{ title }}</span>
                        <span class="fdo-total">共 {{ totalCount }} 项</span>
                    </div>

                    <div class="fdo-head-right">
                        <FfSegment
                            v-if="supportsMode"
                            v-model="draftModeModel"
                            :options="modeOptions"
                            aria-label="组内匹配逻辑"
                        />

                        <button
                            type="button"
                            class="fdo-close"
                            aria-label="关闭浮层"
                            @click="emit('close')"
                        >
                            <n-icon :component="CloseOutline" :size="15" />
                        </button>
                    </div>
                </header>

                <div v-if="searchable" class="fdo-search-bar">
                    <div class="fdo-search-box">
                        <n-icon class="fdo-search-icon" :component="SearchOutline" :size="14" />
                        <input
                            ref="searchInputRef"
                            type="text"
                            class="fdo-search-input"
                            :value="query"
                            :placeholder="placeholder || `搜索${title}…`"
                            :aria-label="placeholder || `搜索${title}`"
                            @input="onQueryInput"
                        />
                        <button
                            v-if="query"
                            type="button"
                            class="fdo-search-clear"
                            aria-label="清空搜索"
                            @click="clearSearch"
                        >
                            <n-icon :component="CloseCircleOutline" :size="14" />
                        </button>
                    </div>
                    <span v-if="query.trim()" class="fdo-match-count">匹配 {{ options.length }} 项</span>
                </div>

                <div ref="listRef" class="fdo-body">
                    <div v-if="visibleOptions.length" class="fdo-grid" :class="`is-cols-${columns}`">
                        <button
                            v-for="row in visibleOptions"
                            :key="row.value"
                            type="button"
                            class="fdo-opt"
                            :class="{ 'is-on': draftSet.has(row.value) }"
                            :aria-pressed="draftSet.has(row.value)"
                            :title="row.label"
                            @click="toggleDraft(row.value)"
                        >
                            <span class="fdo-check" aria-hidden="true">
                                <n-icon v-if="draftSet.has(row.value)" :component="CheckmarkOutline" :size="11" />
                            </span>
                            <span class="fdo-opt-label">{{ row.label }}</span>
                            <span v-if="row.count !== undefined" class="fdo-opt-count">{{ row.count }}</span>
                        </button>
                    </div>

                    <div v-else class="fdo-empty">
                        <p class="fdo-empty-text">没有匹配的{{ title }}</p>
                        <button v-if="query" type="button" class="fdo-empty-btn" @click="clearSearch">
                            清空搜索词
                        </button>
                    </div>

                    <p v-if="options.length > visibleOptions.length" class="fdo-more">
                        当前展示前 {{ visibleOptions.length }} 项，输入关键词可检索全部 {{ options.length }} 项
                    </p>
                </div>

                <!-- 已选条放在选项网格下方（底栏上方）：勾选第一项时选项列表不再在鼠标下方突然下跳 -->
                <div v-if="draftSelected.length" class="fdo-picked">
                    <div class="fdo-picked-list">
                        <button
                            v-for="item in pickedItems"
                            :key="item.value"
                            type="button"
                            class="fdo-chip"
                            :title="`移除 ${item.label}`"
                            :aria-label="`移除筛选：${item.label}`"
                            @click="toggleDraft(item.value)"
                        >
                            <span class="fdo-chip-label">{{ item.label }}</span>
                        </button>
                    </div>
                    <button type="button" class="fdo-picked-clear" @click="draftSelected = []">
                        清空已选
                    </button>
                </div>

                <footer class="fdo-foot">
                    <button
                        type="button"
                        class="fdo-btn-ghost"
                        :disabled="draftSelected.length === 0"
                        @click="draftSelected = []"
                    >
                        重置本项
                    </button>

                    <div class="fdo-foot-right">
                        <button type="button" class="fdo-btn-cancel" @click="emit('close')">
                            取消
                        </button>
                        <button type="button" class="fdo-btn-ok" @click="onConfirm">
                            <span>确定</span>
                            <span v-if="draftSelected.length" class="fdo-btn-ok-n">({{ draftSelected.length }})</span>
                        </button>
                    </div>
                </footer>
            </div>
        </Transition>
    </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { NIcon } from 'naive-ui';
import { CheckmarkOutline, CloseCircleOutline, CloseOutline, SearchOutline } from '@vicons/ionicons5';
import FfSegment from '@/components/FfSegment/index.vue';
import { useModalOverlay } from '@/hooks/useModalOverlay';
import type { FilterMatchMode } from '../../../shared/contracts';
import type { FilterListOption } from './filterState';
import { clamp } from '@/utils/math';

export interface AnchorRect {
    top: number;
    right: number;
    bottom: number;
}

const props = withDefaults(defineProps<{
    open: boolean;
    dimensionKey: string;
    title: string;
    totalCount: number;
    options: FilterListOption[];
    allOptions: FilterListOption[];
    selected: string[];
    query: string;
    searchable?: boolean;
    placeholder?: string;
    columns?: 2 | 3;
    supportsMode?: boolean;
    mode?: FilterMatchMode;
    anchorRect?: AnchorRect | null;
    sidebarEl?: HTMLElement | null;
}>(), {
    searchable: false,
    placeholder: '',
    columns: 2,
    supportsMode: false,
    mode: 'all',
    anchorRect: null,
    sidebarEl: null,
});

const emit = defineEmits<{
    (e: 'update:query', value: string): void;
    (e: 'apply', payload: { values: string[]; mode?: FilterMatchMode }): void;
    (e: 'close'): void;
}>();

const MAX_OVERLAY_ROWS = 300;
const PANEL_EST_HEIGHT = 500;
const HEADER_SAFE_TOP = 52;
const VIEWPORT_PAD = 12;

const panelRef = ref<HTMLElement | null>(null);
const searchInputRef = ref<HTMLInputElement | null>(null);
const listRef = ref<HTMLElement | null>(null);

const draftSelected = ref<string[]>([]);
const draftMode = ref<FilterMatchMode>('all');
const modeOptions = [
    { label: '全部 AND', value: 'all' },
    { label: '任一 OR', value: 'any' },
];
const draftModeModel = computed({
    get: () => draftMode.value,
    set: (v: string) => {
        draftMode.value = v === 'any' ? 'any' : 'all';
    },
});

useModalOverlay({
    open: () => props.open,
    containerRef: panelRef,
    autoFocus: false,
});

function syncDraft() {
    draftSelected.value = [...props.selected];
    draftMode.value = props.mode ?? 'all';
}

watch(
    () => [props.open, props.dimensionKey] as const,
    async ([isOpen, key]) => {
        if (!isOpen) return;
        syncDraft();
        await nextTick();
        // await 期间可能已关闭或换了维度：焦点/滚动不再写
        if (!props.open || props.dimensionKey !== key) return;
        if (listRef.value) listRef.value.scrollTop = 0;
        if (props.searchable) searchInputRef.value?.focus();
        else panelRef.value?.focus({ preventScroll: true });
    },
    { immediate: true },
);

const draftSet = computed(() => new Set(draftSelected.value));

const labelMap = computed(() => {
    const map = new Map<string, string>();
    for (const o of props.allOptions) map.set(o.value, o.label);
    return map;
});

const pickedItems = computed(() =>
    draftSelected.value.map((v) => ({
        value: v,
        label: labelMap.value.get(v) ?? v,
    })),
);

/**
 * 列表顺序**只由 `options` 决定**：勾选/取消都不改变任何一项的位置。
 * ⚠️ 不要把已选项挪到最前 —— 被点中的那一项会当场从落点跳走，连续多选时视线和下一次
 *    落点全乱；已选项的可见与移除由上方 chips 区负责，列表只需如实显示勾选态。
 */
const mergedOptions = computed<FilterListOption[]>(() => {
    const known = new Set(props.allOptions.map((o) => o.value));
    // 已选但当前 facets 中已不存在的值（数据变动后的残留）：无位置可言，仍需可点以取消勾选
    const orphans: FilterListOption[] = draftSelected.value
        .filter((v) => !known.has(v))
        .map((v) => ({ value: v, label: v }));

    if (props.query.trim()) {
        return props.options;
    }

    return [...orphans, ...props.options];
});

const visibleOptions = computed(() => {
    const base = mergedOptions.value.slice(0, MAX_OVERLAY_ROWS);
    if (mergedOptions.value.length <= MAX_OVERLAY_ROWS || !props.selected.length) return base;
    // 已生效项若恰好排在 300 位之后，追加到末尾确保不从复选区隐身（基于 props.selected 不跳位）
    const baseSet = new Set(base.map((o) => o.value));
    const committedSet = new Set(props.selected);
    const tail = mergedOptions.value.slice(MAX_OVERLAY_ROWS).filter((o) => committedSet.has(o.value) && !baseSet.has(o.value));
    return tail.length ? [...base, ...tail] : base;
});

const panelStyle = computed(() => {
    const anchor = props.anchorRect;
    if (!anchor) return {};
    const left = anchor.right + 10;
    const maxTop = Math.max(HEADER_SAFE_TOP, window.innerHeight - PANEL_EST_HEIGHT - VIEWPORT_PAD);
    const top = clamp(anchor.top - 12, HEADER_SAFE_TOP, maxTop);
    const maxWidth = Math.max(300, window.innerWidth - left - 16);
    const maxHeight = Math.max(260, window.innerHeight - top - VIEWPORT_PAD);
    return {
        left: `${left}px`,
        top: `${top}px`,
        maxWidth: `${maxWidth}px`,
        maxHeight: `${maxHeight}px`,
    };
});

function toggleDraft(value: string) {
    if (draftSet.value.has(value)) {
        draftSelected.value = draftSelected.value.filter((v) => v !== value);
    } else {
        draftSelected.value = [...draftSelected.value, value];
    }
}

function onQueryInput(e: Event) {
    emit('update:query', (e.target as HTMLInputElement).value);
}

function clearSearch() {
    emit('update:query', '');
    nextTick(() => searchInputRef.value?.focus());
}

function onConfirm() {
    emit('apply', {
        values: [...draftSelected.value],
        mode: props.supportsMode ? draftMode.value : undefined,
    });
}

function isDirty(): boolean {
    if (props.supportsMode && draftMode.value !== (props.mode ?? 'all')) return true;
    if (draftSelected.value.length !== props.selected.length) return true;
    const cur = new Set(props.selected);
    return draftSelected.value.some((v) => !cur.has(v));
}

function commitIfDirty(): boolean {
    if (!props.open || !isDirty()) return false;
    onConfirm();
    return true;
}

defineExpose({ commitIfDirty });

function onKeyDown(e: KeyboardEvent) {
    if (!props.open) return;
    if (e.key === 'Escape') {
        e.stopPropagation();
        emit('close');
        return;
    }
    if (e.key === 'Enter' && !e.isComposing && (e.ctrlKey || e.metaKey || document.activeElement === searchInputRef.value)) {
        e.preventDefault();
        e.stopPropagation();
        onConfirm();
    }
}

function onPointerDown(e: PointerEvent) {
    if (!props.open) return;
    const target = e.target as Node | null;
    if (!target) return;
    if (panelRef.value?.contains(target)) return;
    if (props.sidebarEl?.contains(target)) return;
    emit('close');
}

onMounted(() => {
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('pointerdown', onPointerDown);
});

onBeforeUnmount(() => {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('pointerdown', onPointerDown);
});
</script>

<style scoped>
.fdo-panel {
    position: fixed;
    z-index: 2200;
    width: 460px;
    display: flex;
    flex-direction: column;
    box-sizing: border-box;
    border: 0;
    border-radius: var(--ff-r-card);
    background: var(--ff-tip-bg);
    box-shadow: var(--ff-tip-shadow);
    backdrop-filter: var(--ff-tip-backdrop);
    -webkit-backdrop-filter: var(--ff-tip-backdrop);
    color: var(--ff-text-1);
    font-family: var(--ff-font);
    overflow: hidden;
    outline: 0;
}

.fdo-panel.is-cols-3 {
    width: 492px;
}

.fdo-pop-enter-active {
    transition: opacity var(--ff-dur-enter) var(--ff-ease-enter), transform var(--ff-dur-hover) var(--ff-ease-move);
}

.fdo-pop-leave-active {
    pointer-events: none;
    transition: opacity var(--ff-dur-enter) var(--ff-ease-exit), transform var(--ff-dur-enter) var(--ff-ease-exit);
}

.fdo-pop-enter-from,
.fdo-pop-leave-to {
    opacity: 0;
    transform: translateX(-6px);
}

@media (prefers-reduced-motion: reduce) {
    .fdo-pop-enter-from,
    .fdo-pop-leave-to {
        transform: none;
    }
}

.fdo-head {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 10px 12px 10px 14px;
    border-bottom: 1px solid var(--ff-line);
}

.fdo-head-left {
    display: flex;
    align-items: baseline;
    gap: 8px;
    min-width: 0;
}

.fdo-title {
    font-size: var(--ff-fs-title);
    font-weight: 500;
    color: var(--ff-text-1);
}

.fdo-total {
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
    font-variant-numeric: tabular-nums;
}

.fdo-head-right {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 0 0 auto;
}

.fdo-close {
    width: 26px;
    height: 26px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: var(--ff-r-pill);
    background: transparent;
    color: var(--ff-text-2);
    cursor: pointer;
    transition: background-color var(--ff-dur-hover) ease, color var(--ff-dur-hover) ease;
}

.fdo-close:hover {
    background: var(--ff-ctl-hover);
    color: var(--ff-text-1);
}

.fdo-close:focus-visible,
.fdo-search-clear:focus-visible,
.fdo-chip:focus-visible,
.fdo-picked-clear:focus-visible,
.fdo-empty-btn:focus-visible,
.fdo-btn-ghost:focus-visible,
.fdo-btn-cancel:focus-visible,
.fdo-btn-ok:focus-visible {
    outline: 2px solid var(--ff-focus-ring);
    outline-offset: 1px;
}

.fdo-search-bar {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 10px 14px 6px;
}

.fdo-search-box {
    flex: 1 1 auto;
    min-width: 0;
    height: 32px;
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 8px;
    border: 1px solid var(--ff-tag-glass-line);
    border-radius: var(--ff-r-ctl);
    background: var(--ff-tag-glass-bg);
    transition: border-color var(--ff-dur-hover) ease;
}

.fdo-search-box:focus-within {
    border-color: var(--ff-highlight-line);
}

.fdo-search-icon {
    flex: 0 0 auto;
    color: var(--ff-text-2);
}

.fdo-search-input {
    flex: 1 1 auto;
    min-width: 0;
    height: 100%;
    border: 0;
    background: transparent;
    color: var(--ff-text-1);
    font-family: var(--ff-font);
    font-size: var(--ff-fs-meta);
    outline: 0;
}

.fdo-search-input::placeholder {
    color: var(--ff-placeholder);
}

.fdo-search-clear {
    flex: 0 0 auto;
    width: 20px;
    height: 20px;
    display: grid;
    place-items: center;
    border: 0;
    padding: 0;
    border-radius: 999px;
    background: transparent;
    color: var(--ff-text-2);
    cursor: pointer;
}

.fdo-search-clear:hover {
    color: var(--ff-text-1);
}

.fdo-match-count {
    flex: 0 0 auto;
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
    font-variant-numeric: tabular-nums;
}

.fdo-picked {
    flex: 0 0 auto;
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 8px;
    margin: 4px 14px 2px;
    padding: 6px 8px;
    border-radius: var(--ff-r-ctl);
    background: var(--ff-tag-glass-bg);
    border: 1px solid var(--ff-tag-glass-line);
}

.fdo-picked-list {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    max-height: 62px;
    overflow-y: auto;
}

.fdo-picked-list::-webkit-scrollbar,
.fdo-body::-webkit-scrollbar {
    width: 4px;
}

.fdo-picked-list::-webkit-scrollbar-track,
.fdo-body::-webkit-scrollbar-track {
    background: transparent;
}

.fdo-picked-list::-webkit-scrollbar-thumb,
.fdo-body::-webkit-scrollbar-thumb {
    background: var(--ff-scroll);
    border-radius: 999px;
}

.fdo-picked-list::-webkit-scrollbar-thumb:hover,
.fdo-body::-webkit-scrollbar-thumb:hover {
    background: var(--ff-text-2);
}

.fdo-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 22px;
    max-width: 160px;
    padding: 0 7px;
    border: 1px solid var(--ff-highlight-line);
    border-radius: 999px;
    background: var(--ff-highlight-weak);
    color: var(--ff-text-1);
    font-family: var(--ff-font);
    font-size: var(--ff-fs-eyebrow);
    cursor: pointer;
    transition: background-color var(--ff-dur-hover) ease, border-color var(--ff-dur-hover) ease, color var(--ff-dur-hover) ease;
}

.fdo-chip:hover {
    background: var(--ff-highlight);
    border-color: transparent;
    color: var(--ff-on-highlight);
}

.fdo-chip-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.fdo-picked-clear {
    flex: 0 0 auto;
    height: 22px;
    padding: 0 6px;
    border: 0;
    border-radius: var(--ff-r-pill);
    background: transparent;
    color: var(--ff-text-2);
    font-family: var(--ff-font);
    font-size: var(--ff-fs-eyebrow);
    cursor: pointer;
}

.fdo-picked-clear:hover {
    background: var(--ff-ctl-hover);
    color: var(--ff-text-1);
}

.fdo-body {
    flex: 1 1 auto;
    min-height: 120px;
    max-height: 336px;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 8px 14px 12px;
}

.fdo-grid {
    display: grid;
    gap: 5px;
    grid-template-columns: repeat(2, minmax(0, 1fr));
}

.fdo-grid.is-cols-3 {
    grid-template-columns: repeat(3, minmax(0, 1fr));
}

.fdo-opt {
    display: flex;
    align-items: center;
    gap: 7px;
    height: 30px;
    padding: 0 8px;
    border: 1px solid transparent;
    border-radius: var(--ff-r-pill);
    background: var(--ff-tag-glass-bg);
    color: var(--ff-text-1);
    font-family: var(--ff-font);
    font-size: var(--ff-fs-meta);
    text-align: left;
    cursor: pointer;
}

.fdo-opt:hover {
    background: var(--ff-menu-hover);
}

.fdo-opt.is-on {
    border-color: transparent;
    background: var(--ff-highlight);
    color: var(--ff-on-highlight);
}

.fdo-opt:focus-visible {
    outline: 2px solid var(--ff-focus-ring);
    outline-offset: -2px;
}

.fdo-check {
    flex: 0 0 auto;
    width: 14px;
    height: 14px;
    display: grid;
    place-items: center;
    border-radius: 4px;
    border: 1px solid var(--ff-tag-glass-line);
    background: transparent;
    color: var(--ff-highlight);
    box-sizing: border-box;
}

.fdo-opt.is-on .fdo-check {
    border-color: var(--ff-on-highlight);
    background: var(--ff-on-highlight);
}

.fdo-opt-label {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.fdo-opt-count {
    flex: 0 0 auto;
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
    font-variant-numeric: tabular-nums;
}

.fdo-opt.is-on .fdo-opt-count {
    color: var(--ff-on-highlight);
    opacity: 0.85;
}

.fdo-empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    padding: 36px 12px;
}

.fdo-empty-text {
    margin: 0;
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.fdo-empty-btn {
    height: 26px;
    padding: 0 10px;
    border: 1px solid var(--ff-line);
    border-radius: var(--ff-r-pill);
    background: var(--ff-field);
    color: var(--ff-text-1);
    font-family: var(--ff-font);
    font-size: var(--ff-fs-eyebrow);
    cursor: pointer;
}

.fdo-more {
    margin: 10px 0 0;
    text-align: center;
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
}

.fdo-foot {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 14px;
    border-top: 1px solid var(--ff-line);
    background: transparent;
}

.fdo-foot-right {
    display: flex;
    align-items: center;
    gap: 8px;
}

.fdo-btn-ghost,
.fdo-btn-cancel,
.fdo-btn-ok {
    height: 28px;
    padding: 0 12px;
    border-radius: var(--ff-r-ctl);
    font-family: var(--ff-font);
    font-size: var(--ff-fs-meta);
    cursor: pointer;
    transition: background-color var(--ff-dur-hover) ease, opacity var(--ff-dur-hover) ease;
}

.fdo-btn-ghost {
    border: 0;
    padding: 0 8px;
    background: transparent;
    color: var(--ff-text-2);
}

.fdo-btn-ghost:hover:not(:disabled) {
    background: var(--ff-ctl-hover);
    color: var(--ff-text-1);
}

.fdo-btn-ghost:disabled {
    opacity: 0.4;
    cursor: default;
}

.fdo-btn-cancel {
    border: 1px solid var(--ff-line);
    background: transparent;
    color: var(--ff-text-1);
}

.fdo-btn-cancel:hover {
    background: var(--ff-ctl-hover);
}

.fdo-btn-ok {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 88px;
    gap: 4px;
    border: 0;
    background: var(--ff-highlight);
    color: var(--ff-on-highlight);
    font-weight: 500;
}

.fdo-btn-ok:hover {
    background: var(--ff-highlight-hover);
}

.fdo-btn-ok-n {
    font-variant-numeric: tabular-nums;
}
</style>
