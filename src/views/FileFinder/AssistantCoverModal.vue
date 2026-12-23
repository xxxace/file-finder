<template>
    <n-modal
        :show="visible"
        preset="card"
        :closable="false"
        :close-on-esc="!previewItem"
        style="width: 100vw; height: 100vh"
        content-style="padding: 0; height: 100%"
        @update:show="onModalShowChange"
    >
        <AssistantShell :title="faceMode ? '换封面' : '补封面'" @close="setShowModal(false)">
            <template #meta>
                <template v-if="faceMode">
                    待换 <b>{{ items.length }}</b> 部
                    <template v-if="counts.written">
                        <i />
                        已写入 <b>{{ counts.written }}</b>
                    </template>
                </template>
                <template v-else>
                    <!-- 范围是「条件」，不是「统计」：用项目里**可点选胶囊**的规格
                         （`Cache/index.vue` 的 `.disk-chip` —— 26 高 / 12px / 全圆 / 1px 描边）。 -->
                    <button
                        type="button"
                        class="ffw-scope"
                        :disabled="!canToggleScope"
                        v-tip="scopeTip"
                        @click="toggleScope"
                    >
                        <span class="ffw-scope__t">{{ scopeText }}</span>
                        <span v-if="openScope" class="ffw-scope__x" aria-hidden="true">
                            <n-icon :component="RepeatOutline" :size="13" />
                        </span>
                    </button>
                    待补 <b>{{ items.length }}</b>
                    <template v-if="scan?.unmatched.length">
                        <i />
                        <button type="button" class="ffw-meta-link" @click="jumpToUnmatched">
                            认不出番号 {{ scan.unmatched.length }}
                        </button>
                    </template>
                    <template v-if="scan?.skippedCategory">
                        <i />
                        分类目录跳过 {{ scan.skippedCategory }}
                    </template>
                    <!-- 系统盘上没人引用的抽帧帧：只给一条去设置清理的入口，不在工作流里插动作 -->
                    <template v-if="orphanCount">
                        <i />
                        <button type="button" class="ffw-meta-link" v-tip="`抽帧缓存里有 ${orphanCount} 张已无引用（${mb(orphanBytes)}），在设置里处理`" @click="goFrameCache">
                            旧帧 {{ orphanCount }}
                        </button>
                    </template>
                </template>
            </template>

            <template #tools>
                <n-select
                    v-if="siteOptions.length"
                    class="ffw-select"
                    :value="selectedSiteId || null"
                    :options="siteOptions"
                    :theme-overrides="TOOLBAR_SELECT"
                    :menu-props="TOOLBAR_SELECT_MENU"
                    :input-props="{ 'aria-label': '抓取站点' }"
                    size="small"
                    :disabled="busy"
                    style="width: 132px"
                    @update:value="onSiteChange"
                />
                <n-select
                    v-if="diskSelectOptions.length && !faceMode"
                    class="ffw-select"
                    :value="selectedSerial"
                    :options="diskSelectOptions"
                    :theme-overrides="TOOLBAR_SELECT"
                    :menu-props="TOOLBAR_SELECT_MENU"
                    :input-props="{ 'aria-label': '目标磁盘' }"
                    size="small"
                    :disabled="busy"
                    style="width: 216px"
                    @update:value="onDiskChange"
                />
                <button type="button" class="ffw-btn ffw-btn--ghost" :disabled="busy || !selectedSerial" @click="runScan()">
                    <n-icon :component="RefreshOutline" :size="13" />
                    {{ faceMode ? '刷新' : '扫描' }}
                </button>
                <button v-if="!faceMode" type="button" class="ffw-btn ffw-btn--ghost" :disabled="busy || !selectedSerial" @click="confirmDeepRescan">
                    深度重扫
                </button>
            </template>

            <template v-if="!scanLoading && items.length" #subbar>
                <!-- 第二排合体磨砂筛选与搜索条：紧贴顶栏共享同一块 .ffw-top 玻璃，不留缝漏卡片 -->
                <div class="ffc-toolbar">
                    <div class="ffc-pills" role="group" aria-label="状态筛选">
                        <button
                            type="button"
                            class="ffc-pill"
                            :class="{ 'is-on': filterMode === 'all' }"
                            :aria-pressed="filterMode === 'all'"
                            @click="filterMode = 'all'"
                        >
                            <span>全部</span>
                            <span class="ffc-pill__num">{{ items.length }}</span>
                        </button>
                        <button
                            v-if="filterCounts.pending > 0 && filterCounts.pending < items.length"
                            type="button"
                            class="ffc-pill"
                            :class="{ 'is-on': filterMode === 'pending' }"
                            :aria-pressed="filterMode === 'pending'"
                            @click="filterMode = 'pending'"
                        >
                            <span>待处理</span>
                            <span class="ffc-pill__num">{{ filterCounts.pending }}</span>
                        </button>
                        <button
                            v-if="filterCounts.ready > 0"
                            type="button"
                            class="ffc-pill"
                            :class="{ 'is-on': filterMode === 'ready' }"
                            :aria-pressed="filterMode === 'ready'"
                            @click="filterMode = 'ready'"
                        >
                            <span>待写入</span>
                            <span class="ffc-pill__num">{{ filterCounts.ready }}</span>
                        </button>
                        <button
                            v-if="filterCounts.blocked > 0"
                            type="button"
                            class="ffc-pill"
                            :class="{ 'is-on': filterMode === 'blocked' }"
                            :aria-pressed="filterMode === 'blocked'"
                            @click="filterMode = 'blocked'"
                        >
                            <i class="ffc-pill__dot is-warn" aria-hidden="true" />
                            <span>被拦</span>
                            <span class="ffc-pill__num">{{ filterCounts.blocked }}</span>
                        </button>
                        <button
                            v-if="filterCounts.fail > 0"
                            type="button"
                            class="ffc-pill"
                            :class="{ 'is-on': filterMode === 'fail' }"
                            :aria-pressed="filterMode === 'fail'"
                            @click="filterMode = 'fail'"
                        >
                            <i class="ffc-pill__dot is-err" aria-hidden="true" />
                            <span>失败/未找到</span>
                            <span class="ffc-pill__num">{{ filterCounts.fail }}</span>
                        </button>
                        <button
                            v-if="filterCounts.written > 0"
                            type="button"
                            class="ffc-pill"
                            :class="{ 'is-on': filterMode === 'written' }"
                            :aria-pressed="filterMode === 'written'"
                            @click="filterMode = 'written'"
                        >
                            <i class="ffc-pill__dot is-ok" aria-hidden="true" />
                            <span>已写入</span>
                            <span class="ffc-pill__num">{{ filterCounts.written }}</span>
                        </button>
                    </div>

                    <div class="ffc-toolbar__right">
                        <button
                            v-if="blockedSites.length && !busy"
                            type="button"
                            class="ffw-btn ffc-verify-btn"
                            :disabled="challengeRunning"
                            v-tip="'打开站点完成人机/登录验证后自动重抓被拦项'"
                            @click="passChallenge"
                        >
                            <n-icon :component="ShieldCheckmarkOutline" :size="13" />
                            <span>{{ challengeRunning ? '验证中…' : '去过验证' }}</span>
                        </button>
                        <div class="ffc-search-wrap">
                            <n-icon :component="SearchOutline" :size="13" class="ffc-search-ico" />
                            <input
                                v-model="filterQuery"
                                type="text"
                                class="ffw-field ffc-search"
                                placeholder="过滤番号 / 标题 / 路径…"
                                aria-label="过滤封面清单"
                            />
                            <button
                                v-if="filterQuery"
                                type="button"
                                class="ffc-search-clear"
                                aria-label="清空搜索"
                                @click="filterQuery = ''"
                            >
                                <n-icon :component="CloseCircleOutline" :size="13" />
                            </button>
                        </div>
                    </div>
                </div>
            </template>

            <Banner v-if="selectedSerial && !canOperate" type="warning" :icon="CloudOfflineOutline"
                style="margin-bottom: var(--ff-sp-4)">
                磁盘当前离线，只能查看缓存；插上移动硬盘后才可抓取、抽帧或写入
            </Banner>

            <SkeletonList v-if="scanLoading" variant="card" :count="8" />

            <div v-else-if="!items.length" class="ffw-empty">
                <div>
                    <b>{{ emptyTitle }}</b>
                    <template v-if="emptyHint">{{ emptyHint }}</template>
                    <!-- 范围收窄最危险的后果：**空 ≠ 齐了**。给一条出口，别让人对着一张空屏猜 -->
                    <button
                        v-if="canWidenScope"
                        type="button"
                        class="ffw-btn ffw-btn--ghost ffw-empty__act"
                        @click="widenScope"
                    >
                        扫描整个盘
                    </button>
                </div>
            </div>

            <template v-else>
                <div v-if="!visibleItems.length" class="ffc-filter-empty">
                    <span>没有符合当前筛选条件的作品</span>
                    <button type="button" class="ffw-btn ffw-btn--ghost" @click="clearFilters">清空筛选</button>
                </div>

                <div v-else class="ffw-grid">
                    <CoverCard
                        v-for="(item, i) in visibleItems"
                        :key="item.key"
                        :item="item"
                        :index="i"
                        :selected="isSelected(item)"
                        :locked="selLocked"
                        :action="actionOf(item, frameBusy)"
                        :action-disabled="busy || (!!item.frame && item.frame.pct >= FRAME_STOP_PCT)"
                        :extracting="frameBusy.has(item.writeRels[0])"
                        :can-grab="!busy"
                        :cover-src="srcOf(item)"
                        :old-thumb-src="oldThumbSrcOf(item)"
                        @toggle="toggleCard(item)"
                        @frame="startFrame(targetsOf(item))"
                        @grab="startGrab(targetsOf(item), grabJob && !isLiveJob(grabJob) ? grabJob.id : undefined)"
                        @preview="openPreview(item)"
                        @broken="onCoverBroken(item.key)"
                    />
                </div>

                <details v-if="unmatched.length" ref="unmatchedRef" class="ffw-details">
                    <summary>认不出番号 {{ unmatched.length }} 条（已跳过，不会去搜，也不会写任何东西）</summary>
                    <div v-for="u in unmatched" :key="u.dir + '/' + u.name" class="ffw-details__row">
                        {{ u.dir ? u.dir + ' / ' : '' }}{{ u.name }}
                    </div>
                </details>
            </template>

            <template #dock>
                <TaskDock
                    :phase="task.phase"
                    :ratio="task.ratio"
                    :status="task.status"
                    :detail="task.detail"
                    :celebrate="celebrate"
                >
                    <!-- 总控勾选：一个盒子管全部 —— 勾上 = 全选、取消 = 全不选、半选 = 只选了一部分。
                         不另设「反选」按钮：checkbox group 里没有这个动作，它只是"先清空再挑几个"的捷径 -->
                    <template #lead>
                        <button
                            v-if="items.length && !selLocked"
                            type="button"
                            class="ffw-check"
                            :class="{ 'is-on': counts.selected > 0 }"
                            :aria-label="allSelected ? '取消全选' : '全选'"
                            :aria-pressed="allSelected ? true : (counts.selected ? 'mixed' : false)"
                            v-tip="allSelected ? '取消全选' : '全选'"
                            @click="toggleAll"
                        >
                            <n-icon v-if="allSelected" :component="CheckmarkOutline" :size="12" />
                            <span v-else-if="counts.selected" class="ffw-check__dash" />
                        </button>
                    </template>
                    <template #actions>
                        <!-- 批量抽帧：放在模式分支**之外** —— 有失败卡的那些时刻（grab-done / frame-done）
                             正是需要它的时候，塞进 idle 分支等于永远不出现 -->
                        <button
                            v-if="needFrameCount && !isLiveJob(frameJob) && !isLiveJob(applyJob) && !isLiveJob(grabJob)"
                            type="button"
                            class="ffw-btn ffw-btn--ghost"
                            :disabled="!canOperate"
                            v-tip="canOperate ? '把没有封面的用视频关键帧补上' : '这块盘现在不在线，插上盘再操作'"
                            @click="startFrame()"
                        >
                            没封面的 {{ needFrameCount }} 部抽帧
                        </button>

                        <template v-if="task.mode === 'idle'">
                            <button
                                type="button"
                                class="ffw-btn ffw-btn--primary"
                                :disabled="!counts.selected || scanLoading || !canOperate"
                                v-tip="canOperate ? '' : '这块盘现在不在线，插上盘再操作'"
                                @click="startGrab()"
                            >
                                开始抓取 {{ counts.selected }} 部
                                <n-icon :component="ArrowForwardOutline" :size="13" />
                            </button>
                            <!-- 只有回填帧、没有任何 job 时（关面板重开）也得能写 -->
                            <button
                                v-if="counts.ready"
                                type="button"
                                class="ffw-btn"
                                :disabled="!canOperate"
                                v-tip="canOperate ? '' : '这块盘现在不在线，插上盘再操作'"
                                @click="startApply"
                            >
                                确认写入 {{ counts.ready }} 部
                            </button>
                        </template>

                        <template v-else-if="task.mode === 'frame'">
                            <button type="button" class="ffw-btn" :disabled="!!frameActing" @click="pauseFrame">
                                <n-icon :component="PauseOutline" :size="13" />
                                {{ frameActing === 'pause' ? '暂停中…' : '暂停' }}
                            </button>
                            <button type="button" class="ffw-btn ffw-btn--danger" :disabled="!!frameActing" @click="stopFrame">
                                <n-icon :component="StopOutline" :size="13" />
                                {{ frameActing === 'stop' ? '终止中…' : '终止' }}
                            </button>
                        </template>

                        <template v-else-if="task.mode === 'frame-pause'">
                            <button
                                v-if="counts.ready"
                                type="button"
                                class="ffw-btn"
                                :disabled="!!frameActing || !!applyActing || !canOperate"
                                @click="startApply"
                            >
                                写入已抽到的 {{ counts.ready }} 部
                            </button>
                            <button type="button" class="ffw-btn ffw-btn--primary" :disabled="!!frameActing" @click="resumeFrame">
                                <n-icon :component="PlayOutline" :size="13" />
                                {{ frameActing === 'resume' ? '继续中…' : '继续' }}
                            </button>
                            <button type="button" class="ffw-btn ffw-btn--danger" :disabled="!!frameActing" @click="stopFrame">
                                <n-icon :component="StopOutline" :size="13" />
                                {{ frameActing === 'stop' ? '终止中…' : '终止' }}
                            </button>
                        </template>

                        <template v-else-if="task.mode === 'frame-done'">
                            <button type="button" class="ffw-btn ffw-btn--ghost" @click="runScan()">重扫</button>
                            <button
                                type="button"
                                class="ffw-btn ffw-btn--primary"
                                :disabled="!counts.ready || !canOperate"
                                v-tip="canOperate ? '' : '这块盘现在不在线，插上盘再操作'"
                                @click="startApply"
                            >
                                确认写入 {{ counts.ready }} 部
                                <n-icon :component="ArrowForwardOutline" :size="13" />
                            </button>
                        </template>

                        <template v-else-if="task.mode === 'grab'">
                            <button type="button" class="ffw-btn" :disabled="!!grabActing" @click="pauseGrab">
                                <n-icon :component="PauseOutline" :size="13" />
                                {{ grabActing === 'pause' ? '暂停中…' : '暂停' }}
                            </button>
                            <button type="button" class="ffw-btn ffw-btn--danger" :disabled="!!grabActing" @click="stopGrab">
                                <n-icon :component="StopOutline" :size="13" />
                                {{ grabActing === 'stop' ? '终止中…' : '终止' }}
                            </button>
                        </template>

                        <template v-else-if="task.mode === 'grab-pause'">
                            <button
                                v-if="counts.ready"
                                type="button"
                                class="ffw-btn"
                                :disabled="!!grabActing || !!applyActing || !canOperate"
                                v-tip="canOperate ? '' : '这块盘现在不在线，插上盘再操作'"
                                @click="startApply"
                            >
                                写入已抓到的 {{ counts.ready }} 部
                            </button>
                            <button type="button" class="ffw-btn ffw-btn--primary" :disabled="!!grabActing" @click="resumeGrab">
                                <n-icon :component="PlayOutline" :size="13" />
                                {{ grabActing === 'resume' ? '继续中…' : '继续' }}
                            </button>
                            <button type="button" class="ffw-btn ffw-btn--danger" :disabled="!!grabActing" @click="stopGrab">
                                <n-icon :component="StopOutline" :size="13" />
                                {{ grabActing === 'stop' ? '终止中…' : '终止' }}
                            </button>
                        </template>

                        <template v-else-if="task.mode === 'apply'">
                            <button type="button" class="ffw-btn ffw-btn--danger" :disabled="!!applyActing" @click="stopApply">
                                <n-icon :component="StopOutline" :size="13" />
                                {{ applyActing === 'stop' ? '终止中…' : '终止' }}
                            </button>
                        </template>

                        <template v-else-if="task.mode === 'grab-done'">
                            <button
                                v-if="blockedSites.length"
                                type="button"
                                class="ffw-btn"
                                :class="{ 'ffw-btn--primary': !counts.ready }"
                                :disabled="challengeRunning"
                                @click="passChallenge"
                            >
                                <n-icon :component="ShieldCheckmarkOutline" :size="13" />
                                {{ challengeRunning ? '等待人工过验证…' : '过验证重抓' }}
                            </button>
                            <button
                                v-if="retryTargets.length"
                                type="button"
                                class="ffw-btn"
                                :class="{ 'ffw-btn--primary': !counts.ready && !blockedSites.length }"
                                :disabled="!canOperate"
                                v-tip="canOperate ? '' : '这块盘现在不在线，插上盘再操作'"
                                @click="startGrab(retryTargets, grabJob?.id)"
                            >
                                补抓 {{ retryTargets.length }} 条
                            </button>
                            <button type="button" class="ffw-btn ffw-btn--ghost" @click="runScan()">{{ faceMode ? '刷新' : '重扫' }}</button>
                            <button
                                v-if="counts.ready"
                                type="button"
                                class="ffw-btn ffw-btn--primary"
                                :disabled="!canOperate"
                                v-tip="canOperate ? '' : '这块盘现在不在线，插上盘再操作'"
                                @click="startApply"
                            >
                                确认写入 {{ counts.ready }} 部
                                <n-icon :component="ArrowForwardOutline" :size="13" />
                            </button>
                            <button
                                v-else-if="!blockedSites.length && !retryTargets.length"
                                type="button"
                                class="ffw-btn ffw-btn--primary"
                                @click="setShowModal(false)"
                            >
                                完成
                            </button>
                        </template>

                        <template v-else>
                            <button
                                v-if="counts.written < items.length"
                                type="button"
                                class="ffw-btn ffw-btn--ghost"
                                @click="runScan()"
                            >
                                {{ faceMode ? '刷新' : '重扫' }}
                            </button>
                            <button type="button" class="ffw-btn ffw-btn--primary" @click="setShowModal(false)">完成</button>
                        </template>
                    </template>
                </TaskDock>
            </template>

            <CoverPreviewModal
                :item="previewItem"
                :new-src="previewItem ? srcOf(previewItem) : ''"
                :old-src="previewItem ? oldPreviewSrcOf(previewItem) : ''"
                :index="previewIdx"
                :total="visibleItems.length"
                :selected="previewItem ? isSelected(previewItem) : false"
                :locked="selLocked"
                :action="previewItem ? actionOf(previewItem, frameBusy) : 'none'"
                :action-disabled="previewItem ? (busy || (!!previewItem.frame && previewItem.frame.pct >= FRAME_STOP_PCT)) : true"
                :can-grab="!busy"
                @close="previewKey = ''"
                @prev="stepPreview(-1)"
                @next="stepPreview(1)"
                @toggle="previewItem && toggleCard(previewItem)"
                @grab="previewItem && startGrab(targetsOf(previewItem), grabJob && !isLiveJob(grabJob) ? grabJob.id : undefined)"
                @frame="previewItem && startFrame(targetsOf(previewItem))"
            />
        </AssistantShell>
    </n-modal>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ipcRenderer } from 'electron';
