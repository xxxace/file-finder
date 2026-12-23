<template>
    <div class="scrape-pick-wrap">
        <!-- 崩溃中断恢复提示条 -->
        <Banner v-if="interruptedJobs.length" type="warning" :icon="AlertCircleOutline" class="scrape-alert-bar">
            检测到上次未完成的抓取任务（已完成
            <b class="tabular">{{ interruptedJobs[0]!.processed }}/{{ interruptedJobs[0]!.total }}</b>
            · {{ resolveScopeLabel(interruptedJobs[0]!.serial, interruptedJobs[0]!.scope, disks) }}）
            <template #actions>
                <button
                    type="button"
                    class="scrape-btn scrape-btn--ghost"
                    @click="emit('inspect-job', interruptedJobs[0]!.jobId)"
                >
                    查看明细
                </button>
                <button
                    type="button"
                    class="scrape-btn scrape-btn--primary"
                    :disabled="acting || isBusy"
                    @click="emit('resume-interrupted', interruptedJobs[0]!.jobId)"
                >
                    断点继续
                </button>
                <button
                    type="button"
                    class="scrape-btn scrape-btn--ghost"
                    @click="emit('ignore-interrupted', interruptedJobs[0]!.jobId)"
                >
                    忽略标记
                </button>
            </template>
        </Banner>

        <!-- 选材与策略控制卡片 -->
        <section class="scrape-card scrape-pick-controls" aria-label="选材范围与抓取策略">
            <div class="scrape-pick-row">
                <FfSegment v-model="sourceModel" :options="sourceOptions" aria-label="选材来源" />

                <template v-if="pickSource === 'cache'">
                    <n-select
                        v-model:value="serialModel"
                        class="scrape-disk-select"
                        size="small"
                        :options="diskSelectOptions"
                        :input-props="{ 'aria-label': '选择磁盘范围' }"
                        :loading="disksLoading"
                        placeholder="选择磁盘范围"
                    />
                    <input
                        v-model="scopeModel"
                        type="text"
                        class="scrape-scope-input"
                        placeholder="子目录过滤（留空扫全盘）"
                        aria-label="子目录过滤"
                        @keydown.enter="emit('scan')"
                    />
                </template>

                <span v-else-if="pickSource === 'not-in-library'" class="scrape-source-hint">
                    聚合全部缓存盘中已识别番号但尚未入库的作品（含无封面裸视频）
                </span>

                <span class="scrape-provider-tag">数据源: JavDB</span>
            </div>

            <Transition name="scrape-reveal">
                <div v-if="pickSource === 'manual'" class="scrape-manual-box">
                    <textarea
                        v-model="manualModel"
                        class="scrape-manual-input"
                        rows="3"
                        aria-label="输入或粘贴番号 / 文件名"
                        placeholder="输入或粘贴番号 / 文件名（支持换行、逗号、空格分隔），例如：SSIS-001, ABP-420&#10;H:/片库/MIDV-102.mp4"
                    />
                </div>
            </Transition>

            <div class="scrape-pick-row scrape-pick-row--policy">
                <div class="scrape-policy-checks">
                    <label class="scrape-check-label">
                        <input v-model="skipTombstonesModel" type="checkbox" />
                        <span>跳过已确认无结果(墓碑)</span>
                    </label>
                    <label class="scrape-check-label">
                        <input v-model="forceRescrapeModel" type="checkbox" />
                        <span>强制重抓（含已入库并绕过缓存）</span>
                    </label>
                    <label
                        v-if="pickSource === 'cache'"
                        class="scrape-check-label"
                        v-tip="'检查片名、发行日、时长、片商、标签、演员 6 项核心字段（不含常缺的导演/系列；资料不全项固定排在列表末尾）'"
                    >
                        <input v-model="includePartialModel" type="checkbox" />
                        <span>含资料不全作品</span>
                    </label>
                </div>

                <div class="scrape-pick-cta">
                    <span class="scrape-summary-line tabular">
                        待抓 <b>{{ stats.total }}</b> 部
                        <template v-if="stats.total > 0">
                            （未入库 {{ stats.notInLib }}<template v-if="stats.noMeta > 0"> · 未抓资料 {{ stats.noMeta }}</template> · 资料不全 {{ stats.partial }} · 跳过墓碑 {{ stats.tombstoneSkipped }}）
                        </template>
                    </span>
                    <button
                        type="button"
                        class="scrape-btn scrape-btn--ghost"
                        :disabled="scanning"
                        @click="emit('scan')"
                    >
                        <n-icon :component="RefreshOutline" :size="14" />
                        <span>{{ scanning ? '扫描中…' : '重新扫描' }}</span>
                    </button>
                    <button
                        type="button"
                        class="scrape-btn scrape-btn--primary"
                        :disabled="acting || isBusy || stats.selected === 0"
                        v-tip="isBusy ? '已有抓取任务进行中，请先暂停或终止' : ''"
                        @click="emit('start')"
                    >
                        <n-icon :component="PlayOutline" :size="14" />
                        <span>开始抓取 {{ stats.selected }} 部</span>
                    </button>
                </div>
            </div>
        </section>

        <!-- 候选明细清单（无工具条，表头直贴卡片四边 ⇒ 单独留 1px 描边槽，见 scrape.less） -->
        <section class="scrape-card scrape-table-card scrape-table-card--no-toolbar">
            <div v-if="scanError" class="scrape-empty-box">
                <EmptyState title="扫描未能完成" :desc="scanError">
                    <template #icon><n-icon :component="AlertCircleOutline" :size="24" /></template>
                    <template #actions>
                        <button type="button" class="scrape-btn scrape-btn--outline" @click="emit('scan')">重试扫描</button>
                    </template>
                </EmptyState>
            </div>

            <div v-else-if="scanning && !candidates.length" class="scrape-empty-box">
                <div class="scrape-loading-text">正在扫描缓存与片库状态…</div>
            </div>

            <div v-else-if="pickSource === 'cache' && !disks.length && !disksLoading" class="scrape-empty-box">
                <EmptyState
                    title="还没有扫描过硬盘缓存"
                    desc="在「文件」页扫描硬盘后，片库会自动识别可抓取的番号清单；也可以直接切到「手动番号」粘贴清单。"
                >
                    <template #icon><n-icon :component="DiscOutline" :size="24" /></template>
                    <template #actions>
                        <button type="button" class="scrape-btn scrape-btn--outline" @click="emit('go-files')">
                            前往文件页扫描
                        </button>
                        <button type="button" class="scrape-btn scrape-btn--primary" @click="sourceModel = 'manual'">
                            切换手动输入番号
                        </button>
                    </template>
                </EmptyState>
            </div>

            <div v-else-if="!candidates.length" class="scrape-empty-box">
                <EmptyState
                    :title="emptyTitle"
                    :desc="emptyDesc"
                >
                    <template #icon><n-icon :component="CheckmarkCircleOutline" :size="24" /></template>
                    <template #actions>
                        <button
                            v-if="pickSource === 'cache' && !includePartial"
                            type="button"
                            class="scrape-btn scrape-btn--outline"
                            @click="includePartialModel = true"
                        >
                            包含资料不全作品
                        </button>
                        <button
                            v-if="pickSource !== 'manual'"
                            type="button"
                            class="scrape-btn scrape-btn--ghost"
                            @click="emit('scan')"
                        >
                            重新扫描
                        </button>
                    </template>
                </EmptyState>
            </div>

            <template v-else>
                <div class="scrape-table-scroll">
                    <table class="scrape-table">
                        <thead>
                            <tr>
                                <th class="col-check">
                                    <input
                                        type="checkbox"
                                        :checked="allChecked"
                                        :indeterminate="someChecked"
                                        aria-label="全选"
                                        @change="emit('select-all', !allChecked)"
                                    />
                                </th>
                                <th class="col-code">番号</th>
                                <th class="col-state">当前库状态</th>
                                <th class="col-loc">位置 / 备注</th>
                                <th class="col-act">预检动作</th>
                            </tr>
                        </thead>
                        <tbody>
                            <tr
                                v-for="item in candidates"
                                :key="scanTargetKey(item)"
                                class="scrape-row"
                                :class="{ 'is-muted': item.isTombstone && !selectedKeys.has(scanTargetKey(item)) }"
                            >
                                <td class="col-check">
                                    <input
                                        type="checkbox"
                                        :checked="selectedKeys.has(scanTargetKey(item))"
                                        :aria-label="`选择 ${item.query || item.name}`"
                                        @change="emit('toggle', scanTargetKey(item))"
                                    />
                                </td>
                                <td class="col-code">
                                    <span class="mono code-text">{{ item.query || item.name }}</span>
                                    <span v-if="item.kind === 'file'" class="micro-tag">裸片</span>
                                </td>
                                <td class="col-state">
                                    <span v-if="item.isTombstone" class="state-pill is-tomb">墓碑 · 曾确认无结果</span>
                                    <span v-else-if="!item.inLibrary" class="state-pill is-missing">未入库</span>
                                    <span v-else-if="!item.hasMetadata" class="state-pill is-partial">未抓资料</span>
                                    <span
                                        v-else-if="item.isPartial"
                                        class="state-pill is-partial"
                                        :title="item.missingFields?.length ? `缺失：${formatMissingFieldsText(item.missingFields)}` : ''"
                                    >
                                        资料不全 {{ 6 - (item.missingFieldCount ?? 0) }}/6
                                        <template v-if="item.missingFields?.length">
                                            (缺{{ formatMissingFieldsText(item.missingFields) }})
                                        </template>
                                    </span>
                                    <span v-else class="state-pill is-ok">资料齐全</span>
                                </td>
                                <td class="col-loc">
                                    <span class="loc-text" :title="locationTitle(item)">
                                        {{ formatLocation(item) }}
                                    </span>
                                </td>
                                <td class="col-act">
                                    <button
                                        v-if="item.inLibrary"
                                        type="button"
                                        class="row-link-btn"
                                        @click="emit('open-work', item.query || item.name)"
                                    >
                                        看详情
                                    </button>
                                    <button
                                        v-else-if="item.isTombstone && !selectedKeys.has(scanTargetKey(item))"
                                        type="button"
                                        class="row-link-btn is-warn"
                                        @click="emit('force-tombstone', scanTargetKey(item))"
                                    >
                                        强制加入
                                    </button>
                                    <span v-else class="muted-dash">—</span>
                                </td>
                            </tr>
                        </tbody>
                    </table>
                </div>
            </template>
        </section>
    </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { NIcon, NSelect, type SelectOption } from 'naive-ui';
