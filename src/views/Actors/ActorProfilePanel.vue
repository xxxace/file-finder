<template>
    <n-drawer :show="show" :width="480" placement="right" @update:show="(v) => emit('update:show', v)">
        <n-drawer-content closable title="演员资料补全">
            <div class="ap-panel">
                <!-- 1. 全库扫描统计与批量发起 -->
                <section class="summary-card">
                    <div class="summary-top">
                        <span class="ap-section-title">全库状态</span>
                        <button type="button" class="ffw-btn ffw-btn--ghost ap-compact-btn" :disabled="loading"
                            @click="emit('refresh-scan')">
                            <n-icon :component="RefreshOutline" :size="13" />
                            <span>{{ loading ? '扫描中…' : '刷新统计' }}</span>
                        </button>
                    </div>

                    <div v-if="scan" class="ap-kpi-grid">
                        <div class="ap-kpi">
                            <span class="ap-kpi__val">{{ scan.counts.pending }}</span>
                            <span class="ap-kpi__lbl">待补</span>
                        </div>
                        <div class="ap-kpi">
                            <span class="ap-kpi__val" :class="{ 'is-warn': pendingItems.length > 0 }">
                                {{ pendingItems.length }}
                            </span>
                            <span class="ap-kpi__lbl">待处理</span>
                        </div>
                        <div class="ap-kpi">
                            <span class="ap-kpi__val is-ok">{{ scan.counts.done }}</span>
                            <span class="ap-kpi__lbl">已补齐</span>
                        </div>
                        <div class="ap-kpi">
                            <span class="ap-kpi__val">{{ scan.counts.deprecated }}</span>
                            <span class="ap-kpi__lbl">已放弃</span>
                        </div>
                    </div>

                    <div v-if="scan?.counts.refConflict" class="ap-alert-line">
                        <n-icon :component="WarningOutline" :size="14" class="ap-alert-ico" />
                        <span>存在 <b>{{ scan.counts.refConflict }}</b> 位站点 ID 冲突演员，请在下方面板打开主页合并</span>
                    </div>

                    <div class="ap-batch-bar">
                        <div class="ap-inline-lbl" title="每批最多处理的演员数（0 表示不限）">
                            <span>每批上限</span>
                            <n-input-number v-model:value="limitDraft" size="small" :min="0" :max="500"
                                :step="5" :precision="0" button-placement="both" placeholder="0不限"
                                :input-props="{ 'aria-label': '每批最多处理的演员数' }"
                                class="ap-num-box" />
                        </div>
                        <n-checkbox v-model:checked="refreshMode" size="small">刷新已有</n-checkbox>
                        <span class="ap-spacer" />
                        <button type="button" class="ffw-btn ffw-btn--primary" :disabled="isActive" @click="onStartBatch">
                            {{ refreshMode ? '批量刷新' : '开始补资料' }}
                        </button>
                    </div>

                    <div v-if="notFoundCount > 0 || ambiguousCount > 0" class="ap-retry-group">
                        <span class="ap-sub-lbl">分组重试</span>
                        <button v-if="notFoundCount > 0" type="button" class="ffw-btn ap-compact-btn" :disabled="isActive"
                            @click="emit('start', { retryFailed: true, retrySubtype: 'not_found', limit: safeLimit })">
                            重试未找到 ({{ notFoundCount }})
                        </button>
                        <button v-if="ambiguousCount > 0" type="button" class="ffw-btn ap-compact-btn" :disabled="isActive"
                            @click="emit('start', { retryFailed: true, retrySubtype: 'ambiguous', limit: safeLimit })">
                            重跑歧义 ({{ ambiguousCount }})
                        </button>
                    </div>
                </section>

                <!-- 2. 断点续跑条 -->
                <section v-if="interruptedJob && !isActive" class="ap-interrupt-card">
                    <div class="ap-interrupt-info">
                        <span class="ap-section-title">上次有未完成任务</span>
                        <span class="ap-sub-lbl">进度 {{ interruptedJob.processed }} / {{ interruptedJob.total }}，可从断点直接继续</span>
                    </div>
                    <div class="ap-interrupt-acts">
                        <button type="button" class="ffw-btn ffw-btn--primary"
                            @click="emit('resume-interrupted', interruptedJob.jobId)">
                            继续运行
                        </button>
                        <button type="button" class="ffw-btn ffw-btn--ghost ap-compact-btn"
                            @click="emit('delete-interrupted', interruptedJob.jobId)">
                            删除
                        </button>
                    </div>
                </section>

                <!-- 3. 当前 / 最近任务进度与明细（视觉同 AvatarFillPanel + TaskPanel） -->
                <section v-if="job" class="summary-card">
                    <div class="summary-top">
                        <span class="ap-section-title">{{ statusLabel }}</span>
                        <span class="count-text">{{ job.progress.processed }} / {{ job.progress.total }}</span>
                    </div>
                    <div class="bar-track">
                        <div class="bar-fill" :style="{ transform: `scaleX(${Math.max(0, Math.min(100, percent)) / 100})` }" />
                    </div>
                    <div class="stats-row">
                        <span>命中 <b>{{ job.progress.hits }}</b></span>
                        <span>未命中/异常 <b>{{ job.progress.misses }}</b></span>
                        <span v-if="job.progress.blocked">被拦 <b>{{ job.progress.blocked }}</b></span>
                    </div>
                    <div v-if="job.progress.current" class="current-line">
                        正在处理：{{ job.progress.current }}
                    </div>
                    <div v-if="countdownText" class="ap-countdown">{{ countdownText }}</div>
                    <div v-if="job.message" class="ap-job-msg">{{ job.message }}</div>

                    <div v-if="isActive" class="ctrl-acts">
                        <button v-if="job.status === 'running'" type="button" class="ffw-btn" :disabled="Boolean(acting)"
                            @click="emit('control', 'pause')">
                            暂停
                        </button>
                        <button v-else type="button" class="ffw-btn ffw-btn--primary" :disabled="Boolean(acting)"
                            @click="emit('control', 'resume')">
                            继续
                        </button>
                        <button type="button" class="ffw-btn ffw-btn--danger" :disabled="Boolean(acting)"
                            @click="emit('control', 'cancel')">
                            终止
                        </button>
                    </div>

                    <div v-if="job.rows.length" class="ffw-filter-bar ap-filter-wrap">
                        <button v-for="tabOpt in filterTabs" :key="tabOpt.key" type="button" class="ffw-filter-chip"
                            :class="{ 'is-on': rowFilter === tabOpt.key }" :aria-pressed="rowFilter === tabOpt.key"
                            @click="rowFilter = tabOpt.key">
                            <span>{{ tabOpt.label }}</span>
                            <b v-if="tabOpt.count">{{ tabOpt.count }}</b>
                        </button>
                    </div>

                    <div v-if="filteredRows.length" class="ffw-rows ap-scroll-rows">
                        <div v-for="r in filteredRows" :key="r.writeRel" class="ap-task-item">
                            <div class="at-row">
                                <div class="at-row__main" role="button" tabindex="0"
                                    :title="`${r.canonicalName} · 打开演员主页`"
                                    @click="emit('open-actor', r.actorId)"
                                    @keydown.enter.prevent="emit('open-actor', r.actorId)"
                                    @keydown.space.prevent="emit('open-actor', r.actorId)">
                                    <div class="at-row__name">
                                        <span>{{ r.canonicalName }}</span>
                                        <span v-if="r.minnanoId" class="ap-id-tag">#{{ r.minnanoId }}</span>
                                        <span v-if="r.matchedBy" class="ap-mini-tag">{{ matchLabel(r.matchedBy) }}</span>
                                        <span v-if="r.filledCount > 0" class="ap-mini-tag">{{ r.filledCount }} 项</span>
                                    </div>
                                    <div class="at-row__msg">
                                        <span v-if="r.message">{{ r.message }}</span>
                                        <span v-else-if="r.minnanoName">{{ r.minnanoName }}</span>
                                        <span v-if="r.aliasConflicts?.length" class="ap-warn-txt">
                                            · 别名跳过: {{ r.aliasConflicts.join(', ') }}
                                        </span>
                                    </div>
                                </div>
                                <span class="at-badge" :class="`is-${classifyItemFilter(r.status) || 'muted'}`">
                                    {{ rowStatusLabel(r) }}
                                </span>
                            </div>
                        </div>
                    </div>
                </section>

                <!-- 4. 常驻待处理队列（候选点选 / 单行双模式手工补救 / 放弃） -->
                <section class="summary-card">
                    <div class="summary-top">
                        <span class="ap-section-title">待处理裁定 ({{ pendingItems.length }})</span>
                        <span class="ap-sub-lbl">点选或指定即固化线索</span>
                    </div>

                    <div v-if="!pendingItems.length" class="ap-empty">当前没有待人工处理的演员</div>

                    <div v-else class="ap-pending-list">
                        <div v-for="item in pendingItems" :key="item.actorId" class="ap-pending-item">
                            <div class="ap-pending-head">
                                <button type="button" class="ap-link-name" @click="emit('open-actor', item.actorId)">
                                    {{ item.canonicalName }}
                                </button>
                                <div class="ap-pending-head__acts">
                                    <span class="at-badge" :class="item.reason === 'ref_conflict' ? 'is-error' : 'is-no-match'">
                                        {{ pendingReasonLabel(item) }}
                                    </span>
                                    <button type="button" class="ffw-btn ffw-btn--ghost ap-compact-btn ap-drop-btn"
                                        :disabled="isActive" @click="emit('deprecate', item.actorId)">
                                        放弃
                                    </button>
                                </div>
                            </div>

                            <div v-if="item.searchWord || item.override?.manualUrl || item.override?.selectedMinnanoId"
                                class="ap-pending-meta">
                                <span v-if="item.searchWord">搜索词「{{ item.searchWord }}」</span>
                                <span v-if="item.override?.selectedMinnanoId">已选 #{{ item.override.selectedMinnanoId }}</span>
                                <span v-if="item.override?.manualUrl">已填 {{ item.override.manualUrl }}</span>
                            </div>

                            <div v-if="item.candidates.length" class="ap-cand-list">
                                <div v-for="c in item.candidates" :key="c.id" class="ap-cand-row">
                                    <div class="ap-cand-info">
                                        <a class="ap-cand-link" :href="c.url" target="_blank" rel="noreferrer">
                                            <span>{{ c.name }}</span>
                                            <n-icon :component="OpenOutline" :size="11" />
                                        </a>
                                        <span v-if="c.kana || c.romaji || c.note" class="ap-cand-reading">
                                            {{ [c.kana, c.romaji, c.note].filter(Boolean).join(' · ') }}
                                        </span>
                                    </div>
                                    <button type="button" class="ffw-btn ffw-btn--primary ap-compact-btn" :disabled="isActive"
                                        @click="emit('pick-candidate', { actorId: item.actorId, minnanoId: c.id })">
                                        就是他
                                    </button>
                                </div>
                            </div>

                            <!-- 合并单行工具：按链接 / 换词重搜切换共用输入框 -->
                            <div class="ap-triage-bar">
                                <div class="ap-mode-seg" role="group" aria-label="人工补全方式">
                                    <button type="button" class="ap-mode-seg__btn"
                                        :class="{ 'is-on': getFixMode(item.actorId) === 'word' }"
                                        :aria-pressed="getFixMode(item.actorId) === 'word'"
                                        @click="fixModes[item.actorId] = 'word'">
                                        换词
                                    </button>
                                    <button type="button" class="ap-mode-seg__btn"
                                        :class="{ 'is-on': getFixMode(item.actorId) === 'url' }"
                                        :aria-pressed="getFixMode(item.actorId) === 'url'"
                                        @click="fixModes[item.actorId] = 'url'">
                                        链接
                                    </button>
                                </div>
                                <input v-if="getFixMode(item.actorId) === 'url'"
                                    v-model="urlDrafts[item.actorId]" type="text" class="ffw-field ap-fix-input"
                                    placeholder="粘贴 minnano actress123.html"
                                    aria-label="粘贴 minnano 演员链接"
                                    @keydown.enter="onSaveUrl(item.actorId)" />
                                <input v-else
                                    v-model="wordDrafts[item.actorId]" type="text" class="ffw-field ap-fix-input"
                                    :placeholder="`输入新关键词（原：${item.canonicalName}）`"
                                    :aria-label="`输入新关键词（原：${item.canonicalName}）`"
                                    @keydown.enter="onResearchWord(item.actorId)" />
                                <button v-if="getFixMode(item.actorId) === 'url'" type="button"
                                    class="ffw-btn ap-compact-btn"
                                    :disabled="isActive || !urlDrafts[item.actorId]?.trim()"
                                    @click="onSaveUrl(item.actorId)">
                                    抓取
                                </button>
                                <button v-else type="button"
                                    class="ffw-btn ap-compact-btn"
                                    :disabled="isActive || !wordDrafts[item.actorId]?.trim()"
                                    @click="onResearchWord(item.actorId)">
                                    重搜
                                </button>
                            </div>
                        </div>
                    </div>
                </section>
            </div>
        </n-drawer-content>
    </n-drawer>