import { NModal, NSelect, NIcon } from 'naive-ui';
import useConfirm from '@/hooks/useConfirm';
import {
    ArrowForwardOutline,
    CheckmarkOutline,
    CloseCircleOutline,
    CloudOfflineOutline,
    PauseOutline,
    PlayOutline,
    RefreshOutline,
    SearchOutline,
    ShieldCheckmarkOutline,
    StopOutline,
    RepeatOutline,
} from '@vicons/ionicons5';
import { API_BASE, apiUrl } from '@/utils/request';
import { previewUrl, thumbUrl } from '@/utils/thumb';
import {
    applyAssistantTargets,
    fetchAssistantFrameIndex,
    fetchAssistantJobs,
    fetchAssistantRules,
    inventoryAssistantFrames,
    rebuildAssistantScan,
    scanAssistantCovers,
    scanAssistantFaces,
    startAssistantJob,
} from '@/api/assistant';
import useNotify from '@/hooks/useNotify';
import Banner from '@/components/Overlay/Banner.vue';
import AssistantShell from './assistant/AssistantShell.vue';
import TaskDock from './assistant/TaskDock.vue';
import CoverCard from './assistant/CoverCard.vue';
import CoverPreviewModal from './assistant/CoverPreviewModal.vue';
import SkeletonList from './assistant/SkeletonList.vue';
import { buildCoverItems, buildCoverTask, actionOf, summarize, FRAME_STOP_PCT } from './assistant/coverModel';
import type { ApplyRowLike, CoverItem, GrabRowLike, ScanTargetLike } from './assistant/coverModel';
import { resolveDriveContext } from './assistant/driveContext';
import { isLiveJob } from './assistant/jobTypes';
import type { JobSnapshot } from './assistant/jobTypes';
import { useAssistantJob } from './assistant/useAssistantJob';
import { TOOLBAR_SELECT, TOOLBAR_SELECT_MENU } from './assistant/toolbarSelect';
import { fetchDisks, type DiskRow } from '@/api/disks';
import { holdScanBeat } from './assistant/scanBeat';

