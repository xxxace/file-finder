<template>
    <div class="scrape-job-wrap">
        <!-- 主控态势头 -->
        <section class="scrape-card scrape-status-card" aria-label="任务执行态势">
            <div class="scrape-status-top">
                <div class="scrape-status-metrics">
                    <span class="scrape-status-pill" :class="`is-${statusTone}`">
                        <span class="pill-dot" aria-hidden="true" />
                        <span>{{ statusLabel }}</span>
                    </span>
                    <span class="scrape-progress-num tabular">
                        <b>{{ snap?.progress.processed ?? 0 }}</b> / {{ snap?.progress.total ?? 0 }}
                    </span>
                    <span class="scrape-breakdown tabular">
                        <template v-if="isFinished">
                            共 {{ summary.total }} 部：成功 {{ summary.ok }} · 未命中 {{ summary.noMatch }} · 被拦 {{ summary.blocked }}
                        </template>
                        <template v-else>
                            命中 {{ snap?.progress.hits ?? 0 }} · 未命中 {{ snap?.progress.misses ?? 0 }} · 被拦 {{ snap?.progress.blocked ?? 0 }}
                        </template>
                    </span>
                    <span v-if="elapsedText" class="scrape-eta tabular">已用 {{ elapsedText }}</span>
                    <span v-if="etaText" class="scrape-eta tabular">还剩约 {{ etaText }}</span>
                </div>

                <div class="scrape-status-acts">
                    <template v-if="isInterrupted">
                        <button
                            type="button"
                            class="scrape-btn scrape-btn--primary"
                            :disabled="acting || isBusyOther"
                            @click="emit('resume-interrupted')"
                        >
                            <n-icon :component="PlayOutline" :size="14" />
                            <span>断点继续</span>
                        </button>
                    </template>
                    <template v-else-if="viewingIsLive && snap?.status === 'running'">
                        <button
                            type="button"
                            class="scrape-btn scrape-btn--outline"
                            :disabled="acting"
                            @click="emit('pause')"
                        >
                            <n-icon :component="PauseOutline" :size="14" />
                            <span>暂停</span>
                        </button>
                        <button
                            type="button"
                            class="scrape-btn scrape-btn--danger"
                            :disabled="acting"
                            @click="emit('stop')"
                        >
                            <n-icon :component="StopOutline" :size="14" />
                            <span>终止</span>
                        </button>
                    </template>
                    <template v-else-if="viewingIsLive && snap?.status === 'paused'">
                        <button
                            v-if="paceBanner?.kind === 'login'"
                            type="button"
                            class="scrape-btn scrape-btn--primary"
                            :disabled="acting"
                            @click="emit('resume')"
                        >
                            <span>前置登录窗口 / 继续</span>
                        </button>
                        <button
                            v-else
                            type="button"
                            class="scrape-btn scrape-btn--primary"
                            :disabled="acting"
                            @click="emit('resume')"
                        >
                            <n-icon :component="PlayOutline" :size="14" />
                            <span>{{ paceBanner?.kind === 'circuit' ? '继续重试' : '继续' }}</span>
                        </button>
                        <button
                            type="button"
                            class="scrape-btn scrape-btn--danger"
                            :disabled="acting"
                            @click="emit('stop')"
                        >
                            <n-icon :component="StopOutline" :size="14" />
                            <span>终止</span>
                        </button>
                    </template>
                    <template v-else>
                        <button
                            v-if="summary.blockedTargets.length > 0"
                            type="button"
                            class="scrape-btn scrape-btn--outline"
                            :disabled="acting || isBusyAny"
                            @click="emit('retry-blocked')"
                        >
                            仅重抓被拦 {{ summary.blockedTargets.length }} 部
                        </button>
                        <button
                            v-if="summary.failedTargets.length > 0"
                            type="button"
                            class="scrape-btn scrape-btn--primary"
                            :disabled="acting || isBusyAny"
                            @click="emit('retry-failed')"
                        >
                            <n-icon :component="RefreshOutline" :size="14" />
                            <span>重试失败的 {{ summary.failedTargets.length }} 部</span>
                        </button>
                        <button
                            v-if="summary.ok > 0"
                            type="button"
                            class="scrape-btn scrape-btn--ghost"
                            @click="emit('view-works')"
                        >
                            去作品库查看
                        </button>
                    </template>
                </div>
            </div>

            <!-- 2px 线性进度轨 -->
            <div class="scrape-progress-track" aria-hidden="true">
                <div class="scrape-progress-fill" :style="{ transform: `scaleX(${progressRatio})` }" />
            </div>

            <!-- 节拍 / 冷却 / 阻塞条幅：槽位常驻（无内容时只隐身不塌陷），
                 否则切换不同状态的任务时态势卡高度会变、下方面板跟着跳 -->
            <div
                class="scrape-pace-bar"
                :class="paceBanner ? `is-${paceBanner.tone}` : 'is-empty'"
                :aria-hidden="paceBanner ? undefined : 'true'"
            >
                <span class="pace-dot" aria-hidden="true" />
                <span class="pace-text tabular">{{ paceBanner?.text ?? '' }}</span>
            </div>
        </section>

        <!-- 明细过滤与工具条 -->
        <section class="scrape-card scrape-table-card">
            <div class="scrape-toolbar">
                <div class="scrape-filter-pills" role="group" aria-label="结果状态筛选">
                    <button
                        v-for="pill in filterPills"
                        :key="pill.key"
                        type="button"
                        class="scrape-filter-pill"
                        :class="{ 'is-on': rowFilter === pill.key }"
                        :aria-pressed="rowFilter === pill.key"
                        @click="emit('update:rowFilter', pill.key)"
                    >
                        <span>{{ pill.label }}</span>
                        <span class="pill-count tabular">{{ pill.count }}</span>
                    </button>
                </div>

                <div class="scrape-toolbar-right">
                    <input
                        :value="rowQuery"
                        type="text"
                        class="scrape-query-input"
                        placeholder="过滤番号 / 片名…"
                        aria-label="过滤番号或片名"
                        @input="emit('update:rowQuery', ($event.target as HTMLInputElement).value)"
                    />
                    <button
                        type="button"
                        class="scrape-btn scrape-btn--ghost"
                        :class="{ 'is-on': inspectorOpen && inspectorTab === 'compare' }"
                        @click="emit('toggle-inspector', 'compare')"
                    >
                        对照
                    </button>
                    <button
                        type="button"
                        class="scrape-btn scrape-btn--ghost"
                        :class="{ 'is-on': inspectorOpen && inspectorTab === 'events' }"
                        @click="emit('toggle-inspector', 'events')"
                    >
                        日志
                    </button>
                </div>
            </div>

            <div v-if="!filteredRows.length" class="scrape-empty-box">
                <div class="scrape-loading-text">
                    {{ itemsLoading ? '正在加载任务明细…' : '当前筛选条件下没有记录' }}
                </div>
            </div>

            <div v-else class="scrape-table-scroll">
                <table class="scrape-table scrape-table--job">
                    <thead>
                        <tr>
                            <th class="col-jstatus">状态</th>
                            <th class="col-jcode">番号</th>
                            <th class="col-jtitle">片名 / 路径</th>
                            <th class="col-jfields">完整度</th>
                            <th class="col-jsite">站点 · 耗时</th>
                            <th class="col-jreason">服务端原因</th>
                            <th class="col-jact">操作</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr
                            v-for="row in filteredRows"
                            :key="row.writeRel"
                            class="scrape-row"
                            :class="{
                                'is-inflight': row.isInflight,
                                'is-selected': inspectorOpen && selectedWorkKey === row.workKey && row.workKey !== '',
                            }"
                            :tabindex="row.workKey ? 0 : undefined"
                            @click="row.workKey && emit('inspect-row', row)"
                            @keydown.enter.self="row.workKey && emit('inspect-row', row)"
                            @keydown.space.prevent.self="row.workKey && emit('inspect-row', row)"
                        >
                            <td class="col-jstatus">
                                <span class="status-badge" :class="`is-${statusInfo(row).tone}`">
                                    <span v-if="row.isInflight" class="status-pulse-dot" aria-hidden="true" />
                                    <span>{{ statusInfo(row).badge }}</span>
                                </span>
                            </td>
                            <td class="col-jcode">
                                <span class="mono code-text">{{ row.workKey || '—' }}</span>
                            </td>
                            <td class="col-jtitle">
                                <div class="title-cell">
                                    <span class="title-main" :title="row.title || row.target.workRel || row.writeRel">
                                        {{ row.title || row.target.workRel || row.target.name }}
                                    </span>
                                </div>
                            </td>
                            <td class="col-jfields">
                                <div
                                    class="field-micro"
                                    v-tip="fieldTip(row)"
                                >
                                    <span class="field-ratio tabular">{{ fieldInfo(row).count }}/6</span>
                                    <span class="field-dots" aria-hidden="true">
                                        <span
                                            v-for="bit in fieldInfo(row).bits"
                                            :key="bit.key"
                                            class="field-dot"
                                            :class="{ 'is-filled': bit.filled }"
                                        />
                                    </span>
                                </div>
                            </td>
                            <td class="col-jsite">
                                <span class="site-dur tabular">
                                    <template v-if="row.hitCache">本地缓存 · 0ms</template>
                                    <template v-else-if="row.hitSite">
                                        {{ row.hitSite }} · {{ formatDurationMs(row.durationMs) }}
                                    </template>
                                    <template v-else-if="row.durationMs">
                                        JavDB · {{ formatDurationMs(row.durationMs) }}
                                    </template>
                                    <template v-else>—</template>
                                </span>
                            </td>
                            <td class="col-jreason">
                                <div class="reason-cell" :title="statusInfo(row).reasonText">
                                    <span
                                        v-if="statusInfo(row).reasonTag"
                                        class="reason-tag"
                                        :class="`is-${statusInfo(row).tone}`"
                                    >
                                        {{ statusInfo(row).reasonTag }}
                                    </span>
                                    <span class="reason-text">{{ statusInfo(row).reasonText }}</span>
                                </div>
                            </td>
                            <td class="col-jact" @click.stop>
                                <div class="row-acts">
                                    <button
                                        v-if="row.status === 'ok' && row.workKey"
                                        type="button"
                                        class="scrape-thumb-btn"
                                        :aria-label="`预览 ${row.workKey}`"
                                        v-tip="'查看预览图与详情'"
                                        @click="emit('open-work', row)"
                                    >
                                        <img
                                            v-if="rowThumbSrc(row) && !isThumbBroken(row)"
                                            :src="rowThumbSrc(row)"
                                            :alt="row.title || row.workKey"
                                            class="scrape-thumb-img"
                                            loading="lazy"
                                            decoding="async"
                                            @error="markThumbBroken(row)"
                                        />
                                        <span v-else class="scrape-thumb-fallback" aria-hidden="true">
                                            <n-icon :component="ImageOutline" :size="15" />
                                        </span>
                                        <span class="scrape-thumb-mask" aria-hidden="true">
                                            <n-icon :component="EyeOutline" :size="16" class="scrape-thumb-eye" />
                                        </span>
                                    </button>
                                    <button
                                        v-if="row.workKey && !isBusyAny && row.status !== 'ok'"
                                        type="button"
                                        class="row-link-btn"
                                        @click="emit('rescrape-row', row)"
                                    >
                                        重抓
                                    </button>
                                </div>
                            </td>
                        </tr>
                    </tbody>
                </table>
            </div>
        </section>
    </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { NIcon } from 'naive-ui';
