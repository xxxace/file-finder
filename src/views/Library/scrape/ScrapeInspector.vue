<template>
    <aside class="scrape-inspector" :class="{ 'is-open': open }" aria-label="明细检查器">
        <div class="scrape-insp-head">
            <div class="scrape-insp-title">
                <span class="mono insp-key">{{ workKey || '未选择作品' }}</span>
                <CopyButton v-if="workKey" class="insp-copy" :text="copyWorkKey" label="复制番号" />
            </div>
            <div class="scrape-insp-tabs">
                <button
                    type="button"
                    class="insp-tab-btn"
                    :class="{ 'is-on': tab === 'compare' }"
                    :aria-pressed="tab === 'compare'"
                    @click="emit('update:tab', 'compare')"
                >
                    对照
                </button>
                <button
                    type="button"
                    class="insp-tab-btn"
                    :class="{ 'is-on': tab === 'events' }"
                    :aria-pressed="tab === 'events'"
                    @click="emit('update:tab', 'events')"
                >
                    日志
                </button>
                <button
                    type="button"
                    class="insp-close-btn"
                    aria-label="关闭检查器"
                    @click="emit('close')"
                >
                    <n-icon :component="CloseOutline" :size="15" />
                </button>
            </div>
        </div>

        <div class="scrape-insp-body">
            <Transition name="insp-tab" mode="out-in">
            <!-- 档案对照 -->
            <div v-if="tab === 'compare'" key="compare" class="insp-tab-pane">
                <div v-if="!workKey" class="scrape-insp-empty">
                    点击左侧明细任意行，即可查看站点原生归档与库内字段对照。
                </div>

                <template v-else>
                    <div class="insp-actions-bar">
                        <button
                            v-if="libraryDetail"
                            type="button"
                            class="scrape-btn scrape-btn--outline"
                            @click="emit('open-work', workKey)"
                        >
                            打开作品详情
                        </button>
                        <button
                            type="button"
                            class="scrape-btn scrape-btn--ghost"
                            :disabled="isBusy"
                            @click="emit('rescrape')"
                        >
                            单条重抓
                        </button>
                    </div>

                    <!-- 耗时分布 -->
                    <div v-if="durationText" class="insp-meta-strip tabular">
                        <span>{{ durationText }}</span>
                    </div>

                    <div v-if="loading" class="scrape-insp-empty">正在读取归档与片库详情…</div>

                    <template v-else>
                        <div class="insp-compare-list">
                            <div
                                v-for="item in compareFields"
                                :key="item.key"
                                class="insp-field-card"
                            >
                                <div class="insp-field-head">
                                    <span class="insp-field-label">{{ item.label }}</span>
                                    <span v-if="item.locked" class="insp-lock-tag">
                                        <n-icon :component="LockClosedOutline" :size="11" />
                                        <span>手工锁定</span>
                                    </span>
                                </div>
                                <div class="insp-field-vals">
                                    <div class="insp-val-col">
                                        <span class="insp-val-tag">站点归档</span>
                                        <span class="insp-val-text">{{ item.rawVal || '—' }}</span>
                                    </div>
                                    <div class="insp-val-col">
                                        <span class="insp-val-tag">片库现值</span>
                                        <span class="insp-val-text">{{ item.libVal || '—' }}</span>
                                    </div>
                                </div>
                            </div>
                        </div>

                        <!-- 关联演员（可直跳主页） -->
                        <div v-if="libraryDetail?.actors?.length" class="insp-actors-box">
                            <div class="insp-box-label">片库关联演员</div>
                            <div class="insp-actor-chips">
                                <button
                                    v-for="a in libraryDetail.actors"
                                    :key="a.actorId"
                                    type="button"
                                    class="insp-actor-chip"
                                    @click="emit('open-actor', a.actorId)"
                                >
                                    <span>{{ a.canonicalName }}</span>
                                </button>
                            </div>
                        </div>
                    </template>
                </template>
            </div>

            <!-- 结构化日志 -->
            <div v-else key="events" class="insp-tab-pane">
                <div class="insp-log-filters">
                    <div class="insp-filter-group">
                        <button
                            type="button"
                            class="insp-chip"
                            :class="{ 'is-on': eventsScope === 'job' }"
                            :aria-pressed="eventsScope === 'job'"
                            @click="emit('update:eventsScope', 'job')"
                        >
                            全任务流
                        </button>
                        <button
                            type="button"
                            class="insp-chip"
                            :class="{ 'is-on': eventsScope === 'work' }"
                            :aria-pressed="eventsScope === 'work'"
                            :disabled="!workKey"
                            @click="emit('update:eventsScope', 'work')"
                        >
                            仅当前番号
                        </button>
                    </div>
                    <div class="insp-filter-group">
                        <button
                            type="button"
                            class="insp-chip"
                            :class="{ 'is-on': eventsLevel === 'all' }"
                            :aria-pressed="eventsLevel === 'all'"
                            @click="emit('update:eventsLevel', 'all')"
                        >
                            全部
                        </button>
                        <button
                            type="button"
                            class="insp-chip"
                            :class="{ 'is-on': eventsLevel === 'warn_err' }"
                            :aria-pressed="eventsLevel === 'warn_err'"
                            @click="emit('update:eventsLevel', 'warn_err')"
                        >
                            仅警告与错误
                        </button>
                    </div>
                </div>

                <div v-if="eventsLoading && !events.length" class="scrape-insp-empty">正在加载事件流…</div>
                <div v-else-if="!events.length" class="scrape-insp-empty">暂无匹配的事件日志</div>
                <div v-else class="insp-log-list">
                    <div
                        v-for="ev in events"
                        :key="ev.eventId"
                        class="insp-log-row"
                        :class="`is-${ev.level}`"
                    >
                        <div class="insp-log-top">
                            <span class="insp-log-dot" :class="`is-${ev.level}`" aria-hidden="true" />
                            <span class="mono insp-log-time tabular">{{ formatEventTime(ev.ts) }}</span>
                            <span class="insp-log-scope">[{{ ev.scope }}]</span>
                            <span class="insp-log-act">{{ ev.action }}</span>
                            <span v-if="ev.workKey" class="mono insp-log-wk">{{ ev.workKey }}</span>
                        </div>
                        <div v-if="ev.data" class="mono insp-log-data">{{ formatEventData(ev.data) }}</div>
                    </div>
                </div>
            </div>
            </Transition>
        </div>
    </aside>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { NIcon } from 'naive-ui';