/** 预览走本地代理：渲染层直接 <img> 外站图会被防盗链拦；代理与写盘同一条下载通道 */
const previewSrc = (url: string) => apiUrl(`${API_BASE}/assistant/preview?url=${encodeURIComponent(url)}`);

/** 主界面「换封面」传进来的一个选中位置（与后端 `FacePick` 同形） */
interface FacePick {
    dir: string;
    name: string;
    ext?: string;
    kind: 'dir' | 'item';
}

interface ScanResult {
    serial: string;
    scope: string;
    targets: ScanTargetLike[];
    unmatched: { dir: string; name: string }[];
    skippedCategory: number;
    scannedDocs: number;
    probed?: number;
    received?: number;
}

const emit = defineEmits<{ refresh: [] }>();
const notify = useNotify();
const dialog = useConfirm();
const router = useRouter();

const visible = ref(false);
const disks = ref<DiskRow[]>([]);
const scanLoading = ref(false);
const challengeRunning = ref(false);
const celebrate = ref(false);
/** 完成光雾那个 680ms 定时器。不清的话：连续两次写入会叠多个，面板关了它还在写 ref */
let celebrateTimer: ReturnType<typeof setTimeout> | undefined;
onBeforeUnmount(() => {
    if (celebrateTimer) clearTimeout(celebrateTimer);
    ipcRenderer.off('ff-disks-changed', onDisksChangedIpc);
});

const selectedSerial = ref<string | null>(null);
/**
 * 扫描范围（盘内相对路径，`''` = 整盘）。**与 `/assistant/scan` 的 `relPath` 同义**。
 *
 * ⚠️ 2026-11-13 之前这里永远是空串 —— 于是"在子目录里点补封面"其实扫的是整个盘，
 * 兄弟目录 TEMP2 的影片一起被列出来（主人报的问题）。路径信息一路都带着
 * （`resolveDriveContext` 早就返回了 `relPath`），只是在打开面板时被丢掉了。
 */
const scope = ref('');

/** 打开面板时站的那一层。范围 chip 靠它在「当前文件夹 ⇄ 整个盘」之间来回切 */
const openScope = ref('');
const scan = ref<ScanResult | null>(null);
/** 勾选集合，键 = writeRel；一张卡可能对应多个 writeRel（分卷） */
const sel = ref(new Set<string>());
/** 本批次已写成功的 writeRel —— 跨多次写入累积，重扫才清 */
const writtenRels = ref(new Set<string>());
/**
 * 预览图在浏览器里**加载失败**的卡（`@error`）。
 *
 * 抓取时服务端已验过一次，但渲染是另一个时刻（网络/CDN 会变）⇒ 浏览器是唯一能
 * 观测"这张图此刻能不能显示"的地方。坏掉的卡不许再显示碎图图标、不许报"已抓到"、
 * 更不许进写入名单（`startApply` 只收 `state==='ok'` 的卡）。
 */
