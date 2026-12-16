import type { ScrapeEvent, ScrapePaceKind } from '../../shared/contracts';

export type JobStatus = 'running' | 'paused' | 'done' | 'cancelled' | 'error';

export interface JobProgress {
    total: number;
    processed: number;
    hits: number;
    misses: number;
    blocked: number;
    current: string;
}

export interface JobSnapshot<Row = unknown> {
    id: string;
    kind: string;
    status: JobStatus;
    progress: JobProgress;
    rows: Row[];
    inflight?: string[];
    message: string;
    startedAt?: number;
    endedAt?: number | null;
    cooldownUntil?: number | null;
    nextPaceAt?: number | null;
    paceKind?: ScrapePaceKind | null;
    events?: ScrapeEvent[];
}

export const isLiveJob = (job: JobSnapshot | null | undefined): boolean =>
    job?.status === 'running' || job?.status === 'paused';