import { EyeOutline, ImageOutline, PauseOutline, PlayOutline, RefreshOutline, StopOutline } from '@vicons/ionicons5';
import { apiUrl } from '@/utils/request';
import { thumbUrl } from '@/utils/thumb';
import type { MetadataHttpJobSnapshot } from '../../../../shared/contracts';
import {
    describeRowStatus,
    estimateEtaMs,
    extractFieldBits,
    formatCountdown,
    formatDurationMs,
    formatElapsedMs,
    type PaceBannerState,
    type ScrapeDisplayRow,
    type ScrapeRowFilter,
    type ScrapeSummary,
} from './scrapeModel';

const props = defineProps<{
    snap: MetadataHttpJobSnapshot | null;
    viewingIsLive: boolean;
    isInterrupted: boolean;
    isBusyAny: boolean;
    isBusyOther: boolean;
    acting: boolean;
    paceBanner: PaceBannerState | null;
    nowMs: number;
    rows: ScrapeDisplayRow[];
    filteredRows: ScrapeDisplayRow[];
    summary: ScrapeSummary;
    rowFilter: ScrapeRowFilter;
    rowQuery: string;
    inspectorOpen: boolean;
    inspectorTab: 'compare' | 'events';
    selectedWorkKey: string;
    itemsLoading?: boolean;
}>();

