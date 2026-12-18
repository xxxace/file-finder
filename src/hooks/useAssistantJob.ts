import { onUnmounted, ref, shallowRef } from 'vue';
import { cancelAssistantJob, controlAssistantJob, fetchAssistantJob } from '@/api/assistant';
import { ApiError } from '@/utils/request';
import { isLiveJob } from './jobTypes';
import type { JobSnapshot } from './jobTypes';

const POLL_MS = 800;

export function useAssistantJob<Row = unknown>(
    onSettled?: (job: JobSnapshot<Row>) => void,
    onError?: (message: string) => void,
) {
    const job = shallowRef<JobSnapshot<Row> | null>(null);
    const acting = ref<'' | 'pause' | 'resume' | 'stop'>('');

    let timer: ReturnType<typeof setInterval> | null = null;
    let settledFor: string | null = null;
    let resolveSettled: ((job: JobSnapshot<Row>) => void) | null = null;
    let fetchSeq = 0;
    let pollErrors = 0;

    const stopPoll = () => {
        // 作废在飞响应：停止后它们不得再写 job / 触发结算回调
        fetchSeq += 1;
        if (timer) {
            clearInterval(timer);
            timer = null;
        }
        const pending = resolveSettled;
        resolveSettled = null;
        if (pending && job.value) pending({ ...job.value, status: 'cancelled' });
    };

    const apply = (next: JobSnapshot<Row>) => {
        job.value = next;
        if (isLiveJob(next)) {
            settledFor = null;
            return;
        }
        if (acting.value === 'stop') acting.value = '';
        if (settledFor === next.id) return;
        settledFor = next.id;
        const resolve = resolveSettled;
        resolveSettled = null;
        resolve?.(next);
        onSettled?.(next);
    };

    const expireLiveJob = (msg: string) => {
        stopPoll();
        acting.value = '';
        if (job.value && isLiveJob(job.value)) {
            const ended: JobSnapshot<Row> = {
                ...job.value,
                status: 'error',
                endedAt: Date.now(),
                cooldownUntil: null,
                nextPaceAt: null,
                paceKind: null,
                message: msg,
            };
            job.value = ended;
            const resolve = resolveSettled;
            resolveSettled = null;
            resolve?.(ended);
            onSettled?.(ended);
        }
        onError?.(msg);
    };

    const fetchOnce = async (id: string) => {
        const seq = ++fetchSeq;
        try {
            const res = await fetchAssistantJob<JobSnapshot<Row>>(id);
            if (seq < fetchSeq) return;
            pollErrors = 0;
            if (res.job) apply(res.job);
        } catch (err) {
            if (seq < fetchSeq) return;
            if (err instanceof ApiError && err.status === 404) {
                expireLiveJob(err.message || '任务不存在或已被回收');
                return;
            }
            pollErrors += 1;
            if (pollErrors >= 5) {
                expireLiveJob(err instanceof Error ? err.message : '任务状态同步中断，请重新查看');
            }
        }
    };

    const reconcile = (next: JobSnapshot<Row> | null) => {
        if (!next) {
            detach();
            return;
        }
        if (isLiveJob(next)) {
            track(next.id);
            return;
        }
        stopPoll();
        acting.value = '';
        apply(next);
    };

    const trackAndWait = (id: string) =>
        new Promise<JobSnapshot<Row>>((resolve) => {
            resolveSettled = resolve;
            track(id);
        });

    const track = (id: string) => {
        stopPoll();
        pollErrors = 0;
        settledFor = null;
        void fetchOnce(id);
        timer = setInterval(() => {
            void fetchOnce(id);
            if (job.value && !isLiveJob(job.value)) stopPoll();
        }, POLL_MS);
    };

    const control = async (act: 'pause' | 'resume') => {
        if (!job.value || acting.value) return;
        acting.value = act;
        const id = job.value.id;
        try {
            const res = await controlAssistantJob(id, act);
            if (res && res.ok === false) {
                onError?.(`任务状态已变化（${res.status || '未知'}），这次${act === 'pause' ? '暂停' : '继续'}没生效`);
            }
            await fetchOnce(id);
        } catch (e) {
            onError?.(e instanceof Error ? e.message : String(e));
        } finally {
            acting.value = '';
        }
    };

    const stop = async () => {
        if (!job.value || acting.value) return;
        acting.value = 'stop';
        const id = job.value.id;
        try {
            await cancelAssistantJob(id);
            await fetchOnce(id);
        } catch (e) {
            onError?.(e instanceof Error ? e.message : String(e));
        } finally {
            if (acting.value === 'stop') acting.value = '';
        }
    };

    const detach = () => {
        stopPoll();
        job.value = null;
        acting.value = '';
        settledFor = null;
        resolveSettled = null;
    };

    onUnmounted(stopPoll);

    return {
        job,
        acting,
        track,
        trackAndWait,
        reconcile,
        pause: () => control('pause'),
        resume: () => control('resume'),
        stop,
        detach,
    };
}
