<template>
    <aside class="scrape-rail" :class="{ 'is-collapsed': collapsed }" aria-label="抓取任务与历史记录">
        <div class="scrape-rail-body">
            <template v-if="liveSnap && (liveSnap.status === 'running' || liveSnap.status === 'paused')">
                <div class="scrape-rail-sec">当前任务</div>
                <button
                    type="button"
                    class="scrape-rail-item is-live"
                    :class="{ 'is-active': activeJobId === liveSnap.id }"
                    @click="emit('select', liveSnap.id)"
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
                <div class="scrape-rail-sec">中断待续</div>
                <button
                    v-for="j in interruptedJobs"
                    :key="j.jobId"
                    type="button"
                    class="scrape-rail-item"
                    :class="{ 'is-active': activeJobId === j.jobId }"
                    @click="emit('select', j.jobId)"
                >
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

            <div class="scrape-rail-sec">
                <span>历史任务</span>
                <span class="rail-sec-count tabular">{{ pastJobs.length }}</span>
            </div>

            <div v-if="!pastJobs.length && !liveSnap && !interruptedJobs.length" class="scrape-rail-empty">
                暂无历史抓取记录
            </div>

            <button
                v-for="j in pastJobs"
                :key="j.jobId"
                type="button"
                class="scrape-rail-item"
                :class="{ 'is-active': activeJobId === j.jobId }"
                @click="emit('select', j.jobId)"
            >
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

        <div v-if="activeJobId !== ''" class="scrape-rail-foot">
            <button
                type="button"
                class="scrape-new-btn"
                @click="emit('select', '')"
            >
                <n-icon :component="AddOutline" :size="15" />
                <span>新建抓取</span>
            </button>
        </div>
    </aside>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { NIcon } from 'naive-ui';
import { AddOutline } from '@vicons/ionicons5';
import type { DiskRow, MetadataHttpJobSnapshot, ScrapeJobRecord, ScrapeJobStatus } from '../../../../shared/contracts';
import { resolveScopeLabel, shortJobId } from './scrapeModel';

const props = defineProps<{
    collapsed: boolean;
    activeJobId: string;
    liveSnap: MetadataHttpJobSnapshot | null;
    interruptedJobs: ScrapeJobRecord[];
    historyJobs: ScrapeJobRecord[];
    disks: DiskRow[];
}>();

const emit = defineEmits<{
    select: [jobId: string];
}>();

const pastJobs = computed(() => {
    const liveId = props.liveSnap && (props.liveSnap.status === 'running' || props.liveSnap.status === 'paused')
        ? props.liveSnap.id
        : '';
    const interruptedIds = new Set(props.interruptedJobs.map((j) => j.jobId));
    return props.historyJobs.filter((j) => j.jobId !== liveId && !interruptedIds.has(j.jobId));
});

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