import { CloseOutline, LockClosedOutline } from '@vicons/ionicons5';
import CopyButton from '@/components/CopyButton.vue';
import { originalWorkCode } from '@/utils/workCode';
import type {
    ScrapeArchiveRecord,
    ScrapeEventRecord,
    WorkDetailRow,
} from '../../../../shared/contracts';
import type { ScrapeDisplayRow } from './scrapeModel';

const props = defineProps<{
    open: boolean;
    tab: 'compare' | 'events';
    workKey: string;
    selectedRow: ScrapeDisplayRow | null;
    archive: ScrapeArchiveRecord | null;
    libraryDetail: WorkDetailRow | null;
    loading: boolean;
    isBusy: boolean;
    events: ScrapeEventRecord[];
    eventsScope: 'job' | 'work';
    eventsLevel: 'all' | 'warn_err';
    eventsLoading: boolean;
}>();

const emit = defineEmits<{
    close: [];
    'update:tab': ['compare' | 'events'];
    'update:eventsScope': ['job' | 'work'];
    'update:eventsLevel': ['all' | 'warn_err'];
    'open-work': [workKey: string];
    'open-actor': [actorId: string];
    rescrape: [];
}>();

const rawObj = computed<Record<string, unknown>>(() => {
    const r = props.archive?.raw;
    return r && typeof r === 'object' ? (r as Record<string, unknown>) : {};
});