const brokenCovers = ref(new Set<string>());
const onCoverBroken = (key: string) => {
    if (brokenCovers.value.has(key)) return;
    const next = new Set(brokenCovers.value);
    next.add(key);
    brokenCovers.value = next;
};

/**
 * 「换封面」入口带来的选中位置。空 = 走「补封面」（扫描找"没有封面的"）；
 * 非空 = 只处理这些（"有但要换的"）。两者共用这一个面板、这一条链路。
 */
const facePicks = ref<FacePick[]>([]);
const faceMode = computed(() => facePicks.value.length > 0);

const {
    job: grabJob, acting: grabActing, track: trackGrab, trackAndWait: waitJob,
    pause: pauseGrab, resume: resumeGrab, stop: stopGrab, detach: detachGrab,
} = useAssistantJob(undefined, msg => notify('error', '操作没生效', msg));
const {
    job: applyJob, acting: applyActing, track: trackApply,
    stop: stopApply, detach: detachApply,
} = useAssistantJob(onApplySettled, msg => notify('error', '操作没生效', msg));
const {
    job: frameJob, acting: frameActing, track: trackFrame,
    pause: pauseFrame, resume: resumeFrame, stop: stopFrame, detach: detachFrame,
} = useAssistantJob(onFrameSettled, msg => notify('error', '操作没生效', msg));

/** 盘在线才允许动盘（抓取/抽帧/写入）。离线时按钮置灰并说明原因 —— 扫描照旧可用 */
const canOperate = computed(() => {
    if (!selectedSerial.value) return false;
    const d = disks.value.find(x => x.serial === selectedSerial.value);
    return !d || d.online !== false;
});

/** 任何任务在飞都算忙。 */
const busy = computed(() =>
    scanLoading.value || isLiveJob(grabJob.value) || isLiveJob(applyJob.value)
    || isLiveJob(frameJob.value) || challengeRunning.value);

// ── 范围：扫哪儿 ─────────────────────────────────────────────
/** 范围尾名。整盘 → 「整个盘」；否则只显示最后一段（全路径在 title 里） */
const scopeLabel = computed(() => {
    if (!scope.value) return '整个盘';
    const i = scope.value.lastIndexOf('/');
    return i === -1 ? scope.value : scope.value.slice(i + 1);
});

/** 从盘根打开时没有第二态可切；任务在跑时不许切（重扫会把已抓到的结果顶掉） */
const canToggleScope = computed(() => !!openScope.value && !busy.value && !faceMode.value);

/** 当前盘符（不含冒号）。取不到就空串 —— 不猜 */
const diskLetter = computed(() => {
    const d = disks.value.find(x => x.serial === selectedSerial.value);
    return (d?.drive ?? '').replace(/:$/, '');
});

/**
 * 胶囊上的字 = **盘符 + 文件夹**，不写"范围"两个字
 * （2026-11-14 主人：「tooltip 不要冗余提示文案且不要用范围，用盘符 + 文件夹会更好些」）。
 * 整盘时**只留盘符**（`D:`）—— 那时盘符本身就是完整定位，"整个盘"是多余的解释。
 */
const scopeText = computed(() => {
    const letter = diskLetter.value;
    if (!scope.value) return letter ? `${letter}:` : '整个盘';
    const part = scopeLabel.value;
    return letter ? `${letter}: ${part}` : part;
});

/**
 * 悬停只给**完整位置**。
 *
 * 不再写「只补 xxx 及以下 · 点击改为整个盘」那种说明 —— 右边那颗 ⇄ 已经在说"能切换"，
 * 再补一句就是重复。没有可切的状态时（从盘根打开）也就没有第二句可说。
 */
const scopeTip = computed(() => {
    const letter = diskLetter.value;
    if (!scope.value) return letter ? `${letter}:\\` : '';
    return letter ? `${letter}:\\${scope.value.replace(/\//g, '\\')}` : scope.value;
});

/**
 * 范围两态切换。**不做下拉菜单** —— 只有「当前文件夹 / 整个盘」两态，
 * 多一层菜单只是多一次点击、多一个要读的弹层。
 * 范围由 `runScan` 在成功后提交，这里只表达意图。
 */
const toggleScope = () => {
    if (!canToggleScope.value) return;
    void runScan(scope.value ? '' : openScope.value);
};

const widenScope = () => {
    if (!scope.value || busy.value) return;
    void runScan('');
};

function onApplySettled(job: JobSnapshot): void {
    const next = new Set(writtenRels.value);
    for (const r of job.rows as ApplyRowLike[]) if (r.ok) next.add(r.writeRel);
    writtenRels.value = next;

    emit('refresh'); // 写完立即失效了对应目录缓存，主网格刷新就能看到新脸
    if (job.status === 'done') {
        celebrate.value = true;
        if (celebrateTimer) clearTimeout(celebrateTimer);
        celebrateTimer = setTimeout(() => (celebrate.value = false), 680);
    }
    if (job.status === 'error') notify('error', '写入失败', job.message);
    else if (job.status === 'cancelled') notify('info', '写入已终止', job.message);
    else notify('success', '写入完成', job.message);
}

/**
 * 抽帧收尾。**盘上没有任何变化**（帧只落在系统盘缓存），所以不 emit refresh。
 * 在途标记在这里整批清掉：单卡重抽只有一两秒，按 settle 清就够了；
 * 批量时"还没有结果行的卡"由 `state:'pending'` 出自己的点阵。
 */
function onFrameSettled(job: JobSnapshot): void {
    frameBusy.value = new Set();
    if (job.status === 'error') notify('error', '抽帧失败', job.message);
    else if (job.status === 'cancelled') notify('info', '抽帧已终止', job.message);
    else notify('success', '抽帧完成', job.message);
}

// ── 视图模型（判定全在 coverModel，模板只负责画） ─────────────
const targets = computed(() => scan.value?.targets ?? []);
const unmatched = computed(() => scan.value?.unmatched ?? []);
const grabRows = computed<GrabRowLike[]>(() => (grabJob.value?.rows as GrabRowLike[] | undefined) ?? []);

/**
 * 此刻**真正在飞**的 writeRel —— 抓取和抽帧各自报，前端合并，**不推断**。
 *
 * ⚠️ 不要退回"选中且没结果就算在飞"：那会让几十张排队的卡一起转圈，
 * 既看不出在抓谁，又让点阵每帧要重绘几十个场（共享 rAF，但绘制量是 3 个场的十几倍）。
 */
const inflightRels = computed<ReadonlySet<string>>(() => new Set([
    ...(grabJob.value?.inflight ?? []),
    ...(frameJob.value?.inflight ?? []),
]));

/**
 * 抽帧的行 = **回填的**（服务端已存在的帧，关面板重开时恢复）+ **本次 job 的**。
 * job 行排在后面：同一个 writeRel 后者说了算，换一帧才不会被回填的旧帧顶住。
 */
interface FrameEntry { writeRel: string; frameFile: string; pct: number; attempt: number; skipped: number }
const frameIndex = ref<FrameEntry[]>([]);

const frameRows = computed<GrabRowLike[]>(() => {
    const fromIndex: GrabRowLike[] = frameIndex.value.map(f => ({
        writeRel: f.writeRel, status: 'ok' as const, coverUrl: null,
        // 字节来源与后端 `CoverSource` 同一形状（抽帧行没有 URL，只有一个本地帧文件名）
        source: { kind: 'frame', frameFile: f.frameFile },
        pct: f.pct, attempt: f.attempt, skipped: f.skipped,
    }));
    return fromIndex;
});

/** 本次 job 的帧行（与回填分开：回填是**更早**的结果，不该压过之后抓到的封面） */
const jobFrameRows = computed<GrabRowLike[]>(() => (frameJob.value?.rows ?? []) as GrabRowLike[]);

/**
 * 正在抽的卡的 writeRel。`state:'pending'` 只覆盖"这张卡还没有任何结果行"的情形，
 * 而「换一帧」的卡**本来就有行** ⇒ 必须另有一份在途标记，否则点了没有任何反馈。
 */
const frameBusy = ref<Set<string>>(new Set());

/**
 * 打开/重扫后把这批卡已抽过的帧捞回来（服务端 readdir + 算卡键，零读盘）。
 * 失败不打扰用户：回填只是"上次的进度"，没有它也能重新抽。
 */
