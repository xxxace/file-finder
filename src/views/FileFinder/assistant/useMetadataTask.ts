/**
 * 补资料的完整流程状态（候选 → 执行 → 报告）
 * ===========================================================================
 * 为什么是一个 composable 而不是塞进组件：底栏和主区分属 `AssistantShell` 的两个插槽，
 * 状态必须住在**它们共同的上一层** —— 否则要么把任务状态在组件间搬来搬去，
 * 要么两个组件各订阅一份（又一次"两套轮询"）。
 *
 * 所有动作都走既有端点，不新增接口：
 *   `POST /assistant/metadata/scan` → 候选清单
 *   `POST /assistant/jobs`          → 提交（带 targets 就只跑这些）
 *   `GET/POST/DELETE /assistant/jobs?id=` → 轮询 / 暂停继续 / 终止（由 `useAssistantJob` 管）
 */
import { computed, ref } from 'vue';
import { API_BASE, postAction } from '@/utils/request';
import { useAssistantJob } from './useAssistantJob';
import { buildReport } from './metadataModel';
import type { GrabRowLike, ScanTargetLike } from './coverModel';

export type MetaPhase = 'pick' | 'run' | 'report';

/** 候选的唯一键：番号优先，认不出番号的用文件名（这类后端本来就不会列出来） */
const keyOf = (t: ScanTargetLike) => t.query || t.name;

export function useMetadataTask(opts: {
    getSerial: () => string;
    getScope: () => string;
    /** 收尾后让外面刷新库视图 */
    onDone?: () => void;
}) {
    const phase = ref<MetaPhase>('pick');
    const candidates = ref<ScanTargetLike[]>([]);
    const selected = ref<Set<string>>(new Set());
    const scanning = ref(false);
    const error = ref('');

    const { job, acting, track, pause, resume, stop } = useAssistantJob(
        (j) => {
            phase.value = 'report';
            opts.onDone?.();
            void j;
        },
        (msg) => { error.value = msg; },
    );

    const report = computed(() =>
        buildReport((job.value?.rows ?? []) as GrabRowLike[], job.value?.progress.total ?? 0));

    const live = computed(() => {
        const s = job.value?.status;
        return s === 'running' || s === 'paused';
    });

    /** 选中的候选（保持原顺序，后端按它排优先级） */
    const picked = computed(() => candidates.value.filter((c) => selected.value.has(keyOf(c))));

    async function scan() {
        const serial = opts.getSerial();
        if (!serial) {
            error.value = '先选一块盘';
            return;
        }
        scanning.value = true;
        error.value = '';
        try {
            const res = await postAction(`${API_BASE}/assistant/metadata/scan`, {
                serial,
                relPath: opts.getScope() || '',
            });
            const list = (res?.targets ?? []) as ScanTargetLike[];
            candidates.value = list;
            // 默认全选：绝大多数时候用户就是"全都要"，挑是少数情况
            selected.value = new Set(list.map(keyOf));
            phase.value = 'pick';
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
     * 提交一批目标。
     * ⚠️ `job.progress.total` 才是真相：服务端可能**接上已有的同名任务**（`reused`），
     *    那时它跑的是别人那 30 部，不是这里勾的 12 部 —— 报告一律读 job 的 total。
     */
    async function submit(targets: ScanTargetLike[]) {
        const serial = opts.getSerial();
        if (!serial) {
            error.value = '先选一块盘';
            return;
        }
        /**
         * ⚠️ **不检查"盘在线"**。这条路只做两件事：抓站 + 写 `library.sqlite`（C 盘），
         * 移动盘上只记一个相对路径（`work_locations`），**一个字节都不写**。
         * 拿"动盘"的在线判据卡它，等于让"盘没插"变成"资料永远补不了" ——
         * 移动盘本来就常年不插着（2026-11-29 主人遇到的正是这个）。
         */
        if (!targets.length) return;
        error.value = '';
        try {
            /**
             * ⚠️ **不带 `siteIds`**：补资料的数据源由服务端固定为 javdb（`metadataSources()`），
             *    老参数一律忽略。带着它只是给下一个读代码的人留一个"选了会变"的错觉。
             */
            const res = await postAction(`${API_BASE}/assistant/jobs`, {
                kind: 'metadata',
                serial,
                targets,
            });
            if (!res?.jobId) {
                error.value = res?.message || '没有需要补的作品';
                return;
            }
            phase.value = 'run';
            track(String(res.jobId));
        } catch (e) {
            error.value = e instanceof Error ? e.message : String(e);
        }
    }

    const start = () => submit(picked.value);

    /**
     * 只重跑失败项。
     * ⚠️ 不从 `job.rows` 重建 target：`GrabRow` 没有 `dir` / `workRel`，重建出来的目标
     *    后端认不出位置。失败项本来就没写库 ⇒ 一定还在候选里，重扫一次反选最稳。
     */
    async function retryFailed() {
        const want = new Set(report.value.failedQueries);
        if (!want.size) return;
        await scan();
        const targets = candidates.value.filter((c) => want.has(c.query || ''));
        if (!targets.length) {
            error.value = '这些番号已经不在待补清单里了（可能已被别处补齐）';
            return;
        }
        await submit(targets);
    }

    /** 回到候选清单重挑（报告卡上的「再补一批」） */
    function backToPick() {
        phase.value = 'pick';
        void scan();
    }

    return {
        phase, candidates, selected, scanning, error,
        job, acting, live, report, picked,
        scan, toggle, selectAll, start, retryFailed, backToPick,
        pause, resume, stop,
    };
}
