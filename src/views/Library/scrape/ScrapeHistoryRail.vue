<template>
    <aside
        class="scrape-rail"
        :class="{ 'is-collapsed': collapsed, 'is-managing': managing }"
        aria-label="抓取任务与历史记录"
        @keydown.esc="managing && exitManage()"
    >
        <div v-if="managing" class="scrape-rail-head">
            <button
                type="button"
                class="rail-all-btn"
                :aria-pressed="allSelected"
                @click="toggleSelectAll"
            >
                <span class="rail-check" :class="{ 'is-checked': allSelected, 'is-indeterminate': someSelected }" aria-hidden="true">
                    <span v-if="someSelected" class="rail-check-dash" />
                    <n-icon v-else-if="allSelected" :component="CheckmarkOutline" :size="11" />
                </span>
                <span>全选</span>
            </button>
            <button type="button" class="rail-mini-btn" @click="invertSelection">反选</button>
            <span class="rail-sel-spacer" />
            <span v-if="selectedCount > 0" class="rail-sel-count tabular">已选 {{ selectedCount }}</span>
            <button type="button" class="rail-mini-btn rail-mini-btn--done" :disabled="deleting" @click="exitManage">
                完成
            </button>
        </div>

        <div class="scrape-rail-body">
            <template v-if="liveSnap && (liveSnap.status === 'running' || liveSnap.status === 'paused')">
                <div class="scrape-rail-sec">
                    <span>当前任务</span>
                    <span v-if="managing" class="rail-sec-hint">进行中不可删</span>
                </div>
                <button
                    type="button"
                    class="scrape-rail-item is-live"
                    :class="{ 'is-active': !managing && activeJobId === liveSnap.id, 'is-locked': managing }"
                    :disabled="managing"
                    @click="!managing && emit('select', liveSnap.id)"
                >
                    <span
                        class="rail-dot"
                        :class="liveSnap.status === 'paused' ? 'is-warn' : 'is-active'"
                        aria-hidden="true"
                    />
                    <div class="rail-item-main">
                        <div class="rail-item-top">
                            <span class="mono rail-id">#{{ shortJobId(liveSnap.id) }}</span>
                            <span class="rail-count tabular">
                                {{ liveSnap.progress.processed }}/{{ liveSnap.progress.total }}
                            </span>
                        </div>
                        <div class="rail-item-sub">
                            {{ liveSnap.status === 'paused' ? '已暂停' : '运行中' }} · 命中 {{ liveSnap.progress.hits }}
                        </div>
                    </div>
                </button>
            </template>

            <template v-if="interruptedJobs.length">
                <div class="scrape-rail-sec" :class="{ 'is-with-action': !managing && deletableCount > 0 }">
                    <span class="rail-sec-title">
                        <span>中断待续</span>
                        <span class="rail-sec-count tabular">{{ interruptedJobs.length }}</span>
                    </span>
                    <button
                        v-if="!managing && deletableCount > 0"
                        type="button"
                        class="rail-manage-btn"
                        title="批量选择并删除历史任务记录"
                        @click="enterManage"
                    >
                        <n-icon :component="CheckboxOutline" :size="12" />
                        <span>管理</span>
                    </button>
                </div>
                <button
                    v-for="j in interruptedJobs"
                    :key="j.jobId"
                    type="button"
                    class="scrape-rail-item"
                    :class="{
                        'is-active': !managing && activeJobId === j.jobId,
                        'is-selected': managing && selectedIds.has(j.jobId),
                    }"
                    :role="managing ? 'checkbox' : undefined"
                    :aria-checked="managing ? selectedIds.has(j.jobId) : undefined"
                    @click="onRowClick(j.jobId, $event)"
                >
                    <span
                        v-if="managing"
                        class="rail-check"
                        :class="{ 'is-checked': selectedIds.has(j.jobId) }"
                        aria-hidden="true"
                    >
                        <n-icon v-if="selectedIds.has(j.jobId)" :component="CheckmarkOutline" :size="11" />
                    </span>
                    <span class="rail-dot is-warn" aria-hidden="true" />
                    <div class="rail-item-main">
                        <div class="rail-item-top">
                            <span class="mono rail-id">#{{ shortJobId(j.jobId) }}</span>
                            <span class="rail-count tabular">{{ j.processed }}/{{ j.total }}</span>
                        </div>
                        <div class="rail-item-sub">
                            {{ resolveScopeLabel(j.serial, j.scope, disks) }} · 中断
                        </div>
                    </div>
                </button>
            </template>

            <div
                v-if="!managing || liveSnap || interruptedJobs.length"
                class="scrape-rail-sec"
                :class="{ 'is-with-action': !managing && deletableCount > 0 && !interruptedJobs.length }"
            >
                <span class="rail-sec-title">
                    <span>历史任务</span>
                    <span class="rail-sec-count tabular">{{ pastJobs.length }}</span>
                </span>
                <button
                    v-if="!managing && deletableCount > 0 && !interruptedJobs.length"
                    type="button"
                    class="rail-manage-btn"
                    title="批量选择并删除历史任务记录"
                    @click="enterManage"
                >
                    <n-icon :component="CheckboxOutline" :size="12" />
                    <span>管理</span>
                </button>
            </div>

            <div v-if="!pastJobs.length && !liveSnap && !interruptedJobs.length" class="scrape-rail-empty">
                暂无历史抓取记录
            </div>

            <button
                v-for="j in pastJobs"
                :key="j.jobId"
                type="button"
                class="scrape-rail-item"
                :class="{
                    'is-active': !managing && activeJobId === j.jobId,
                    'is-selected': managing && selectedIds.has(j.jobId),
                }"
                :role="managing ? 'checkbox' : undefined"
                :aria-checked="managing ? selectedIds.has(j.jobId) : undefined"
                @click="onRowClick(j.jobId, $event)"
            >
                <span
                    v-if="managing"
                    class="rail-check"
                    :class="{ 'is-checked': selectedIds.has(j.jobId) }"
                    aria-hidden="true"
                >
                    <n-icon v-if="selectedIds.has(j.jobId)" :component="CheckmarkOutline" :size="11" />
                </span>
                <span class="rail-dot" :class="dotClassOf(j.status)" aria-hidden="true" />
                <div class="rail-item-main">
                    <div class="rail-item-top">
                        <span class="mono rail-id">#{{ shortJobId(j.jobId) }}</span>
                        <span class="rail-count tabular">{{ j.hits }}/{{ j.total }}</span>
                    </div>
                    <div class="rail-item-sub">
                        <span class="rail-scope">{{ resolveScopeLabel(j.serial, j.scope, disks) }}</span>
                        <span class="rail-time">{{ formatShortTime(j.startedAt) }}</span>
                    </div>
                </div>
            </button>
        </div>

        <!-- 底部操作栏常驻：按 activeJobId 挂载/卸载会让上方列表高度跳一截 -->
        <div class="scrape-rail-foot">
            <button
                v-if="managing"
                type="button"
                class="scrape-del-btn"
                :disabled="selectedCount === 0 || deleting"
                @click="requestDeleteSelected"
            >
                <n-icon :component="TrashOutline" :size="14" />
                <span>{{ deleting ? '正在删除…' : `删除所选 (${selectedCount})` }}</span>
            </button>
            <button
                v-else
                type="button"
                class="scrape-new-btn"
                :disabled="activeJobId === ''"
                @click="emit('select', '')"
            >
                <n-icon :component="AddOutline" :size="15" />
                <span>新建抓取</span>
            </button>
        </div>
    </aside>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { NIcon } from 'naive-ui';