const loadFrameIndex = async () => {
    if (!selectedSerial.value) return;
    try {
        const res = await fetchAssistantFrameIndex({
            serial: selectedSerial.value, targets: targets.value,
        });
        frameIndex.value = (res.frames ?? []) as FrameEntry[];
    } catch {
        frameIndex.value = [];
    }
};

// ── 抽帧缓存的"没人要了"提醒（只提醒，不在工作流里插动作） ────────────
const orphanCount = ref(0);
const orphanBytes = ref(0);
const mb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/**
 * 后台盘一次"无引用的帧"（零读盘：缓存 + 系统盘 readdir），有就提醒一次。
 * ⚠️ 节流是**全局每天一次**，不按盘 —— 缓存是整机一件事，一块一块提醒很烦。
 * ⚠️ 不阻塞面板打开：它是提醒，不是工作流的一环。
 */
const checkOrphans = async () => {
    try {
        // 只算**当前这块盘**：角标要回答的是"我手上这块有没有垃圾"，不是全机器的账
        const res = await inventoryAssistantFrames('inventory', { serial: selectedSerial.value });
        const list = (res.orphans ?? []) as { bytes: number }[];
        orphanCount.value = list.length;
        orphanBytes.value = list.reduce((n, o) => n + (o.bytes ?? 0), 0);
        if (!orphanCount.value) return;

        const today = new Date().toISOString().slice(0, 10);
        let last = '';
        try { last = localStorage.getItem('ff.frameCleanupNotified') ?? ''; } catch { /* 存不下就每次都提醒（可接受） */ }
        if (last === today) return;
        try { localStorage.setItem('ff.frameCleanupNotified', today); } catch { /* 同上 */ }
        notify('warning', `抽帧缓存有 ${orphanCount.value} 张用不到了`,
            `设置 → 通用 可清理 · ${mb(orphanBytes.value)}`);
    } catch {
        // 统计失败不影响补封面
    }
};

/** 去设置里处理：先关面板（任务在主进程里活着，回来会挂上） */
const goFrameCache = () => {
    void setShowModal(false);
    // 抽帧缓存的清理入口在「通用」面板（FrameCacheBlock），落到具体子路由而不是 `/settings`
    void router.push('/settings/general');
};

/** 写入行 = 累积的「已写入」+ 当前 apply job 的行（后者排在后面，覆盖前者） */
const applyRows = computed<ApplyRowLike[]>(() => {
    const out: ApplyRowLike[] = [...writtenRels.value].map(writeRel => ({ writeRel, ok: true }));
    for (const r of (applyJob.value?.rows as ApplyRowLike[] | undefined) ?? []) out.push(r);
    return out;
});

const items = computed<CoverItem[]>(() => {
    const base = buildCoverItems(
        targets.value,
        // 顺序 = 时间顺序（后者说了算）：回填帧（最早）→ 抓取行 → 本次抽帧行（最晚）。
        // ⚠️ 帧行不能无条件压在抓取行后面：重开面板后抓到的好封面会被上一天的旧帧永久遮蔽。
        [...frameRows.value, ...grabRows.value, ...jobFrameRows.value],
        applyRows.value,
        {
            frameBusy: frameBusy.value,
            inflight: inflightRels.value,
            selected: sel.value,
            /**
             * 「排队」标记只在任务活着时出现。
             * 没跑的时候没有队列，说"排队"是假话 —— 那时空卡就是"没扫到/不处理"。
             */
            live: isLiveJob(grabJob.value) || isLiveJob(frameJob.value),
        },
    );
    if (!brokenCovers.value.size) return base;
    // 只降级"刚抓到"的卡：已写入 / 已失败 / 被拦的卡各有自己的状态，别覆盖
    return base.map(i => brokenCovers.value.has(i.key) && i.state === 'ok'
        ? { ...i, state: 'error' as const, badge: '封面取不到', coverUrl: null }
        : i);
});

const counts = computed(() => summarize(items.value, sel.value));

type FilterMode = 'all' | 'pending' | 'ready' | 'blocked' | 'fail' | 'written';
const filterMode = ref<FilterMode>('all');
const filterQuery = ref('');

const isPendingItem = (i: CoverItem) => i.state === 'idle' || i.state === 'pending';
const isFailItem = (i: CoverItem) =>
    i.state === 'miss' || i.state === 'noid' || i.state === 'error' || i.state === 'writefail';

const filterCounts = computed(() => ({
    pending: items.value.filter(isPendingItem).length,
    ready: items.value.filter(i => i.state === 'ok').length,
    blocked: items.value.filter(i => i.state === 'blocked').length,
    fail: items.value.filter(isFailItem).length,
    written: items.value.filter(i => i.state === 'written').length,
}));

watch([filterCounts, () => items.value.length], ([fc, total]) => {
    if (
        (filterMode.value === 'pending' && (fc.pending === 0 || fc.pending >= total)) ||
        (filterMode.value === 'ready' && fc.ready === 0) ||
        (filterMode.value === 'blocked' && fc.blocked === 0) ||
        (filterMode.value === 'fail' && fc.fail === 0) ||
        (filterMode.value === 'written' && fc.written === 0)
    ) {
        filterMode.value = 'all';
    }
});

const visibleItems = computed(() => {
    let list = items.value;
    if (filterMode.value === 'pending') list = list.filter(isPendingItem);
    else if (filterMode.value === 'ready') list = list.filter(i => i.state === 'ok');
    else if (filterMode.value === 'blocked') list = list.filter(i => i.state === 'blocked');
    else if (filterMode.value === 'fail') list = list.filter(isFailItem);
    else if (filterMode.value === 'written') list = list.filter(i => i.state === 'written');

    const q = filterQuery.value.trim().toLowerCase();
    if (!q) return list;
    return list.filter(i =>
        `${i.title} ${i.path} ${i.site ?? ''}`.toLowerCase().includes(q));
});

const clearFilters = () => {
    filterMode.value = 'all';
    filterQuery.value = '';
};

const unmatchedRef = ref<HTMLDetailsElement | null>(null);
const jumpToUnmatched = () => {
    if (!unmatchedRef.value) return;
    unmatchedRef.value.open = true;
    unmatchedRef.value.scrollIntoView({ behavior: 'smooth', block: 'start' });
};

/**
 * 队列里还有多少没轮到。**前端算，不加后端字段** ——
 * 三个输入都已经在快照里：`total − processed − 在飞 = 排队`。
 * 只在抓取正在跑时才有意义（暂停时停住的那个数仍然是真话，保留）。
 */
const queuedCount = computed(() => {
    const job = grabJob.value;
    const p = job?.progress;
    if (!job || !p || !isLiveJob(job)) return 0;
    return Math.max(0, p.total - p.processed - (job.inflight?.length ?? 0));
});

const task = computed(() => buildCoverTask(
    grabJob.value, frameJob.value, applyJob.value, counts.value, queuedCount.value,
));

/**
 * 空态必须分段，**不能一句「没有缺封面的视频」**。
 * 范围收窄之后，「这个文件夹压根没扫过」和「真的都补齐了」在界面上长得一模一样 ——
 * 那会让人以为已经补完，然后一直缺着（比报错更坏的静默失败）。
 */
const emptyTitle = computed(() => {
    if (faceMode.value) return '缓存里找不到你刚选的那些位置';
    if (!scan.value) return '还没扫描';
    if (scope.value && !scan.value.scannedDocs) return '这个文件夹还没有缓存记录';
    if (scope.value && scan.value.skippedCategory) return '这里只有分类目录';
    return '缓存里没有发现缺封面的视频';
});

const emptyHint = computed(() => {
    if (faceMode.value) {
        return `收到 ${scan.value?.received ?? 0} 个选中位置 · 查了 ${scan.value?.probed ?? 1} 块盘的缓存`;
    }
    if (!scan.value) return '';
    if (scope.value && !scan.value.scannedDocs) {
        return '它从没在「封面」视图下扫过，看不出缺哪张。换成整个盘，或回主界面把它刷新一次';
    }
    if (scope.value && scan.value.skippedCategory) {
        return `${scan.value.skippedCategory} 个文件夹下面还是文件夹，没有影片可补`;
    }
    return '刚在盘上手动删过图的话，点上面的「深度重扫」用实时清单复核';
});

/** 只剩"范围"这一个变量能解释空清单时，才给那条出口 */
const canWidenScope = computed(() => !faceMode.value && !!scope.value && !busy.value);