</template>

<script setup lang="ts">
import { computed, onUnmounted, reactive, ref, watch } from 'vue';
import { NCheckbox, NDrawer, NDrawerContent, NIcon, NInputNumber } from 'naive-ui';
import { OpenOutline, RefreshOutline, WarningOutline } from '@vicons/ionicons5';
import type { JobSnapshot } from '@/hooks/jobTypes';
import {
    blockedKindLabel,
    classifyItemFilter,
    formatCountdown,
    type ScrapeRowFilter,
} from '@/views/Library/scrape/scrapeModel';
import '@/views/FileFinder/assistant/workspace.css';
import type {
    ActorProfileOptions,
    ActorProfilePendingItem,
    ActorProfileRow,
    ActorProfileScanResponse,
    ScrapeJobRecord,
} from '../../../shared/contracts';

const props = defineProps<{
    show: boolean;
    job: JobSnapshot<ActorProfileRow> | null;
    scan: ActorProfileScanResponse | null;
    pendingItems: ActorProfilePendingItem[];
    interruptedJob: ScrapeJobRecord<ActorProfileOptions> | null;
    loading?: boolean;
    acting?: '' | 'pause' | 'resume' | 'stop';
}>();

const emit = defineEmits<{
    'update:show': [boolean];
    start: [ActorProfileOptions];
    'resume-interrupted': [string];
    'delete-interrupted': [string];
    control: ['pause' | 'resume' | 'cancel'];
    'pick-candidate': [{ actorId: string; minnanoId: string }];
    'save-manual-url': [{ actorId: string; manualUrl: string }];
    'research-word': [{ actorId: string; searchWord: string }];
    deprecate: [string];
    'open-actor': [string];
    'refresh-scan': [];
}>();