import {
    AlertCircleOutline,
    CheckmarkCircleOutline,
    DiscOutline,
    PlayOutline,
    RefreshOutline,
} from '@vicons/ionicons5';
import Banner from '@/components/Overlay/Banner.vue';
import EmptyState from '@/components/EmptyState.vue';
import FfSegment, { type FfSegmentOption } from '@/components/FfSegment/index.vue';
import type { DiskRow, MetadataScanTarget, ScrapeJobRecord } from '../../../../shared/contracts';
import type { ScrapePickSource } from './useScrapeWorkbench';
import { formatDiskDisplay } from '@/utils';
import { formatMissingFieldsText, resolveScopeLabel, scanTargetKey } from './scrapeModel';

const props = defineProps<{
    pickSource: ScrapePickSource;
    selectedSerial: string;
    scopeFilter: string;
    includePartial: boolean;
    skipTombstones: boolean;
    forceRescrape: boolean;
    manualText: string;
    disks: DiskRow[];
    disksLoading: boolean;
    candidates: MetadataScanTarget[];
    selectedKeys: Set<string>;
    scanning: boolean;
    scanError: string;
    acting: boolean;
    isBusy: boolean;
    interruptedJobs: ScrapeJobRecord[];
    stats: {
        total: number;
        selected: number;
        notInLib: number;
        noMeta: number;
        partial: number;
        tombstoneSkipped: number;
    };
}>();