/** 帧预览走本地代理端点（帧在系统盘，`v` 由文件名里的 nonce 保证每次换帧都变） */
const frameSrc = (file: string) =>
    apiUrl(`${API_BASE}/assistant/frame?serial=${encodeURIComponent(selectedSerial.value ?? '')}&f=${encodeURIComponent(file)}`);

const srcOf = (item: CoverItem) =>
    item.frame ? frameSrc(item.frame.file) : (item.coverUrl ? previewSrc(item.coverUrl) : '');

const oldThumbSrcOf = (item: CoverItem) => (item.oldThumb ? thumbUrl(item.oldThumb) : '');

const oldPreviewSrcOf = (item: CoverItem) =>
    (item.oldPreview ? previewUrl(item.oldPreview) : oldThumbSrcOf(item));

// ── 大图灯箱与新旧对比 ────────────────────────────────────────
const previewKey = ref('');
const previewIdx = computed(() =>
    previewKey.value ? visibleItems.value.findIndex(i => i.key === previewKey.value) : -1);
const previewItem = computed<CoverItem | null>(() => {
    if (!previewKey.value) return null;
    if (previewIdx.value >= 0) return visibleItems.value[previewIdx.value]!;
    return items.value.find(i => i.key === previewKey.value) ?? null;
});

const openPreview = (item: CoverItem) => {
    if (!srcOf(item) && !oldThumbSrcOf(item)) return;
    previewKey.value = item.key;
};

const stepPreview = (delta: number) => {
    const idx = previewIdx.value;
    if (idx < 0) return;
    const next = visibleItems.value[idx + delta];
    if (next) previewKey.value = next.key;
};

/** 这张卡对应的扫描目标（一张卡可能对应多个 writeRel = 分卷） */
const targetsOf = (item: CoverItem) => targets.value.filter(t => item.writeRels.includes(t.writeRel));

/** 还没封面、且抽帧是合理选择的有几张（底栏批量按钮的计数） */
const needFrameCount = computed(() => items.value.filter(i => actionOf(i, frameBusy.value) === 'frame').length);

const markBusy = (rels: string[], on: boolean) => {
    const next = new Set(frameBusy.value);
    for (const r of rels) { if (on) next.add(r); else next.delete(r); }
    frameBusy.value = next;
};

interface RuleOptionRow {
    id: string;
    name?: string;
    enabled: boolean;
    capabilities?: string[];
}
const DEFAULT_COVER_SITE_ID = 'javbus';
const siteOptions = ref<{ label: string; value: string }[]>([]);
const selectedSiteId = ref('');

const onSiteChange = (id: string) => {
    selectedSiteId.value = id;
};

const loadSites = async () => {
    try {
        const res = await fetchAssistantRules();
        // 只收具备 cover 能力的站点规则，避免把 actor-avatar 专属规则（如 javbus-star）混进封面站点清单
        const list = ((res?.rules ?? []) as RuleOptionRow[])
            .filter(r => !r.capabilities?.length || r.capabilities.includes('cover'));
        siteOptions.value = list.map(r => ({
            value: r.id,
            label: r.name || r.id,
        }));
        if (!selectedSiteId.value || !list.some(r => r.id === selectedSiteId.value)) {
            selectedSiteId.value =
                list.find(r => r.id === DEFAULT_COVER_SITE_ID)?.id
                ?? list.find(r => r.enabled)?.id
                ?? list[0]?.id
                ?? '';
        }
    } catch {
        /* 加载失败时后端仍按默认单站规则（javbus 优先）跑 */
    }
};

const diskSelectOptions = computed(() => disks.value.map(d => ({
    value: d.serial,
    label: `${d.label || d.drive || '(离线)'} · ${d.online ? '在线' : '离线'} · ${d.folders} 目录`,
})));

const blockedSites = computed(() => [...new Set(
    grabRows.value.filter(r => r.status === 'blocked' && r.blockedSite).map(r => r.blockedSite!),
)]);

/** 还没拿到封面的目标：试过但失败/被拦的（包括站点失败后退回旧抽帧的卡） */
const retryTargets = computed(() => {
    const rels = new Set(items.value
        .filter(i => i.state === 'blocked' || i.state === 'miss' || i.state === 'error' || i.siteFailed)
        .flatMap(i => i.writeRels));
    return targets.value.filter(t => rels.has(t.writeRel));
});

/** 任务在跑/暂停 ⇒ 锁住勾选（队列已定，这时改选择只是自欺） */
const selLocked = computed(() =>
    isLiveJob(grabJob.value) || isLiveJob(applyJob.value) || isLiveJob(frameJob.value));

const isSelected = (item: CoverItem) => item.writeRels.some(r => sel.value.has(r));

const toggleCard = (item: CoverItem) => {
    if (selLocked.value) return;
    const next = new Set(sel.value);
    if (isSelected(item)) for (const r of item.writeRels) next.delete(r);
    else for (const r of item.writeRels) next.add(r);
    sel.value = next;
};

/**
 * 清单是否已经全选。选择条上那个方块靠它出三态（空 / 半 / 满）。
 * 用 `counts.selected`（按卡算）而不是 `sel.size`（按 writeRel 算）：
 * 一张卡可能压着 8 个分卷，拿 writeRel 比会永远对不上。
 */
const allSelected = computed(() =>
    visibleItems.value.length > 0 && visibleItems.value.every(i => isSelected(i)));

const toggleAll = () => {
    if (selLocked.value) return;
    const next = new Set(sel.value);
    const viewRels = visibleItems.value.flatMap(i => i.writeRels);
    if (allSelected.value) {
        for (const r of viewRels) next.delete(r);
    } else {
        for (const r of viewRels) next.add(r);
    }
    sel.value = next;
};

// ── 扫描 ────────────────────────────────────────────────────
const loadDisks = async () => {
    try {
        const { disks: rows } = await fetchDisks();
        disks.value = rows.filter(d => d.serial);
        // 只有一块盘就自动选上；多盘必须用户自己选，不替他做主
        if (!selectedSerial.value && disks.value.length === 1) selectedSerial.value = disks.value[0].serial;
    } catch (e) {
        notify('error', '取盘列表失败', String(e));
    }
};

/** 面板开着时插拔盘：`canOperate`/离线横幅/盘下拉都读本页自己的 `disks` 快照，必须跟着刷新 */
const onDisksChangedIpc = () => {
    if (visible.value) void loadDisks();
};
onMounted(() => ipcRenderer.on('ff-disks-changed', onDisksChangedIpc));

const applyScanResult = (result: ScanResult) => {
    scan.value = result;
    sel.value = new Set(result.targets.map(t => t.writeRel)); // 默认全选（已锁决策）
    writtenRels.value = new Set();
    brokenCovers.value = new Set(); // 新的一批 = 新的一批链接，旧的失败标记不许带过来
    frameIndex.value = [];          // 先清空：回填是异步的，旧盘的帧绝不能挂在新清单上
    frameBusy.value = new Set();    // 在途标记也是"上一批"的：重扫后不清会永久转圈
    filterMode.value = 'all';
    filterQuery.value = '';
    previewKey.value = '';
    detachGrab();
    detachApply();
    detachFrame();
};

/**
 * 扫描。
 *
 * @param nextScope 这次要扫的范围（盘内相对路径，`''` = 整盘）。不传 = 沿用当前范围。
 *
 * ⚠️ 范围**只在扫描成功之后才提交**：`scope` 与 `scan` 是同一个视图的两个输入，
 *    分两拍写就会出现"标着 TEMP、清单却是整个盘"的错配（与 11-10「换屏过滤失效」
 *    同一个形态）。失败时两者都停在旧值 ⇒ 任何时刻都是自洽的。
 */