const limitDraft = ref<number | null>(30);
const refreshMode = ref(false);
const rowFilter = ref<ScrapeRowFilter>('all');
const urlDrafts = reactive<Record<string, string>>({});
const wordDrafts = reactive<Record<string, string>>({});
const fixModes = reactive<Record<string, 'word' | 'url'>>({});

const safeLimit = computed(() => {
    const n = Number(limitDraft.value);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 30;
});

const isActive = computed(() => props.job?.status === 'running' || props.job?.status === 'paused');

const percent = computed(() => {
    const t = props.job?.progress.total ?? 0;
    const p = props.job?.progress.processed ?? 0;
    return t > 0 ? Math.min(100, Math.round((p / t) * 100)) : 0;
});

const statusLabel = computed(() => {
    const s = props.job?.status;
    if (s === 'running') return '正在补全演员资料';
    if (s === 'paused') return '已暂停';
    if (s === 'done') return '已完成';
    if (s === 'cancelled') return '已终止';
    return '异常结束';
});

const notFoundCount = computed(() => props.pendingItems.filter((i) => i.reason === 'not_found').length);
const ambiguousCount = computed(() => props.pendingItems.filter((i) => i.reason === 'ambiguous').length);

function getFixMode(actorId: string): 'word' | 'url' {
    return fixModes[actorId] ?? 'word';
}