import { AddOutline, CheckboxOutline, CheckmarkOutline, TrashOutline } from '@vicons/ionicons5';
import type { DiskRow, MetadataHttpJobSnapshot, ScrapeJobRecord, ScrapeJobStatus } from '../../../../shared/contracts';
import { resolveScopeLabel, shortJobId } from './scrapeModel';

const props = defineProps<{
    collapsed: boolean;
    activeJobId: string;
    liveSnap: MetadataHttpJobSnapshot | null;
    interruptedJobs: ScrapeJobRecord[];
    historyJobs: ScrapeJobRecord[];
    disks: DiskRow[];
    deleting?: boolean;
}>();

const emit = defineEmits<{
    select: [jobId: string];
    'delete-jobs': [jobIds: string[]];
}>();

const pastJobs = computed(() => {
    const liveId = props.liveSnap && (props.liveSnap.status === 'running' || props.liveSnap.status === 'paused')
        ? props.liveSnap.id
        : '';
    const interruptedIds = new Set(props.interruptedJobs.map((j) => j.jobId));
    return props.historyJobs.filter((j) => j.jobId !== liveId && !interruptedIds.has(j.jobId));
});

const deletableIds = computed(() => [
    ...props.interruptedJobs.map((j) => j.jobId),
    ...pastJobs.value.map((j) => j.jobId),
]);
const deletableCount = computed(() => deletableIds.value.length);