const runScan = async (nextScope?: string) => {
    // 任务在跑/暂停时不许重扫：重扫会把已抓到的结果整批顶掉
    if (
        isLiveJob(grabJob.value) ||
        isLiveJob(applyJob.value) ||
        isLiveJob(frameJob.value)
    ) {
        notify('info', '先处理当前任务', '任务还在（暂停中），继续或终止它之后再重扫');
        return;
    }
    if (!faceMode.value && !selectedSerial.value) return;

    const want = nextScope ?? scope.value;
    scanLoading.value = true;
    const startedAt = performance.now();
    try {
        if (faceMode.value) {
            // 把主界面选中的**位置**展开成目标清单（零读盘，只读缓存）；
            // 返回的 targets 与「补封面」同形 ⇒ 下游零改动
            const res = await scanAssistantFaces(facePicks.value);
            if (res.serial) selectedSerial.value = res.serial;
            applyScanResult({
                serial: res.serial ?? '',
                scope: '',
                targets: (res.targets ?? []) as ScanTargetLike[],
                unmatched: [],
                skippedCategory: 0,
                scannedDocs: 0,
                probed: res.probed ?? 1,
                received: res.received ?? facePicks.value.length,
            });
        } else {
            const res = await scanAssistantCovers({ serial: selectedSerial.value || '', relPath: want });
            applyScanResult(res as unknown as ScanResult);
            scope.value = want; // 与上面的清单同一拍落地（见 runScan 的注释）
        }
        // 清单出来之后再把"上次抽过的帧"贴回去（服务端 readdir，零读盘）
        await loadFrameIndex();
    } catch (e) {
        notify('error', faceMode.value ? '展开选中项失败' : '扫描失败', String(e));
    } finally {
        // 与头像面板同一条时间线：骨架留满一拍再换内容（见 assistant/scanBeat.ts）
        await holdScanBeat(startedAt);
        scanLoading.value = false;
        void checkOrphans(); // 提醒类动作，不阻塞面板
    }
};

const onDiskChange = (serial: string) => {
    selectedSerial.value = serial;
    // 范围属于「路径」，路径属于某块盘 —— 换盘后旧范围没有意义：
    // 留着它会让新盘扫出 0 条，看着像"这盘封面都齐了"（静默假象）
    scope.value = '';
    openScope.value = '';
    void runScan();
};

/** 深度重扫：把写入过的目录用实时清单（readdir+stat，不抽帧）复核后重出清单 */
/** 深度重扫前的确认 —— 统一走 Overlay 的 confirm（与头像写入同一份实现） */
const confirmDeepRescan = () => dialog.warning({
    title: '深度重扫',
    // 范围收窄后复核范围也跟着变 —— 不说清楚，用户会以为整盘都复核过了
    content: `把写入过的目录用实时清单复核一遍（只读文件名，不抽帧）。${scope.value ? `这次只复核「${scopeLabel.value}」及以下。` : '这次复核整个盘。'}确定吗？`,
    positiveText: '深度重扫',
    negativeText: '取消',
    onPositiveClick: () => deepRescan(),
});

const deepRescan = async () => {
    if (!selectedSerial.value || busy.value) return;
    try {
        const res = await rebuildAssistantScan({ serial: selectedSerial.value, relPath: scope.value });
        applyScanResult(res as unknown as ScanResult);
        // ⚠️ 必须回填：`applyScanResult` 会把 frameIndex 清空，而只有 runScan 会重新拉。
        //    漏了这一句，深度重扫之后已抽好的帧全从卡上消失、`counts.ready` 归零，
        //    用户会再抽一遍 —— 那是一次次真读移动硬盘。
        await loadFrameIndex();
        if (res.refreshed) notify('success', '深度重扫完成', `实时复核了 ${res.refreshed} 个目录`);
        else if (scan.value?.targets.length) notify('info', '深度重扫完成', '盘不在线或没有写入记录，结果来自缓存');
    } catch (e) {
        notify('error', '深度重扫失败', String(e));
    }
};

// ── 任务 ────────────────────────────────────────────────────
const startGrab = async (list?: ScanTargetLike[], appendTo?: string) => {
    if (isLiveJob(frameJob.value) || isLiveJob(applyJob.value)) {
        notify('info', '任务进行中', '请等待抽帧或写入结束后再开始抓取');
        return;
    }
    const picked = list ?? targets.value.filter(t => sel.value.has(t.writeRel));
    if (!picked.length) return;
    if (siteOptions.value.length && !selectedSiteId.value) {
        notify('warning', '请先选择站点', '请在顶栏选择一个抓取站点');
        return;
    }

    brokenCovers.value = new Set(); // 重抓会拿新链接，旧的"取不到"标记一律作废
    if (!appendTo) {
        detachApply();
        writtenRels.value = new Set();
    }
    try {
        const res = await startAssistantJob({
            kind: 'grab',
            serial: selectedSerial.value,
            targets: picked,
            ...(selectedSiteId.value ? { siteId: selectedSiteId.value } : {}),
            // 「换封面」或单卡显式重抓绕开命中缓存
            ...(faceMode.value || !!list ? { force: true } : {}),
            ...(appendTo ? { jobId: appendTo } : {}),
        });
        if (!res.jobId) {
            notify('info', '没有可抓的目标', res.message || '');
            return;
        }
        if (res.reused) notify('info', '抓取', res.message || '已接上正在跑的那个抓取任务');
        trackGrab(res.jobId);
    } catch (e) {
        notify('error', '抓取启动失败', String(e));
    }
};

/** 被拦 → 人工过验证 → 过完自动补抓被拦的那批（结果并进同一个 job） */
const passChallenge = async () => {
    if (!blockedSites.value.length || challengeRunning.value) return;
    challengeRunning.value = true;
    try {
        for (const siteId of blockedSites.value) {
            const blockedUrl = grabRows.value.find(
                r => r.status === 'blocked' && r.blockedSite === siteId && r.blockedUrl,
            )?.blockedUrl;
            const res = await startAssistantJob({
                kind: 'challenge',
                siteId,
                ...(blockedUrl ? { url: blockedUrl } : {}),
            });
            if (!res.jobId) return;
            const job = await waitJob(res.jobId);
            if (job.status !== 'done') {
                notify('warning', '人工过验证', job.message || '验证没通过，可以再试一次');
                return;
            }
        }
        const rels = new Set(grabRows.value.filter(r => r.status === 'blocked').map(r => r.writeRel));
        const blocked = targets.value.filter(t => rels.has(t.writeRel));
        if (blocked.length && grabJob.value) await startGrab(blocked, grabJob.value.id);
        else await runScan();
    } catch (e) {
        notify('error', '人工过验证失败', String(e));
    } finally {
        challengeRunning.value = false;
    }
};

/**
 * 抽帧的唯一启动口 —— **单卡「换一帧」与底栏批量共用它**（不写第二份）。
 *
 * · 传 `list` = 抽这一张（卡右上角点的）
 * · 不传 = 把所有"还没封面"的卡一次抽完
 * · 有已结束的抽帧任务就 `appendTo` 续进去：起新 job 会让卡上的结果行整批失效
 */
const startFrame = async (list?: ScanTargetLike[]) => {
    if (!selectedSerial.value) return;
    if (!canOperate.value) {
        notify('info', '这块盘现在不在线', '插上盘再抽帧');
        return;
    }
    // 写盘或抓取正在进行：避免争用与读写冲突
    if (isLiveJob(applyJob.value) || isLiveJob(grabJob.value)) {
        notify('info', '任务进行中', '请等待抓取或写入结束后再抽帧');
        return;
    }
    const picked = list ?? targets.value.filter(t =>
        items.value.some(i => actionOf(i, frameBusy.value) === 'frame' && i.writeRels.includes(t.writeRel)));
    if (!picked.length) return;

    // 单卡「换一帧」：立刻点亮（只有一两秒，等 800ms 轮询太久）。
    // 批量抽帧**不**走这条 —— 后端 job.inflight 会报"当前这一张"，否则一按下去几十张卡一起转
    if (list?.length) markBusy(picked.map(t => t.writeRel), true);
    try {
        const res = await startAssistantJob({
            kind: 'frame',
            serial: selectedSerial.value,
            targets: picked,
            // 已有且已结束的抽帧任务 ⇒ 续进去（暂停/运行中的不续，服务端本来也会挡）
            ...(frameJob.value && !isLiveJob(frameJob.value) ? { appendTo: frameJob.value.id } : {}),
        });
        if (!res.jobId) {
            markBusy(picked.map(t => t.writeRel), false);
            notify('info', '没有可抽帧的目标', res.message || '');
            return;
        }
        if (res.reused) {
            // 接上的是**已有的**那个 job —— 这一批目标被服务端丢掉了，别假装它在抽
            markBusy(picked.map(t => t.writeRel), false);
            notify('info', '抽帧', res.message || '已接上正在跑的那个抽帧任务');
            return;
        }
        trackFrame(res.jobId);
    } catch (e) {
        markBusy(picked.map(t => t.writeRel), false);
        notify('error', '抽帧启动失败', String(e));
    }
};