// 250ms 倒计时时钟
const nowMs = ref(Date.now());
let clockTimer: ReturnType<typeof setInterval> | null = null;
watch(
    () => Boolean(isActive.value && (props.job?.cooldownUntil || props.job?.nextPaceAt)),
    (active) => {
        if (clockTimer) {
            clearInterval(clockTimer);
            clockTimer = null;
        }
        if (active) {
            nowMs.value = Date.now();
            clockTimer = setInterval(() => {
                nowMs.value = Date.now();
            }, 250);
        }
    },
    { immediate: true },
);
onUnmounted(() => {
    if (clockTimer) clearInterval(clockTimer);
});

const countdownText = computed(() => {
    if (!props.job || props.job.status !== 'running') return '';
    const cd = props.job.cooldownUntil ?? 0;
    const pace = props.job.nextPaceAt ?? 0;
    if (cd > nowMs.value) {
        return `429 冷却等待 · ${formatCountdown(cd - nowMs.value)}`;
    }
    if (pace > nowMs.value) {
        return `节拍停顿 · ${formatCountdown(pace - nowMs.value)}`;
    }
    return '';
});

const filterTabs = computed(() => {
    const rows = props.job?.rows ?? [];
    const counts: Record<ScrapeRowFilter, number> = { all: rows.length, ok: 0, 'no-match': 0, blocked: 0, error: 0 };
    for (const r of rows) {
        const k = classifyItemFilter(r.status);
        if (k) counts[k] += 1;
    }
    return [
        { key: 'all' as const, label: '全部', count: counts.all },
        { key: 'ok' as const, label: '命中', count: counts.ok },
        { key: 'no-match' as const, label: '未匹配', count: counts['no-match'] },
        { key: 'blocked' as const, label: '被拦', count: counts.blocked },
        { key: 'error' as const, label: '异常', count: counts.error },
    ];
});

