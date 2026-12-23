import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { ipcRenderer } from 'electron';
import type {
    MetadataHttpJobSnapshot,
    MetadataHttpTarget,
    MetadataScanTarget,
    ScrapeArchiveRecord,
    ScrapeEventRecord,
    ScrapeJobItemRow,
    ScrapeJobRecord,
    WorkDetailRow,
} from '../../../../shared/contracts';
import {
    cancelAssistantJob,
    controlAssistantJob,
    deleteScrapeJobs,
    fetchAssistantJob,
    fetchAssistantJobs,
    fetchScrapeArchive,
    fetchScrapeEvents,
    fetchScrapeJobItems,
    fetchScrapeJobs,
    restoreScrapeJobs,
    scanAssistantMetadata,
    startAssistantJob,
} from '@/api/assistant';
import type { ToastAction } from '@/components/Overlay/store';
import { fetchWorkDetail } from '@/api/library';
import { useDisks } from '@/hooks/useDisks';
import { ApiError } from '@/utils/request';
import {
    buildScrapeSummary,
    classifyItemFilter,
    computeCrossTabPill,
    computePaceBanner,
    mergeLiveJobItems,
    parseManualWorkKeys,
    resolveScopeLabel,
    scanTargetKey,
    shortJobId,
    sortPickCandidates,
    type ScrapeDisplayRow,
    type ScrapeRowFilter,
} from './scrapeModel';

export type ScrapePickSource = 'cache' | 'not-in-library' | 'manual';

export interface ScrapeWorkbenchConfirmOptions {
    title: string;
    content: string;
    positiveText?: string;
    negativeText?: string;
    onPositiveClick: () => void | Promise<void>;
}