const managing = ref(false);
const selectedIds = ref<Set<string>>(new Set());
let anchorIndex = -1;

const selectedCount = computed(() => selectedIds.value.size);
const allSelected = computed(() => deletableCount.value > 0 && selectedCount.value === deletableCount.value);
const someSelected = computed(() => selectedCount.value > 0 && selectedCount.value < deletableCount.value);

function enterManage() {
    if (deletableCount.value === 0) return;
    managing.value = true;
    selectedIds.value = new Set();
    anchorIndex = -1;
}

function exitManage() {
    managing.value = false;
    selectedIds.value = new Set();
    anchorIndex = -1;
}

function toggleSelectAll() {
    if (allSelected.value) {
        selectedIds.value = new Set();
        anchorIndex = -1;
    } else {
        selectedIds.value = new Set(deletableIds.value);
        anchorIndex = deletableIds.value.length - 1;
    }
}

function invertSelection() {
    const next = new Set<string>();
    for (const id of deletableIds.value) {
        if (!selectedIds.value.has(id)) next.add(id);
    }
    selectedIds.value = next;
    anchorIndex = -1;
}

function onRowClick(jobId: string, ev: MouseEvent) {
    if (!managing.value) {
        emit('select', jobId);
        return;
    }
    const ordered = deletableIds.value;
    const idx = ordered.indexOf(jobId);
    if (idx < 0) return;

    if (ev.shiftKey && anchorIndex >= 0 && anchorIndex < ordered.length) {
        const lo = Math.min(anchorIndex, idx);
        const hi = Math.max(anchorIndex, idx);
        const next = new Set(selectedIds.value);
        for (let i = lo; i <= hi; i++) {
            next.add(ordered[i]!);
        }
        selectedIds.value = next;
        return;
    }

    const next = new Set(selectedIds.value);
    if (next.has(jobId)) next.delete(jobId);
    else next.add(jobId);
    selectedIds.value = next;
    anchorIndex = idx;
}

function requestDeleteSelected() {
    if (!selectedIds.value.size || props.deleting) return;
    emit('delete-jobs', [...selectedIds.value]);
}

watch(deletableIds, (ids) => {
    const valid = new Set(ids);
    if (selectedIds.value.size > 0) {
        const next = new Set([...selectedIds.value].filter((id) => valid.has(id)));
        if (next.size !== selectedIds.value.size) selectedIds.value = next;
    }
    if (managing.value && ids.length === 0) {
        exitManage();
    }
});

watch(
    () => props.collapsed,
    (isCollapsed) => {
        if (isCollapsed && managing.value) exitManage();
    },
);

defineExpose({ exitManage });

function dotClassOf(status: ScrapeJobStatus): string {
    if (status === 'done') return 'is-ok';
    if (status === 'error') return 'is-err';
    if (status === 'paused' || status === 'interrupted') return 'is-warn';
    if (status === 'running') return 'is-active';
    return 'is-muted';
}

function formatShortTime(ts: number): string {
    if (!ts) return '';
    const d = new Date(ts);
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const hh = String(d.getHours()).padStart(2, '0');
    const mi = String(d.getMinutes()).padStart(2, '0');
    return `${mm}-${dd} ${hh}:${mi}`;
}
</script>

<style lang="less" scoped src="./scrape.less"></style>