const emit = defineEmits<{
    'update:pickSource': [ScrapePickSource];
    'update:selectedSerial': [string];
    'update:scopeFilter': [string];
    'update:includePartial': [boolean];
    'update:skipTombstones': [boolean];
    'update:forceRescrape': [boolean];
    'update:manualText': [string];
    scan: [];
    start: [];
    toggle: [key: string];
    'select-all': [on: boolean];
    'force-tombstone': [key: string];
    'open-work': [workKey: string];
    'resume-interrupted': [jobId: string];
    'ignore-interrupted': [jobId: string];
    'inspect-job': [jobId: string];
    'go-files': [];
}>();

const sourceModel = computed<string>({
    get: () => props.pickSource,
    set: (v) => emit('update:pickSource', v as ScrapePickSource),
});
const serialModel = computed<string>({
    get: () => props.selectedSerial,
    set: (v) => emit('update:selectedSerial', v),
});
const scopeModel = computed<string>({
    get: () => props.scopeFilter,
    set: (v) => emit('update:scopeFilter', v),
});
const includePartialModel = computed<boolean>({
    get: () => props.includePartial,
    set: (v) => emit('update:includePartial', v),
});
const skipTombstonesModel = computed<boolean>({
    get: () => props.skipTombstones,
    set: (v) => emit('update:skipTombstones', v),
});
const forceRescrapeModel = computed<boolean>({
    get: () => props.forceRescrape,
    set: (v) => emit('update:forceRescrape', v),
});
const manualModel = computed<string>({
    get: () => props.manualText,
    set: (v) => emit('update:manualText', v),
});

