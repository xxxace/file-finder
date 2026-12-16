/**
 * 补资料的完整流程状态（候选 → 执行 → 报告）
 * ===========================================================================
 * 为什么是一个 composable 而不是塞进组件：底栏和主区分属 `AssistantShell` 的两个插槽，
 * 状态必须住在**它们共同的上一层** —— 否则要么把任务状态在组件间搬来搬去，
 * 要么两个组件各订阅一份（又一次"两套轮询"）。
 */
import { computed, ref } from 'vue';
import {
    fetchScrapeJobs,
    scanAssistantMetadata,
    startAssistantJob,
} from '@/api/assistant';
import type { MetadataHttpOptions, ScrapeJobRecord } from '../../../../shared/contracts';
import { useAssistantJob } from './useAssistantJob';
import { buildReport } from './metadataModel';
import type { GrabRowLike, ScanTargetLike } from './coverModel';

export type MetaPhase = 'pick' | 'run' | 'report';
export type MetadataEngineKind = 'metadata' | 'metadata-http';

/** 候选的唯一键：番号优先，认不出番号的用文件名（这类后端本来就不会列出来） */
const keyOf = (t: ScanTargetLike) => t.query || t.name;

export function useMetadataTask(opts: {
    getSerial: () => string;
    getScope: () => string;
    kind?: MetadataEngineKind;
    /** 收尾后让外面刷新库视图 */
    onDone?: () => void;
    /** 跳过已确认无结果提示等非阻断性通知 */
    onNotice?: (message: string) => void;
}) {
    const phase = ref<MetaPhase>('pick');
    const engineKind = ref<MetadataEngineKind>(opts.kind ?? 'metadata-http');
    const includePartial = ref(false);
    const candidates = ref<ScanTargetLike[]>([]);
    const selected = ref<Set<string>>(new Set());
    const scanning = ref(false);
    const error = ref('');
    const interruptedJobs = ref<ScrapeJobRecord[]>([]);

    const { job, acting, track, pause, resume, stop, detach: jobDetach } = useAssistantJob(
        (j) => {
            phase.value = 'report';
            void checkInterrupted();
            opts.onDone?.();
            void j;
        },
        (msg) => {
            error.value = msg;
        },
    );

    const report = computed(() =>
        buildReport((job.value?.rows ?? []) as GrabRowLike[], job.value?.progress.total ?? 0),
    );

    const live = computed(() => {
        const s = job.value?.status;
        return s === 'running' || s === 'paused';
    });

    /** 选中的候选（保持原顺序，后端按它排优先级） */
    const picked = computed(() => candidates.value.filter((c) => selected.value.has(keyOf(c))));

    async function checkInterrupted() {
        try {
            const res = await fetchScrapeJobs(['interrupted'], 10, 'metadata-http');
            const list = res?.jobs ?? [];
            const serial = opts.getSerial();
            interruptedJobs.value = serial
                ? list.filter((j) => !j.serial || j.serial === serial)
                : list;
        } catch {
            interruptedJobs.value = [];
        }
    }

    async function scan(scanOpts?: { keepPhase?: boolean }) {
        const serial = opts.getSerial();
        if (!serial) {
            error.value = '先选一块盘';
            return;
        }
        scanning.value = true;
        error.value = '';
        try {
            const res = await scanAssistantMetadata({
                serial,
                relPath: opts.getScope() || '',
                ...(engineKind.value === 'metadata-http'
                    ? { includePartial: includePartial.value }
                    : {}),
            });
            const list = (res?.targets ?? []) as ScanTargetLike[];
            candidates.value = list;
            // 默认全选：绝大多数时候用户就是"全都要"，挑是少数情况
            selected.value = new Set(list.map(keyOf));
            if (!scanOpts?.keepPhase) {
                phase.value = 'pick';
            }
            void checkInterrupted();
        } catch (e) {
            error.value = e instanceof Error ? e.message : String(e);
        } finally {
            scanning.value = false;
        }
    }

    function toggle(key: string) {
        const next = new Set(selected.value);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        selected.value = next;
    }

    function selectAll(on: boolean) {
        selected.value = on ? new Set(candidates.value.map(keyOf)) : new Set();
    }

    /**
     * 提交一批目标，或按 `resumeJobId` 从断点恢复历史任务。
     * ⚠️ `job.progress.total` 才是真相：服务端可能接上已有同名任务或恢复历史进度。
     */
    async function submit(targets: ScanTargetLike[], submitOpts?: MetadataHttpOptions) {
        const isResume = Boolean(submitOpts?.resumeJobId);
        const serial = opts.getSerial();
        if (!isResume && !serial) {
            error.value = '先选一块盘';
            return;
        }
        if (!isResume && !targets.length) return;
        error.value = '';
        try {
            const kind: MetadataEngineKind = isResume ? 'metadata-http' : engineKind.value;
            const payload: Record<string, unknown> = isResume
                ? {
                      kind: 'metadata-http',
                      ...(serial ? { serial } : {}),
                      resumeJobId: submitOpts!.resumeJobId,
                  }
                : {
                      kind,
                      serial,
                      relPath: opts.getScope() || '',
                      targets,
                      ...(kind === 'metadata-http'
                          ? {
                                retryFailed: Boolean(submitOpts?.retryFailed),
                                includePartial: Boolean(
                                    submitOpts?.includePartial ?? includePartial.value,
                                ),
                            }
                          : {}),
                  };

            const res = await startAssistantJob(payload);
            if (!res?.jobId) {
                error.value = res?.message || '没有需要补的作品';
                return;
            }
            if (res.message) {
                opts.onNotice?.(res.message);
            }
            if (isResume) {
                engineKind.value = 'metadata-http';
            }
            phase.value = 'run';
            track(String(res.jobId));
            void checkInterrupted();
        } catch (e) {
            error.value = e instanceof Error ? e.message : String(e);
        }
    }

    const start = () =>
        submit(picked.value, {
            retryFailed: false,
            includePartial: includePartial.value,
        });

    /**
     * 只重跑失败项：显式传 `retryFailed: true` 以绕过墓碑负缓存。
     */
    async function retryFailed() {
        const want = new Set(report.value.failedQueries);
        if (!want.size) return;
        await scan({ keepPhase: true });
        const targets = candidates.value.filter((c) => want.has(c.query || ''));
        if (!targets.length) {
            error.value = '这些番号已经不在待补清单里了（可能已被别处补齐）';
            return;
        }
        await submit(targets, {
            retryFailed: true,
            includePartial: includePartial.value,
        });
    }

    async function resumeInterrupted(jobId: string) {
        await submit([], { resumeJobId: jobId });
    }

    function attachJob(id: string) {
        phase.value = 'run';
        track(id);
    }

    /** 关弹窗时释放前端轮询引用并复位阶段，防止下次重开卡在旧执行/报告态 */
    function detach() {
        jobDetach();
        phase.value = 'pick';
        error.value = '';
    }

    /** 回到候选清单重挑（报告卡上的「再补一批」） */
    function backToPick() {
        phase.value = 'pick';
        void scan();
    }

    return {
        phase,
        engineKind,
        includePartial,
        candidates,
        selected,
        scanning,
        error,
        interruptedJobs,
        job,
        acting,
        live,
        report,
        picked,
        scan,
        checkInterrupted,
        toggle,
        selectAll,
        submit,
        start,
        retryFailed,
        resumeInterrupted,
        attachJob,
        backToPick,
        pause,
        resume,
        stop,
        detach,
    };
}