const filteredRows = computed(() => {
    const rows = props.job?.rows ?? [];
    if (rowFilter.value === 'all') return rows;
    return rows.filter((r) => classifyItemFilter(r.status) === rowFilter.value);
});

function matchLabel(by: NonNullable<ActorProfileRow['matchedBy']>): string {
    if (by === 'equal') return '精确';
    if (by === 'contains') return '包含';
    if (by === 'override_id') return '人工ID';
    return '刷新';
}

function rowStatusLabel(r: ActorProfileRow): string {
    if (r.status === 'ok') return '命中';
    if (r.status === 'no-match') return r.reason === 'ambiguous' ? '歧义' : '未找到';
    if (r.status === 'blocked') return blockedKindLabel(r.blockedKind) || '被拦';
    return r.reason || '异常';
}

function pendingReasonLabel(item: ActorProfilePendingItem): string {
    if (item.reason === 'ref_conflict') return 'ID 冲突';
    if (item.reason === 'ambiguous') {
        if (item.subtype === 'multiple_equal') return '同名歧义';
        if (item.subtype === 'truncated') return '分页截断';
        if (item.subtype === 'short_query') return '短名待核';
        return '候选待选';
    }
    if (item.reason === 'override') return '线索待跑';
    return '未找到';
}

function onStartBatch() {
    emit('start', {
        limit: safeLimit.value,
        ...(refreshMode.value ? { refresh: true } : {}),
    });
}

function onSaveUrl(actorId: string) {
    const manualUrl = (urlDrafts[actorId] || '').trim();
    if (!manualUrl) return;
    emit('save-manual-url', { actorId, manualUrl });
    urlDrafts[actorId] = '';
}

function onResearchWord(actorId: string) {
    const searchWord = (wordDrafts[actorId] || '').trim();
    if (!searchWord) return;
    emit('research-word', { actorId, searchWord });
    wordDrafts[actorId] = '';
}
</script>

<style lang="less" scoped>
.ap-panel {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-3);
}

.summary-card {
    padding: var(--ff-sp-3);
    border-radius: var(--ff-r-card);
    background: var(--ff-glass-bg);
    box-shadow: var(--ff-glass-shadow);
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-2);
}