const copyWorkKey = computed(() => originalWorkCode(
    props.workKey,
    props.libraryDetail?.locations,
    [props.selectedRow?.target.name, props.selectedRow?.target.workRel, props.selectedRow?.row?.name],
));

const durationText = computed(() => {
    const d = (props.archive?.durations ?? props.selectedRow?.row?.durations) as
        | { searchMs?: number; detailMs?: number | null; totalMs?: number }
        | undefined;
    if (props.selectedRow?.hitCache) return '来源：本地缓存复用 · 0ms';
    if (!d || typeof d.totalMs !== 'number') return '';
    const parts = [`总耗时 ${d.totalMs}ms`];
    if (typeof d.searchMs === 'number') parts.push(`搜索 ${d.searchMs}ms`);
    if (typeof d.detailMs === 'number') parts.push(`详情 ${d.detailMs}ms`);
    return parts.join(' · ');
});

const compareFields = computed(() => {
    const raw = rawObj.value;
    const meta = props.selectedRow?.metadata;
    const lib = props.libraryDetail;
    const locked = new Set(lib?.manualFields ?? []);

    const str = (v: unknown): string => (typeof v === 'string' ? v : '');
    const arrStr = (v: unknown): string =>
        Array.isArray(v)
            ? v
                  .map((x) => (typeof x === 'string' ? x : typeof x === 'object' && x && 'name' in x ? String((x as { name: unknown }).name) : ''))
                  .filter(Boolean)
                  .join('、')
            : '';

    return [
        {
            key: 'siteCode',
            label: '站点识别码',
            rawVal: str(raw.code) || props.selectedRow?.workKey || '',
            libVal: lib?.workKey ?? '',
            locked: false,
        },
        {
            key: 'title',
            label: '片名',
            rawVal: str(raw.title) || meta?.title || '',
            libVal: lib?.title ?? '',
            locked: locked.has('title'),
        },
        {
            key: 'releaseDate',
            label: '发行日',
            rawVal: str(raw.rawReleaseDate) || meta?.releaseDate || '',
            libVal: lib?.releaseDate ?? '',
            locked: locked.has('releaseDate'),
        },
        {
            key: 'duration',
            label: '时长',
            rawVal: str(raw.rawDuration) || meta?.duration || '',
            libVal: lib?.duration ?? '',
            locked: locked.has('duration'),
        },
        {
            key: 'director',
            label: '导演',
            rawVal: str(raw.director) || meta?.director || '',
            libVal: lib?.director ?? '',
            locked: locked.has('director'),
        },
        {
            key: 'studio',
            label: '片商',
            rawVal: str(raw.studio) || meta?.studio || '',
            libVal: lib?.studio ?? '',
            locked: locked.has('studio'),
        },
        {
            key: 'publisher',
            label: '发行商 (归档独有)',
            rawVal: str(raw.publisher) || props.selectedRow?.row?.publisher || '',
            libVal: '（仅归档留存）',
            locked: false,
        },
        {
            key: 'series',
            label: '系列',
            rawVal: str(raw.series) || meta?.series || '',
            libVal: lib?.series ?? '',
            locked: locked.has('series'),
        },
        {
            key: 'tags',
            label: '标签',
            rawVal: arrStr(raw.tags) || (meta?.tags ?? []).join('、'),
            libVal: (lib?.tags ?? []).join('、'),
            locked: locked.has('tags'),
        },
        {
            key: 'actors',
            label: '演员',
            rawVal: arrStr(raw.actors) || (meta?.actors ?? []).map((a) => a.name).join('、'),
            libVal: (lib?.actors ?? []).map((a) => a.canonicalName).join('、'),
            locked: locked.has('actors'),
        },
    ];
});

function formatEventTime(ts: number): string {
    const d = new Date(ts);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    const ms = String(d.getMilliseconds()).padStart(3, '0');
    return `${hh}:${mm}:${ss}.${ms}`;
}

function formatEventData(data: Record<string, unknown>): string {
    try {
        return JSON.stringify(data);
    } catch {
        return '';
    }
}
</script>

<style lang="less" scoped src="./scrape.less"></style>