export function useScrapeWorkbench(options: {
    isTabActive: () => boolean;
    onLibraryMutated: () => void;
    onNotify: (
        type: 'info' | 'success' | 'warning' | 'error',
        title: string,
        message: string,
        opts?: { duration?: number; action?: ToastAction },
    ) => void;
    onConfirm: (opts: ScrapeWorkbenchConfirmOptions) => void;
    onJobSelected?: (jobId: string) => void;
}) {
    const { disks, loading: disksLoading, reload: reloadDisks } = useDisks({ autoLoad: true });

    const railCollapsed = ref(false);
    const activeJobId = ref('');

    // ── 历史任务与在线快照 ──────────────────────────────────────────────
    const historyJobs = ref<ScrapeJobRecord[]>([]);
    const historyLoading = ref(false);
    const dismissedInterruptedIds = ref<Set<string>>(new Set());

    const liveSnap = ref<MetadataHttpJobSnapshot | null>(null);
    const unseenJob = ref<MetadataHttpJobSnapshot | null>(null);
    const acting = ref(false);
    const deletingJobs = ref(false);
    const nowMs = ref(Date.now());

    let pollTimer: number | undefined;
    let clockTimer: number | undefined;
    /** 轮询代次：stopPoll 自增，在飞响应回来发现不是本代就丢弃（不再排下一拍） */
    let pollRun = 0;
    let lastObservedHits = 0;
    let pollFails = 0;
    let lastEventId = 0;

    // ── 选材态（activeJobId === ''） ──────────────────────────────────────
    const pickSource = ref<ScrapePickSource>('cache');
    const selectedSerial = ref('__all__');
    const scopeFilter = ref('');
    const includePartial = ref(false);
    const skipTombstones = ref(true);
    const forceRescrape = ref(false);
    const manualText = ref('');
    const candidates = ref<MetadataScanTarget[]>([]);
    const selectedKeys = ref<Set<string>>(new Set());
    const forcedTombstones = ref<Set<string>>(new Set());
    const scanning = ref(false);
    const scanError = ref('');
    const scannedOnce = ref(false);
    let scanSeq = 0;
    let manualTimer: ReturnType<typeof setTimeout> | null = null;

    // ── 任务明细与右侧检查器（activeJobId !== ''） ────────────────────────
    const jobItems = ref<ScrapeJobItemRow[]>([]);
    const itemsLoading = ref(false);
    const rowFilter = ref<ScrapeRowFilter>('all');
    const rowQuery = ref('');

    const inspectorOpen = ref(false);
    const inspectorTab = ref<'compare' | 'events'>('compare');
    const selectedWorkKey = ref('');
    const selectedRow = ref<ScrapeDisplayRow | null>(null);
    const archiveRecord = ref<ScrapeArchiveRecord | null>(null);
    const libraryDetail = ref<WorkDetailRow | null>(null);
    const compareLoading = ref(false);
    let compareSeq = 0;

    const events = ref<ScrapeEventRecord[]>([]);
    const eventsTotal = ref(0);
    const eventsScope = ref<'job' | 'work'>('job');
    const eventsLevel = ref<'all' | 'warn_err'>('all');
    const eventsLoading = ref(false);

    // ── 派生状态 ──────────────────────────────────────────────────────────
    const isLiveRunningOrPaused = computed(
        () => liveSnap.value?.status === 'running' || liveSnap.value?.status === 'paused',
    );

    const interruptedJobs = computed(() =>
        historyJobs.value.filter(
            (j) =>
                j.status === 'interrupted' &&
                !dismissedInterruptedIds.value.has(j.jobId) &&
                liveSnap.value?.id !== j.jobId,
        ),
    );

    const activeHistoryRecord = computed<ScrapeJobRecord | null>(() => {
        if (!activeJobId.value) return null;
        return historyJobs.value.find((j) => j.jobId === activeJobId.value) ?? null;
    });

    const viewingIsLive = computed(
        () => Boolean(activeJobId.value && liveSnap.value && liveSnap.value.id === activeJobId.value),
    );

    const viewingSnap = computed<MetadataHttpJobSnapshot | null>(() => {
        if (!activeJobId.value) return null;
        if (viewingIsLive.value && liveSnap.value) return liveSnap.value;
        const rec = activeHistoryRecord.value;
        if (!rec) return null;
        return {
            id: rec.jobId,
            kind: rec.kind,
            status: rec.status === 'interrupted' ? 'paused' : rec.status,
            progress: {
                total: rec.total,
                processed: rec.processed,
                hits: rec.hits,
                misses: rec.misses,
                blocked: rec.blocked,
                current: '',
            },
            rows: [],
            inflight: [],
            message: rec.message ?? '',
            startedAt: rec.startedAt,
            endedAt: rec.endedAt,
            cooldownUntil: rec.cooldownUntil,
            nextPaceAt: rec.nextPaceAt,
        };
    });

    const displayRows = computed<ScrapeDisplayRow[]>(() => {
        if (!activeJobId.value) return [];
        const snap = viewingIsLive.value ? liveSnap.value : null;
        return mergeLiveJobItems(jobItems.value, snap);
    });

    const summary = computed(() =>
        buildScrapeSummary(
            displayRows.value,
            viewingSnap.value?.progress.total ?? activeHistoryRecord.value?.total ?? displayRows.value.length,
        ),
    );

    const filteredRows = computed<ScrapeDisplayRow[]>(() => {
        const q = rowQuery.value.trim().toLowerCase();
        return displayRows.value.filter((r) => {
            if (rowFilter.value !== 'all') {
                if (classifyItemFilter(r.status) !== rowFilter.value) return false;
            }
            if (q) {
                const hay = `${r.workKey} ${r.title ?? ''} ${r.target.workRel ?? ''} ${r.writeRel}`.toLowerCase();
                if (!hay.includes(q)) return false;
            }
            return true;
        });
    });

    const paceBanner = computed(() => {
        if (activeHistoryRecord.value?.status === 'interrupted' && !viewingIsLive.value) {
            return {
                kind: 'paused' as const,
                text: `任务因应用退出中断（已完成 ${activeHistoryRecord.value.processed}/${activeHistoryRecord.value.total}）· 点击「断点继续」恢复剩余队列`,
                remainingMs: 0,
                tone: 'warn' as const,
            };
        }
        return computePaceBanner(viewingSnap.value, nowMs.value);
    });

    const crossTabPill = computed(() =>
        computeCrossTabPill({
            liveSnap: liveSnap.value,
            interruptedJobs: interruptedJobs.value,
            unseenJob: unseenJob.value,
            nowMs: nowMs.value,
        }),
    );

    const headerTitle = computed(() => {
        if (!activeJobId.value) return '片库 › 抓取 › 新建批次';
        const rec = activeHistoryRecord.value;
        const snap = viewingSnap.value;
        const scope = resolveScopeLabel(rec?.serial ?? null, rec?.scope ?? null, disks.value);
        if (paceBanner.value && snap?.status === 'running') {
            return `片库 › 抓取 › #${shortJobId(activeJobId.value)} · ${scope} · ${paceBanner.value.text.split(' · ')[0]}`;
        }
        const statusText =
            rec?.status === 'interrupted'
                ? '已中断'
                : snap?.status === 'running'
                  ? `运行中 ${snap.progress.processed}/${snap.progress.total}`
                  : snap?.status === 'paused'
                    ? '已暂停'
                    : snap?.status === 'cancelled'
                      ? '已终止'
                      : snap?.status === 'error'
                        ? '异常结束'
                        : '已完成';
        return `片库 › 抓取 › #${shortJobId(activeJobId.value)} · ${scope} · ${statusText}`;
    });

    const pickStats = computed(() => {
        let notInLib = 0;
        let noMeta = 0;
        let partial = 0;
        let tombstoneSkipped = 0;
        let selected = 0;
        for (const c of candidates.value) {
            const k = scanTargetKey(c);
            const isChecked = selectedKeys.value.has(k);
            if (isChecked) selected += 1;
            if (c.isTombstone && !isChecked) {
                tombstoneSkipped += 1;
            }
            if (!c.inLibrary) notInLib += 1;
            else if (!c.hasMetadata) noMeta += 1;
            else if (c.isPartial) partial += 1;
        }
        return {
            total: candidates.value.length,
            selected,
            notInLib,
            noMeta,
            partial,
            tombstoneSkipped,
        };
    });

    const filteredEvents = computed(() =>
        events.value.filter((ev) => {
            if (eventsScope.value === 'work' && selectedWorkKey.value && ev.workKey !== selectedWorkKey.value) {
                return false;
            }
            if (eventsLevel.value === 'warn_err' && ev.level === 'info') {
                return false;
            }
            return true;
        }),
    );

    // ── 250ms 节拍倒计时器与轮询控制 ─────────────────────────────────────
    function stopClock() {
        if (clockTimer !== undefined) {
            window.clearInterval(clockTimer);
            clockTimer = undefined;
        }
    }

    function syncClock() {
        const running = liveSnap.value?.status === 'running';
        if (running && clockTimer === undefined) {
            nowMs.value = Date.now();
            clockTimer = window.setInterval(() => {
                nowMs.value = Date.now();
            }, 250);
        } else if (!running) {
            stopClock();
        }
    }

    function stopPoll() {
        pollRun += 1;
        if (pollTimer !== undefined) {
            window.clearTimeout(pollTimer);
            pollTimer = undefined;
        }
    }

    async function pollLiveJob(jobId: string) {
        stopPoll();
        const run = pollRun;
        try {
            const res = await fetchAssistantJob<MetadataHttpJobSnapshot>(jobId);
            if (run !== pollRun) return;
            pollFails = 0;
            const snap = res?.job ?? null;
            if (!snap) {
                const wasActive = liveSnap.value?.id === jobId
                    && (liveSnap.value.status === 'running' || liveSnap.value.status === 'paused');
                stopClock();
                if (liveSnap.value?.id === jobId) liveSnap.value = null;
                if (wasActive) {
                    options.onNotify('warning', '抓取任务状态丢失', '服务端未返回该任务记录，已刷新历史列表');
                    await loadHistory();
                }
                return;
            }

            liveSnap.value = snap;
            nowMs.value = Date.now();
            syncClock();

            if (snap.progress.hits > lastObservedHits) {
                lastObservedHits = snap.progress.hits;
                options.onLibraryMutated();
            }

            if (activeJobId.value === jobId && inspectorOpen.value && inspectorTab.value === 'events') {
                void fetchIncrementalEvents(jobId);
            }

            if (snap.status === 'running' || snap.status === 'paused') {
                pollTimer = window.setTimeout(() => {
                    void pollLiveJob(jobId);
                }, 800);
                return;
            }

            // 任务收尾
            stopClock();
            if (!options.isTabActive()) {
                unseenJob.value = snap;
            }
            await loadHistory();
            if (run !== pollRun) return;
            if (activeJobId.value === jobId) {
                await Promise.all([loadJobItems(jobId), fetchIncrementalEvents(jobId)]);
            }
            if (run !== pollRun) return;
            options.onLibraryMutated();
        } catch {
            if (run !== pollRun) return;
            if (pollFails >= 5) {
                stopClock();
                options.onNotify('warning', '抓取进度轮询已断开', '连续多次拉取任务状态失败，请检查服务后刷新任务列表');
                return;
            }
            pollFails += 1;
            pollTimer = window.setTimeout(() => {
                void pollLiveJob(jobId);
            }, 1000);
        }
    }

    function trackLiveJob(jobId: string) {
        pollFails = 0;
        lastObservedHits = liveSnap.value?.id === jobId ? liveSnap.value.progress.hits : 0;
        void pollLiveJob(jobId);
    }

    async function syncLiveJobsFromServer() {
        try {
            const res = await fetchAssistantJobs<MetadataHttpJobSnapshot>();
            const live = (res?.jobs ?? []).find(
                (j) => j.kind === 'metadata-http' && (j.status === 'running' || j.status === 'paused'),
            );
            if (live) {
                liveSnap.value = live;
                lastObservedHits = live.progress.hits;
                syncClock();
                trackLiveJob(live.id);
            }
        } catch {
            // 服务端未就绪时静默
        }
    }

    async function loadHistory() {
        historyLoading.value = true;
        try {
            const res = await fetchScrapeJobs(undefined, 50, 'metadata-http');
            historyJobs.value = res?.jobs ?? [];
        } catch {
            // 保持已有列表
        } finally {
            historyLoading.value = false;
        }
    }

    /** 明细请求代次：连续切换任务时，旧请求的收尾不得清掉新任务的 loading / 明细 */
    let itemsSeq = 0;
    async function loadJobItems(jobId: string) {
        const seq = ++itemsSeq;
        if (!jobId) {
            jobItems.value = [];
            itemsLoading.value = false;
            return;
        }
        itemsLoading.value = true;
        try {
            const res = await fetchScrapeJobItems(jobId);
            if (seq === itemsSeq && activeJobId.value === jobId) {
                jobItems.value = res?.items ?? [];
            }
        } catch (err) {
            if (seq === itemsSeq) {
                jobItems.value = [];
                options.onNotify('error', '读取任务明细失败', String(err));
            }
        } finally {
            if (seq === itemsSeq) itemsLoading.value = false;
        }
    }

    async function fetchIncrementalEvents(jobId: string) {
        if (!jobId) return;
        try {
            const res = await fetchScrapeEvents(jobId, {
                afterEventId: lastEventId,
                limit: 300,
            });
            if (activeJobId.value !== jobId) return;
            const seen = new Set(events.value.map((ev) => ev.eventId));
            const list = (res?.events ?? []).filter((ev) => ev.eventId > lastEventId && !seen.has(ev.eventId));
            if (list.length) {
                events.value = [...events.value, ...list];
                lastEventId = list[list.length - 1]!.eventId;
            }
            eventsTotal.value = res?.total ?? events.value.length;
        } catch {
            // 静默
        }
    }

    async function loadAllEvents(jobId: string) {
        if (!jobId) {
            events.value = [];
            eventsTotal.value = 0;
            lastEventId = 0;
            return;
        }
        eventsLoading.value = true;
        events.value = [];
        lastEventId = 0;
        try {
            await fetchIncrementalEvents(jobId);
        } finally {
            eventsLoading.value = false;
        }
    }

    // ── 选材扫描 ──────────────────────────────────────────────────────────
    function applyDefaultSelection(list: MetadataScanTarget[]) {
        const next = new Set<string>();
        for (const t of list) {
            const k = scanTargetKey(t);
            const complete = Boolean(t.hasMetadata && !t.isPartial);
            if (t.isTombstone) {
                if (!skipTombstones.value || forcedTombstones.value.has(k)) next.add(k);
                continue;
            }
            if (complete && !forceRescrape.value) continue;
            // 资料不全作品固定排尾，默认不勾选（由用户显式勾选或全选）。
            if (t.hasMetadata && t.isPartial) continue;
            next.add(k);
        }
        selectedKeys.value = next;
    }

    async function scanCandidates() {
        const mySeq = ++scanSeq;
        scanning.value = true;
        scanError.value = '';
        try {
            if (pickSource.value === 'manual') {
                const queries = parseManualWorkKeys(manualText.value);
                if (!queries.length) {
                    if (mySeq !== scanSeq) return;
                    candidates.value = [];
                    selectedKeys.value = new Set();
                    scannedOnce.value = true;
                    return;
                }
                const res = await scanAssistantMetadata({
                    serial: 'manual',
                    relPath: '',
                    queries,
                });
                if (mySeq !== scanSeq) return;
                const list = sortPickCandidates(res?.targets ?? []);
                candidates.value = list;
                applyDefaultSelection(list);
                scannedOnce.value = true;
                return;
            }

            const isNotInLib = pickSource.value === 'not-in-library';
            const serial = isNotInLib ? '__all__' : selectedSerial.value || '__all__';
            const res = await scanAssistantMetadata({
                serial,
                relPath: isNotInLib ? '' : scopeFilter.value.trim(),
                includePartial: isNotInLib ? false : includePartial.value,
                includeFull: !isNotInLib && forceRescrape.value,
                includeBareVideo: true,
            });
            if (mySeq !== scanSeq) return;
            let list = res?.targets ?? [];
            if (isNotInLib) {
                list = list.filter((t) => !t.inLibrary);
            }
            list = sortPickCandidates(list);
            candidates.value = list;
            applyDefaultSelection(list);
            scannedOnce.value = true;
        } catch (err) {
            if (mySeq === scanSeq) {
                scanError.value = err instanceof Error ? err.message : String(err);
            }
        } finally {
            if (mySeq === scanSeq) scanning.value = false;
        }
    }

    function toggleCandidate(key: string) {
        const next = new Set(selectedKeys.value);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        selectedKeys.value = next;
    }

    function selectAllCandidates(on: boolean) {
        if (!on) {
            selectedKeys.value = new Set();
            return;
        }
        const next = new Set<string>();
        for (const t of candidates.value) {
            const k = scanTargetKey(t);
            if (t.isTombstone && skipTombstones.value && !forcedTombstones.value.has(k)) continue;
            next.add(k);
        }
        selectedKeys.value = next;
    }

    function forceIncludeTombstone(key: string) {
        const ft = new Set(forcedTombstones.value);
        ft.add(key);
        forcedTombstones.value = ft;
        const next = new Set(selectedKeys.value);
        next.add(key);
        selectedKeys.value = next;
    }

    // ── 任务起停与导航 ────────────────────────────────────────────────────
    async function selectJob(jobId: string, opts?: { notifyHistory?: boolean }) {
        const nextId = jobId || '';
        const changed = activeJobId.value !== nextId;
        activeJobId.value = nextId;
        if (changed) {
            rowFilter.value = 'all';
            rowQuery.value = '';
            selectedWorkKey.value = '';
            selectedRow.value = null;
            archiveRecord.value = null;
            libraryDetail.value = null;
            // 不先清 jobItems：清空会让汇总/按钮/筛选计数先闪成 0 再弹回，态势卡高度也跟着跳。
            // 新明细到了整批替换（loadJobItems 的代次守卫保证只认最后一次）。
        }
        if (nextId && liveSnap.value?.id === nextId && liveSnap.value.status !== 'running' && liveSnap.value.status !== 'paused') {
            unseenJob.value = null;
        }
        if (!nextId) {
            jobItems.value = [];
            events.value = [];
            inspectorOpen.value = false;
            // 回到选材页时重新扫一次：刚抓完的任务会改变库/待补状态，不能沿用旧候选。
            void scanCandidates();
        } else {
            await Promise.all([loadJobItems(nextId), loadAllEvents(nextId)]);
            if (liveSnap.value?.id === nextId && isLiveRunningOrPaused.value) {
                trackLiveJob(nextId);
            }
        }
        if (opts?.notifyHistory !== false && changed) {
            options.onJobSelected?.(nextId);
        }
    }

    async function startNewJob() {
        const picked = candidates.value.filter((c) => selectedKeys.value.has(scanTargetKey(c)));
        if (!picked.length) return;
        const hasTombstone = picked.some((c) => c.isTombstone);
        const serial =
            pickSource.value === 'manual'
                ? 'manual'
                : pickSource.value === 'not-in-library'
                  ? '__all__'
                  : selectedSerial.value || '__all__';

        acting.value = true;
        try {
            const res = await startAssistantJob({
                kind: 'metadata-http',
                serial,
                relPath: pickSource.value === 'cache' ? scopeFilter.value.trim() : '',
                targets: picked,
                retryFailed: forceRescrape.value,
                retryTombstones: hasTombstone || !skipTombstones.value,
                includePartial: includePartial.value,
            });
            if (!res?.jobId) {
                options.onNotify('info', '抓取提示', res?.message || '没有需要抓取的作品');
                return;
            }
            if (res.message) {
                options.onNotify('info', '抓取提示', res.message);
            }
            await loadHistory();
            await selectJob(String(res.jobId));
            trackLiveJob(String(res.jobId));
        } catch (err) {
            options.onNotify('error', '无法启动抓取', String(err));
        } finally {
            acting.value = false;
        }
    }

    async function resumeInterrupted(jobId: string) {
        acting.value = true;
        try {
            const res = await startAssistantJob({
                kind: 'metadata-http',
                resumeJobId: jobId,
            });
            const targetId = String(res?.jobId || jobId);
            await loadHistory();
            await selectJob(targetId);
            trackLiveJob(targetId);
        } catch (err) {
            options.onNotify('error', '断点恢复失败', String(err));
        } finally {
            acting.value = false;
        }
    }

    function ignoreInterrupted(jobId: string) {
        const next = new Set(dismissedInterruptedIds.value);
        next.add(jobId);
        dismissedInterruptedIds.value = next;
    }

    async function pauseLiveJob() {
        if (!liveSnap.value) return;
        acting.value = true;
        try {
            await controlAssistantJob(liveSnap.value.id, 'pause');
            await pollLiveJob(liveSnap.value.id);
        } catch (err) {
            options.onNotify('error', '暂停失败', String(err));
        } finally {
            acting.value = false;
        }
    }

    async function resumeLiveJob() {
        if (!liveSnap.value) return;
        acting.value = true;
        try {
            await controlAssistantJob(liveSnap.value.id, 'resume');
            await pollLiveJob(liveSnap.value.id);
        } catch (err) {
            if (err instanceof ApiError && err.kind === 'login-window-open') {
                options.onNotify('warning', '需完成登录', '已在前景唤起 JavDB 登录窗口，请登录后再继续');
            } else {
                options.onNotify('error', '继续失败', String(err));
            }
        } finally {
            acting.value = false;
        }
    }

    async function stopLiveJob() {
        if (!liveSnap.value) return;
        acting.value = true;
        try {
            await cancelAssistantJob(liveSnap.value.id);
            await pollLiveJob(liveSnap.value.id);
        } catch (err) {
            options.onNotify('error', '终止失败', String(err));
        } finally {
            acting.value = false;
        }
    }

    async function retryTargets(targets: MetadataHttpTarget[]) {
        if (!targets.length) return;
        acting.value = true;
        try {
            const res = await startAssistantJob({
                kind: 'metadata-http',
                serial: activeHistoryRecord.value?.serial || 'manual',
                targets,
                retryFailed: true,
                retryTombstones: true,
                includePartial: true,
            });
            if (!res?.jobId) {
                options.onNotify('info', '重试提示', res?.message || '没有可重试的目标');
                return;
            }
            await loadHistory();
            await selectJob(String(res.jobId));
            trackLiveJob(String(res.jobId));
        } catch (err) {
            options.onNotify('error', '重抓启动失败', String(err));
        } finally {
            acting.value = false;
        }
    }

    async function undoDeleteJobs(jobIds: string[]) {
        if (!jobIds.length) return;
        try {
            const res = await restoreScrapeJobs(jobIds);
            const restored = res?.restoredIds ?? [];
            await loadHistory();
            if (restored.length) {
                await selectJob(restored[0]!);
                options.onNotify('success', '已撤销删除', `已恢复 ${restored.length} 条任务记录`);
            }
        } catch (err) {
            options.onNotify('error', '撤销删除失败', String(err));
        }
    }

    function deleteJobs(jobIds: string[], onDone?: () => void) {
        const liveId =
            liveSnap.value && (liveSnap.value.status === 'running' || liveSnap.value.status === 'paused')
                ? liveSnap.value.id
                : '';
        const targetIds = [...new Set(jobIds.map((id) => id.trim()).filter((id) => id && id !== liveId))];
        if (!targetIds.length || deletingJobs.value) return;

        let title = `删除选中的 ${targetIds.length} 条抓取记录？`;
        let content =
            `将移除这 ${targetIds.length} 条任务记录与运行日志。` +
            '已入库的作品资料、演员资料与抓取原始档案（scrape_archives）不会被删除。';

        if (targetIds.length === 1) {
            const job = historyJobs.value.find((j) => j.jobId === targetIds[0]);
            const scope = job ? resolveScopeLabel(job.serial, job.scope, disks.value) : '';
            const detailHint = job ? `${scope ? `${scope} · ` : ''}共 ${job.total} 条明细` : '含明细与运行日志';
            title = '删除这条抓取记录？';
            content =
                `将移除任务 #${shortJobId(targetIds[0]!)}（${detailHint}）。` +
                '已入库的作品资料、演员资料与抓取原始档案（scrape_archives）不会被删除。';
        }

        options.onConfirm({
            title,
            content,
            positiveText: '删除',
            negativeText: '取消',
            async onPositiveClick() {
                deletingJobs.value = true;
                try {
                    const res = await deleteScrapeJobs(targetIds);
                    const deletedIds = res?.deletedIds ?? [];
                    if (!deletedIds.length) {
                        options.onNotify('info', '删除提示', '未删除任何记录');
                        return;
                    }
                    const delSet = new Set(deletedIds);
                    historyJobs.value = historyJobs.value.filter((j) => !delSet.has(j.jobId));
                    if (dismissedInterruptedIds.value.size) {
                        const nextDismissed = new Set(
                            [...dismissedInterruptedIds.value].filter((id) => !delSet.has(id)),
                        );
                        dismissedInterruptedIds.value = nextDismissed;
                    }

                    if (activeJobId.value && delSet.has(activeJobId.value)) {
                        const fallback = historyJobs.value[0]?.jobId ?? '';
                        await selectJob(fallback);
                    }
                    onDone?.();

                    const label =
                        deletedIds.length === 1
                            ? `已删除任务记录 #${shortJobId(deletedIds[0]!)}`
                            : `已删除 ${deletedIds.length} 条任务记录`;
                    options.onNotify('info', label, '7 秒内可点击撤销恢复', {
                        duration: 7000,
                        action: {
                            label: '撤销',
                            onClick: () => undoDeleteJobs(deletedIds),
                        },
                    });
                } catch (err) {
                    options.onNotify('error', '删除任务记录失败', String(err));
                } finally {
                    deletingJobs.value = false;
                }
            },
        });
    }

    // ── 右置检查器 ────────────────────────────────────────────────────────
    async function loadCompareData(workKey: string, providerId?: string | null) {
        if (!workKey) {
            archiveRecord.value = null;
            libraryDetail.value = null;
            return;
        }
        const my = ++compareSeq;
        compareLoading.value = true;
        try {
            const isMissingError = (err: unknown) =>
                err instanceof ApiError && (err.status === 404 || err.kind === 'notFound');
            const [archRes, workRes] = await Promise.all([
                fetchScrapeArchive(workKey, providerId || undefined).catch((err) => {
                    if (isMissingError(err)) return { archive: null };
                    throw err;
                }),
                fetchWorkDetail(workKey).catch((err) => {
                    if (isMissingError(err)) return null;
                    throw err;
                }),
            ]);
            if (my !== compareSeq) return;
            archiveRecord.value = archRes?.archive ?? null;
            libraryDetail.value = workRes ?? null;
        } catch (err) {
            if (my !== compareSeq) return;
            archiveRecord.value = null;
            libraryDetail.value = null;
            options.onNotify('error', '读取作品对比资料失败', String(err));
        } finally {
            if (my === compareSeq) compareLoading.value = false;
        }
    }

    function openInspectorRow(row: ScrapeDisplayRow, tab?: 'compare' | 'events') {
        selectedRow.value = row;
        selectedWorkKey.value = row.workKey;
        inspectorOpen.value = true;
        if (tab) inspectorTab.value = tab;
        void loadCompareData(row.workKey, row.hitSite);
    }

    function toggleInspectorTab(tab: 'compare' | 'events') {
        if (inspectorOpen.value && inspectorTab.value === tab) {
            inspectorOpen.value = false;
            return;
        }
        inspectorTab.value = tab;
        inspectorOpen.value = true;
        if (tab === 'compare' && selectedWorkKey.value) {
            void loadCompareData(selectedWorkKey.value, selectedRow.value?.hitSite);
        }
    }

    function jumpFromCrossTabPill() {
        const pill = crossTabPill.value;
        if (!pill) return '';
        unseenJob.value = null;
        if (liveSnap.value?.id === pill.targetJobId && liveSnap.value.status === 'paused' && (liveSnap.value.message || '').includes('登录')) {
            void resumeLiveJob();
        }
        return pill.targetJobId;
    }

    function markScrapeTabViewed() {
        unseenJob.value = null;
        void loadHistory();
        if (activeJobId.value === '' && !scannedOnce.value) {
            void scanCandidates();
        }
    }

    function onWorkbenchActivated() {
        void reloadDisks();
        void loadHistory();
        void syncLiveJobsFromServer();
    }

    /** 抓取台在前台时插拔盘：选盘条/任务摘要里的在线状态跟着刷新 */
    const onDisksChangedIpc = () => {
        if (options.isTabActive()) void reloadDisks();
    };

    function onWorkbenchRefresh() {
        void reloadDisks(true);
        void loadHistory();
        if (!activeJobId.value) {
            void scanCandidates();
        } else {
            void loadJobItems(activeJobId.value);
            void loadAllEvents(activeJobId.value);
            if (viewingIsLive.value && liveSnap.value) {
                void pollLiveJob(liveSnap.value.id);
            }
        }
    }

    // ── 响应式联动 ────────────────────────────────────────────────────────
    watch(skipTombstones, () => {
        if (activeJobId.value === '' && candidates.value.length) {
            applyDefaultSelection(candidates.value);
        }
    });

    watch(forceRescrape, () => {
        if (activeJobId.value === '' && options.isTabActive()) {
            void scanCandidates();
        }
    });

    watch([pickSource, selectedSerial, includePartial], () => {
        if (activeJobId.value === '' && options.isTabActive()) {
            void scanCandidates();
        }
    });

    watch(manualText, () => {
        if (activeJobId.value !== '' || pickSource.value !== 'manual') return;
        if (manualTimer !== null) clearTimeout(manualTimer);
        manualTimer = setTimeout(() => {
            manualTimer = null;
            void scanCandidates();
        }, 250);
    });

    onMounted(() => ipcRenderer.on('ff-disks-changed', onDisksChangedIpc));
    onBeforeUnmount(() => {
        ipcRenderer.off('ff-disks-changed', onDisksChangedIpc);
        stopPoll();
        stopClock();
        if (manualTimer !== null) clearTimeout(manualTimer);
    });

    return {
        disks,
        disksLoading,
        railCollapsed,
        activeJobId,
        historyJobs,
        historyLoading,
        interruptedJobs,
        liveSnap,
        viewingSnap,
        viewingIsLive,
        isLiveRunningOrPaused,
        acting,
        deletingJobs,
        nowMs,

        pickSource,
        selectedSerial,
        scopeFilter,
        includePartial,
        skipTombstones,
        forceRescrape,
        manualText,
        candidates,
        selectedKeys,
        scanning,
        scanError,
        scannedOnce,
        pickStats,

        displayRows,
        filteredRows,
        summary,
        rowFilter,
        rowQuery,
        itemsLoading,
        paceBanner,
        crossTabPill,
        headerTitle,

        inspectorOpen,
        inspectorTab,
        selectedWorkKey,
        selectedRow,
        archiveRecord,
        libraryDetail,
        compareLoading,
        filteredEvents,
        eventsTotal,
        eventsScope,
        eventsLevel,
        eventsLoading,

        scanCandidates,
        toggleCandidate,
        selectAllCandidates,
        forceIncludeTombstone,
        selectJob,
        startNewJob,
        resumeInterrupted,
        ignoreInterrupted,
        pauseLiveJob,
        resumeLiveJob,
        stopLiveJob,
        retryTargets,
        deleteJobs,
        openInspectorRow,
        toggleInspectorTab,
        loadCompareData,
        jumpFromCrossTabPill,
        markScrapeTabViewed,
        onWorkbenchActivated,
        onWorkbenchRefresh,
        loadHistory,
        syncLiveJobsFromServer,
    };
}