.summary-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--ff-sp-2);
}

.ap-section-title {
    font-size: var(--ff-fs-body);
    font-weight: 500;
    color: var(--ff-text-1);
}

.ap-sub-lbl {
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
}

.count-text {
    font-size: var(--ff-fs-body);
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    color: var(--ff-text-2);
}

.ap-kpi-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: var(--ff-sp-2);
}

.ap-kpi {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    padding: 6px 4px;
    border-radius: var(--ff-r-ctl);
    background: var(--ff-panel);
}

.ap-kpi__val {
    font-size: var(--ff-fs-title);
    font-weight: 500;
    line-height: 1.25;
    font-variant-numeric: tabular-nums;
    color: var(--ff-text-1);

    &.is-ok { color: var(--ff-status-ok); }
    &.is-warn { color: var(--ff-status-warn); }
}

.ap-kpi__lbl {
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
}

/* 与全站告警同语言：语义弱水洗底 + 发丝环 + 图形级状态图标 + 正文色 */
.ap-alert-line {
    display: flex;
    align-items: flex-start;
    gap: 6px;
    padding: 7px 9px;
    border-radius: var(--ff-r-ctl);
    background: var(--ff-warn-weak);
    box-shadow: inset 0 0 0 1px var(--ff-warn-line);
    font-size: var(--ff-fs-meta);
    line-height: 1.5;
    color: var(--ff-text-1);

    b { font-weight: 500; }
}

.ap-alert-ico {
    flex: 0 0 auto;
    margin-top: 2px;
    color: var(--ff-status-warn);
}

.ap-batch-bar,
.ap-retry-group {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--ff-sp-2);
}

.ap-inline-lbl {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.ap-num-box {
    width: 100px;

    :deep(.n-input) {
        background-color: var(--ff-seg-track-bg);
        box-shadow: var(--ff-seg-track-inset);
        text-align: center;
        font-variant-numeric: tabular-nums;
    }

    :deep(.n-input .n-input__border) {
        border: 1px solid var(--ff-line-strong);
    }

    :deep(.n-input:not(.n-input--focus):hover) {
        background-color: var(--ff-field);
    }

    :deep(.n-input.n-input--focus) {
        background-color: var(--ff-field);
        box-shadow: none;
    }
}

.ap-spacer {
    flex: 1;
}

.ap-compact-btn {
    height: 24px;
    padding: 0 9px;
}

.ap-interrupt-card {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--ff-sp-2);
    padding: var(--ff-sp-2) var(--ff-sp-3);
    border-radius: var(--ff-r-card);
    background: var(--ff-highlight-weak);
}

.ap-interrupt-info {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
}

.ap-interrupt-acts {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 6px;
}

.bar-track {
    height: 6px;
    border-radius: 999px;
    background: var(--ff-panel);
    overflow: hidden;
}

.bar-fill {
    width: 100%;
    height: 100%;
    border-radius: 999px;
    background: var(--ff-highlight);
    transform-origin: left center;
    transition: transform var(--ff-dur-move) linear;
}

.stats-row {
    display: flex;
    gap: var(--ff-sp-3);
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);

    b { color: var(--ff-text-1); font-weight: 500; font-variant-numeric: tabular-nums; }
}

.current-line,
.ap-countdown {
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.ap-countdown {
    color: var(--ff-status-warn);
    font-variant-numeric: tabular-nums;
}

.ap-job-msg {
    padding: 6px 10px;
    border-radius: var(--ff-r-ctl);
    background: var(--ff-panel);
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-1);
    word-break: break-word;
}

.ctrl-acts {
    display: flex;
    gap: var(--ff-sp-2);
    margin-top: 2px;
}

.ap-filter-wrap {
    margin-bottom: 2px;
}

.ap-scroll-rows,
.ap-pending-list {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-2);
    max-height: 360px;
    overflow-y: auto;
    scrollbar-gutter: stable;
}

.ap-task-item {
    padding: var(--ff-sp-2);
    border-radius: var(--ff-r-ctl);
    background: var(--ff-panel);
}