const sourceOptions: FfSegmentOption[] = [
    { label: '磁盘缓存', value: 'cache' },
    { label: '未入库', value: 'not-in-library' },
    { label: '手动番号', value: 'manual' },
];

const diskSelectOptions = computed<SelectOption[]>(() => [
    { label: '全部磁盘（含离线盘）', value: '__all__' },
    ...props.disks.map((d) => ({
        label: `${formatDiskDisplay({ serial: d.serial, drive: d.drive, label: d.label, online: d.online })}${d.online ? '' : '（离线）'}`,
        value: d.serial,
    })),
]);

const selectableCount = computed(() =>
    props.candidates.filter((c) => !(c.isTombstone && props.skipTombstones && !props.selectedKeys.has(scanTargetKey(c)))).length,
);

const allChecked = computed(
    () => selectableCount.value > 0 && props.candidates.every((c) => {
        const k = scanTargetKey(c);
        if (c.isTombstone && props.skipTombstones && !props.selectedKeys.has(k)) return true;
        return props.selectedKeys.has(k);
    }),
);

const someChecked = computed(() => props.selectedKeys.size > 0 && !allChecked.value);

const emptyTitle = computed(() => {
    if (props.pickSource === 'manual') return '粘贴番号或文件名开始预检';
    if (props.pickSource === 'not-in-library') return '所有可识别作品均已入库';
    return '当前范围内没有需要抓取的作品';
});

const emptyDesc = computed(() => {
    if (props.pickSource === 'manual') return '支持一次粘贴多行番号（自动提取并比对库内缺失字段与墓碑状态）。';
    if (props.pickSource === 'not-in-library') return '缓存中已识别出番号的作品均已有库内记录。';
    return props.includePartial
        ? '所选范围内作品资料均已齐全，或该盘尚未建立缓存索引。'
        : '所选范围内均已建档；若需补齐缺演员或残缺核心字段，可开启「含资料不全作品」。';
});

function formatLocation(t: MetadataScanTarget): string {
    if (t.serial === 'manual') return '手动清单';
    const d = props.disks.find((x) => x.serial === t.serial);
    const prefix = d
        ? formatDiskDisplay({ serial: d.serial, drive: d.drive, label: d.label, online: d.online })
        : t.serial || '';
    const path = t.workRel || t.dir || t.name;
    return prefix ? `#${prefix}/${path}` : path;
}

function locationTitle(t: MetadataScanTarget): string {
    return `${formatLocation(t)} (${t.writeRel})`;
}
</script>

<style lang="less" scoped src="./scrape.less"></style>