const emit = defineEmits<{
    pause: [];
    resume: [];
    stop: [];
    'resume-interrupted': [];
    'retry-failed': [];
    'retry-blocked': [];
    'view-works': [];
    'update:rowFilter': [ScrapeRowFilter];
    'update:rowQuery': [string];
    'toggle-inspector': ['compare' | 'events'];
    'inspect-row': [row: ScrapeDisplayRow];
    'open-work': [row: ScrapeDisplayRow];
    'rescrape-row': [row: ScrapeDisplayRow];
}>();

const isFinished = computed(() => {
    if (props.isInterrupted) return false;
    const s = props.snap?.status;
    return s === 'done' || s === 'cancelled' || s === 'error';
});

const statusTone = computed<'active' | 'warn' | 'ok' | 'err' | 'muted'>(() => {
    if (props.isInterrupted) return 'warn';
    const s = props.snap?.status;
    if (s === 'running') return 'active';
    if (s === 'paused') return 'warn';
    if (s === 'done') return 'ok';
    if (s === 'error') return 'err';
    return 'muted';
});

const statusLabel = computed(() => {
    if (props.isInterrupted) return '已中断';
    const s = props.snap?.status;
    if (s === 'running') return '运行中';
    if (s === 'paused') return '已暂停';
    if (s === 'done') return '已完成';
    if (s === 'cancelled') return '已终止';
    if (s === 'error') return '异常结束';
    return '未知';
});