.at-row {
    display: flex;
    align-items: center;
    gap: var(--ff-sp-2);
    width: 100%;
    min-width: 0;
}

.at-row__main {
    flex: 1 1 auto;
    min-width: 0;
    cursor: pointer;

    &:hover .at-row__name {
        color: var(--ff-highlight);
    }
}

.at-row__name {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 5px;
    font-size: var(--ff-fs-body);
    font-weight: 500;
    color: var(--ff-text-1);
}

.at-row__msg {
    margin-top: 2px;
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
    word-break: break-word;
}

.ap-id-tag {
    font-size: var(--ff-fs-eyebrow);
    font-weight: 400;
    font-variant-numeric: tabular-nums;
    color: var(--ff-text-2);
}

.ap-mini-tag {
    padding: 0 6px;
    height: 18px;
    line-height: 18px;
    border-radius: 999px;
    background: var(--ff-tag-bg);
    color: var(--ff-tag-text);
    font-size: var(--ff-fs-eyebrow);
    font-weight: 400;
}

.ap-warn-txt {
    color: var(--ff-status-warn);
}

.at-badge {
    flex: none;
    height: 20px;
    padding: 0 8px;
    border-radius: 999px;
    font-size: var(--ff-fs-eyebrow);
    font-weight: 500;
    display: inline-flex;
    align-items: center;
    background: var(--ff-panel);
    color: var(--ff-text-2);
    box-shadow: inset 0 0 0 1px var(--ff-line);

    &.is-ok {
        background: var(--ff-highlight-weak);
        color: var(--ff-text-1);
        box-shadow: none;
    }

    &.is-no-match,
    &.is-blocked {
        color: var(--ff-status-warn);
    }

    &.is-error {
        color: var(--ff-status-err);
    }
}

.ap-empty {
    padding: var(--ff-sp-4) 0;
    text-align: center;
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.ap-pending-item {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: var(--ff-sp-2) var(--ff-sp-3);
    border-radius: var(--ff-r-ctl);
    background: var(--ff-panel);
}

.ap-pending-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--ff-sp-2);
}

.ap-pending-head__acts {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex: none;
}

.ap-link-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--ff-text-1);
    font-size: var(--ff-fs-body);
    font-weight: 500;
    cursor: pointer;
    text-align: left;
    transition: color var(--ff-dur-hover) ease;

    &:hover {
        color: var(--ff-highlight);
    }
}

.ap-drop-btn {
    color: var(--ff-text-2);

    &:hover:not(:disabled) {
        color: var(--ff-danger);
        background: var(--ff-danger-weak);
    }
}

.ap-pending-meta {
    display: flex;
    flex-wrap: wrap;
    gap: var(--ff-sp-2);
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
    overflow-wrap: anywhere;
}

.ap-cand-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 6px 8px;
    border-radius: var(--ff-r-ctl);
    background: var(--ff-raised);
}

.ap-cand-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--ff-sp-2);
}

.ap-cand-info {
    display: flex;
    flex-direction: column;
    min-width: 0;
}

.ap-cand-link {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-width: 100%;
    min-width: 0;
    font-size: var(--ff-fs-meta);
    font-weight: 500;
    color: var(--ff-text-1);
    text-decoration: none;

    span {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    :deep(svg) {
        flex: 0 0 auto;
    }

    &:hover {
        color: var(--ff-highlight);
    }
}

.ap-cand-reading {
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.ap-triage-bar {
    display: flex;
    align-items: center;
    gap: 6px;
}

.ap-mode-seg {
    flex: none;
    display: inline-flex;
    padding: 2px;
    border-radius: var(--ff-r-pill);
    background: var(--ff-raised);
    gap: 2px;
}

.ap-mode-seg__btn {
    height: 20px;
    padding: 0 7px;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--ff-text-2);
    font-size: var(--ff-fs-eyebrow);
    font-weight: 500;
    cursor: pointer;

    &.is-on {
        background: var(--ff-ctl-on);
        color: var(--ff-text-1);
    }
}

.ap-fix-input {
    flex: 1;
    min-width: 0;
    height: 24px;
    box-sizing: border-box;
}
</style>