const startApply = async () => {
    if (isLiveJob(applyJob.value)) return;
    if (isLiveJob(grabJob.value) || isLiveJob(frameJob.value)) return;
    const picks = items.value
        .filter(i => i.state === 'ok' && i.writeRels.some(r => sel.value.has(r)))
        .flatMap(i => i.writeRels);
    if (!picks.length) return;
    if (!canOperate.value) {
        notify('info', '这块盘现在不在线', '插上盘再写入');
        return;
    }

    // 抓取与抽帧**各是一个 job**：两个都要交给服务端，否则抽帧的结果永远写不进去。
    // 也可以一个都没有（重开面板后 job 已回收、盘上只剩回填的帧）—— 那种情况靠 targets 兜底。
    const jobIds = [grabJob.value?.id, frameJob.value?.id].filter((x): x is string => !!x);
    if (!jobIds.length && !targets.value.length) return;

    try {
        const res = await applyAssistantTargets({
            serial: selectedSerial.value || '',
            jobIds,
            picks,
            // 回填的帧（job 已回收的那种）服务端要靠 targets 自己捞出来，否则被静默漏掉
            targets: targets.value,
        });
        if (!res.jobId) {
            notify('info', '没有可写入的封面', res.message || '');
            return;
        }
        trackApply(res.jobId);
    } catch (e) {
        notify('error', '写入启动失败', String(e));
    }
};

// ── 开关面板 ────────────────────────────────────────────────
/**
 * ⚠️ 打开永远是**程序主动调的**（带 picks），所以 `@update:show` 只管关闭：
 * 打开时 naive 会把 `visible = true` 回声回来，事件只带一个 boolean ——
 * 若拿它去调 `setShowModal(true)`，第二个参数 `picks` 就是 undefined，
 * 刚设好的「换封面」选择会被当场清空（真机踩过）。
 */
const onModalShowChange = (v: boolean) => {
    if (!v) void setShowModal(false);
};

/**
 * 打开/关闭面板。
 *
 * @param presetPath 主界面的当前路径。给它在多盘机器上少一次手选：
 *   能推出序列号、且那块盘**在线** ⇒ 直接预选并扫它；推不出 / 离线 ⇒ 保持空白
 *   （主人 2026-11-10：「离线盘不带，还是和现在一样空白即可」）。
 */
let openRun = 0;
const setShowModal = async (v: boolean, picks?: FacePick[], presetPath?: string) => {
    // 代次：关面板 / 再次打开都会自增，旧这次的一串 await 续体不得再写状态或起扫描/轮询
    const my = ++openRun;
    visible.value = v;
    if (!v) {
        filterMode.value = 'all';
        filterQuery.value = '';
        previewKey.value = '';
        detachGrab();
        detachApply();
        detachFrame();
        // 关面板时任务可能还在跑（job 在主进程）。在途标记必须一起清：
        // 重开时它已经不是 live job，`onFrameSettled` 再也不会触发 ⇒ 那张卡会永久转圈。
        frameBusy.value = new Set();
        facePicks.value = []; // 关面板就清掉挑选，否则下次从「补封面」进来会沿用
        scope.value = '';     // 范围跟着"从哪打开"走，绝不留上一次的
        openScope.value = '';
        selectedSiteId.value = '';
        return;
    }
    // 只有显式传了才覆盖（防"回声调用"把选择清掉）
    if (picks) facePicks.value = picks;
    // 每次打开都重算范围：漏了这句，第二次从别处进来会沿用上一次的目录
    scope.value = '';
    openScope.value = '';

    filterMode.value = 'all';
    filterQuery.value = '';
    previewKey.value = '';
    await Promise.all([loadDisks(), loadSites()]);
    if (my !== openRun || !visible.value) return;

    // 自动带盘：**只看有没有 presetPath**，与有没有 picks 无关。
    // ⚠️ 旧实现把 `!picks?.length` 也写成条件（当时认为"换封面"不需要预选盘）——
    //    结果从某部作品点「换封面」进来时盘永远是空的，而换封面比补封面**更**需要知道在哪块盘。
    // ⚠️ 不能加 `&& !selectedSerial` —— 那会让它只在本次会话第一次打开时成立，
    //    之后从哪块盘进来都还停在上一次的盘上（对着 E 盘操作、动的却是 D 盘）。
    // ⚠️ **不看 `online`**（2026-11-29 改）：原来"离线盘不预选"，结果移动盘一拔，
    //    从任何入口进来盘都是空的，用户还得自己去下拉里翻出那块盘。
    //    「预选哪块盘」和「允不允许写盘」是两件事 —— 后者由 `canOperate` 在动作按钮上拦。
    if (presetPath) {
        const ctx = await resolveDriveContext({ currentPath: presetPath });
        if (my !== openRun || !visible.value) return;
        if (ctx.serial) {
            selectedSerial.value = ctx.serial;
            /** 范围只在盘在线时跟随：盘离线时保持整盘 */
            if (ctx.online) openScope.value = ctx.relPath;
        }
    }

    // 面板关了任务还在跑（job 活在主进程内存里）：重开时挂回去，
    // 不然用户会以为关闭 = 任务没了。**暂停中的也要挂**。
    let attached = false;
    try {
        const res = await fetchAssistantJobs<JobSnapshot>();
        if (my !== openRun || !visible.value) return;
        const live = (res.jobs ?? []).find(j =>
            (j.kind === 'grab' || j.kind === 'apply' || j.kind === 'frame') &&
            isLiveJob(j));
        if (live) {
            if (live.kind === 'grab') trackGrab(live.id);
            else if (live.kind === 'frame') trackFrame(live.id);
            else trackApply(live.id);
            attached = true;
        }
    } catch {
        // 没有任务 / 服务没起来都无所谓，走正常流程
    }

    // 没有在跑的任务就必须重算清单：否则第二次打开会显示上一次的清单
    //（跨模式、换盘重开都要重算）
    if (my !== openRun || !visible.value) return;
    if (!attached) {
        await runScan(openScope.value);
    }
};

defineExpose({ setShowModal });
</script>

<style lang="less" scoped>
.ffc-toolbar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: var(--ff-sp-2);
}

.ffc-pills {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
}

.ffc-pill {
    height: 26px;
    padding: 0 9px;
    border: 0;
    border-radius: var(--ff-r-pill);
    background: transparent;
    color: var(--ff-text-2);
    font-family: inherit;
    font-size: var(--ff-fs-meta);
    display: inline-flex;
    align-items: center;
    gap: 5px;
    cursor: pointer;
    transition: background-color var(--ff-dur-hover) ease, color var(--ff-dur-hover) ease;

    &:hover {
        background: var(--ff-ctl-hover);
        color: var(--ff-text-1);
    }

    &.is-on {
        background: var(--ff-glass-hi-bg);
        box-shadow: var(--ff-glass-hi-shadow);
        color: var(--ff-text-1);
        font-weight: 500;
        text-decoration: underline;
        text-decoration-thickness: 1.5px;
        text-underline-offset: 3px;
    }
}

.ffc-pill__dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex: none;

    &.is-ok { background: var(--ff-status-ok); }
    &.is-warn { background: var(--ff-status-warn); }
    &.is-err { background: var(--ff-status-err); }
}

.ffc-pill__num {
    font-size: var(--ff-fs-eyebrow);
    font-variant-numeric: tabular-nums;
    opacity: 0.78;
}

.ffc-toolbar__right {
    display: flex;
    align-items: center;
    gap: var(--ff-sp-2);
    margin-left: auto;
}

.ffc-verify-btn {
    height: 26px;
    padding: 0 9px;
    color: var(--ff-status-warn);
}

.ffc-search-wrap {
    position: relative;
    display: flex;
    align-items: center;
}

.ffc-search-ico {
    position: absolute;
    left: 8px;
    color: var(--ff-text-2);
    pointer-events: none;
}

.ffc-search {
    width: 196px;
    height: 26px;
    padding: 0 24px 0 26px;
    font-size: var(--ff-fs-meta);
}

.ffc-search-clear {
    position: absolute;
    right: 4px;
    width: 20px;
    height: 20px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: transparent;
    color: var(--ff-text-2);
    cursor: pointer;

    &:hover {
        color: var(--ff-text-1);
    }
}

.ffc-filter-empty {
    min-height: 220px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--ff-sp-2);
    color: var(--ff-text-2);
    font-size: var(--ff-fs-meta);
}
</style>