const progressRatio = computed(() => {
    const total = props.snap?.progress.total ?? 0;
    const done = props.snap?.progress.processed ?? 0;
    if (total <= 0) return 0;
    return Math.max(0, Math.min(1, done / total));
});

const elapsedText = computed(() => {
    const ms = formatElapsedMs(props.snap, props.nowMs);
    return ms === null ? '' : formatCountdown(ms);
});

const etaText = computed(() => {
    const eta = estimateEtaMs(props.snap, props.nowMs, props.rows);
    return eta === null ? '' : formatCountdown(eta);
});

const filterPills = computed<Array<{ key: ScrapeRowFilter; label: string; count: number }>>(() => [
    { key: 'all', label: '全部', count: props.rows.length },
    { key: 'ok', label: '命中', count: props.summary.ok },
    { key: 'no-match', label: '未命中', count: props.summary.noMatch },
    { key: 'blocked', label: '被拦', count: props.summary.blocked },
    { key: 'error', label: '出错', count: props.summary.error },
]);

function statusInfo(row: ScrapeDisplayRow) {
    return describeRowStatus(row);
}

function fieldInfo(row: ScrapeDisplayRow) {
    return extractFieldBits(row.metadata);
}

function fieldTip(row: ScrapeDisplayRow): string {
    const info = fieldInfo(row);
    if (info.count === 0) return '暂无抽取字段';
    if (info.count === info.total) return '核心 6 项字段全部齐全';
    return `缺失核心字段：${info.missingLabels.join('、')}`;
}

const brokenSrcs = ref<Set<string>>(new Set());

function rowThumbSrc(row: ScrapeDisplayRow): string {
    if (row.coverThumb) return thumbUrl(row.coverThumb);
    const remote = row.row?.coverUrl;
    return remote ? apiUrl(`/assistant/preview?url=${encodeURIComponent(remote)}`) : '';
}

function rowThumbKey(row: ScrapeDisplayRow): string {
    return `${row.writeRel}|${rowThumbSrc(row)}`;
}

function isThumbBroken(row: ScrapeDisplayRow): boolean {
    return brokenSrcs.value.has(rowThumbKey(row));
}

function markThumbBroken(row: ScrapeDisplayRow) {
    const key = rowThumbKey(row);
    if (brokenSrcs.value.has(key)) return;
    const next = new Set(brokenSrcs.value);
    next.add(key);
    brokenSrcs.value = next;
}
</script>

<style lang="less" scoped src="./scrape.less"></style>
