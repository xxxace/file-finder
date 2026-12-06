import { apiDelete, apiGet, apiPost } from '@/utils/request';

export interface JobStartResult {
    jobId: string | null;
    total: number;
    message?: string;
    reused?: boolean;
    appended?: boolean;
    url?: string;
}

export function fetchAssistantRules(): Promise<{ rules?: unknown[] }> {
    return apiGet('/assistant/rules');
}

export function saveAssistantRule(rule: object): Promise<{ rules?: unknown[] }> {
    return apiPost('/assistant/rules', rule);
}

export function deleteAssistantRule(id: string): Promise<{ rules?: unknown[] }> {
    return apiDelete(`/assistant/rules?id=${encodeURIComponent(id)}`);
}

export function reorderAssistantRules(ids: string[]): Promise<{ rules?: unknown[] }> {
    return apiPost('/assistant/rules/reorder', { ids });
}

export function openAssistantPage(payload: {
    rule: object;
    query: string;
}): Promise<{ id: string }> {
    return apiPost('/assistant/openPage', payload);
}

export function readAssistantWindowUrl(payload: {
    id: string;
    query: string;
}): Promise<{ url: string; ok: boolean; template: string; hit: string }> {
    return apiPost('/assistant/windowUrl', payload);
}

export function pickAssistantField(
    payload: { rule: object; query: string; kind: 'cover' | 'text' | 'link' },
    opts?: { signal?: AbortSignal },
): Promise<{
    ok: boolean;
    cancelled?: boolean;
    selector?: string;
    xpath?: string;
    weak?: boolean;
    attr?: string;
}> {
    return apiPost('/assistant/pick', payload, opts);
}

export function recordAssistantSteps(
    payload: { rule: object; query: string },
    opts?: { signal?: AbortSignal },
): Promise<{
    ok: boolean;
    cancelled?: boolean;
    steps?: Array<{ act: 'type' | 'click' | 'press'; selector: string; value?: string; key?: string }>;
}> {
    return apiPost('/assistant/record', payload, opts);
}

export function dryRunAssistantRule(
    payload: { rule: object; query: string; show: boolean },
    opts?: { signal?: AbortSignal },
): Promise<{
    url: string;
    ok: boolean;
    cf: boolean;
    err: string | null;
    fields: Record<string, unknown> | null;
    steps: Array<{ index: number; act: string; ok: boolean; why?: string }>;
    gate?: { id?: string; name?: string; action?: string; kind?: string } | null;
    gateLog?: string[];
    httpStatus: number;
    pageTitle: string;
    snapshot: { file?: string; title?: string; url?: string; size?: number } | null;
}> {
    return apiPost('/assistant/dryrun', payload, opts);
}

export function challengeAssistantRule(payload: {
    rule: object;
    query: string;
}): Promise<{ ok: boolean; abandoned?: boolean }> {
    return apiPost('/assistant/rules/challenge', payload);
}

export function clearAssistantRuleSession(payload: {
    rule: object;
    query: string;
}): Promise<{ ok: boolean }> {
    return apiPost('/assistant/rules/clear-session', payload);
}

export function takeoverAssistantRule(
    payload: { rule: object; query: string },
    opts?: { signal?: AbortSignal },
): Promise<{
    ok: boolean;
    cancelled?: boolean;
    gate?: { name: string; on?: 'auto' | 'human'; when: Array<{ css?: string; url?: string; text?: string }>; do?: string };
}> {
    return apiPost('/assistant/takeover', payload, opts);
}

export function scanAssistantCovers(payload: { serial: string; relPath: string }): Promise<Record<string, unknown>> {
    return apiPost('/assistant/scan', payload);
}

export function scanAssistantFaces(picks: unknown[]): Promise<{
    serial: string;
    targets: unknown[];
    probed: number;
    received: number;
}> {
    return apiPost('/assistant/faces', { picks });
}

export function rebuildAssistantScan(payload: { serial: string; relPath: string }): Promise<Record<string, unknown> & { refreshed?: number }> {
    return apiPost('/assistant/rebuild', payload);
}

export function applyAssistantTargets(payload: {
    serial: string;
    jobIds?: string[];
    picks?: string[];
    targets?: unknown[];
}): Promise<JobStartResult> {
    return apiPost('/assistant/apply', payload);
}

export function scanAssistantMetadata(payload: { serial: string; relPath: string }): Promise<{ targets?: unknown[] }> {
    return apiPost('/assistant/metadata/scan', payload);
}

export function scanAssistantAvatars(payload: {
    serial: string;
    relPath: string;
}): Promise<{ candidates?: Array<{ relDir: string; folderName: string; cleanName: string }> }> {
    return apiPost('/assistant/avatar/scan', payload);
}

export function updateAssistantAvatarIndex(): Promise<{ updatedAt?: string; actorCount?: number }> {
    return apiPost('/assistant/avatar/index-update', {});
}

export function matchAssistantAvatar(
    payload: { name: string; source: 'javbus' | 'gfriends'; actorId?: string | null },
    opts?: { signal?: AbortSignal },
): Promise<{
    matched: boolean;
    matchedName?: string;
    avatarUrl?: string;
    source?: 'javbus' | 'gfriends';
}> {
    return apiPost('/assistant/avatar/match', payload, opts);
}

export function fetchAssistantFrameIndex(payload: {
    serial: string;
    targets: unknown[];
}): Promise<{ frames?: unknown[] }> {
    return apiPost('/assistant/frames', payload);
}

export function inventoryAssistantFrames(
    action: 'inventory' | 'verify',
    payload: { serial?: string | null } = {},
): Promise<{
    total?: number;
    bytes?: number;
    orphans?: Array<{ file: string; serial: string; bytes: number; mtime: number; pct: number; attempt: number }>;
    live?: number;
    offlineSkipped?: number;
    checked?: number;
}> {
    return apiPost(`/assistant/frames/${action}`, payload);
}

export function purgeAssistantFrames(payload: {
    files: string[];
    verify: boolean;
}): Promise<{ removed?: number; freed?: number }> {
    return apiPost('/assistant/frames/purge', payload);
}

export function startAssistantJob(payload: Record<string, unknown>): Promise<JobStartResult> {
    return apiPost('/assistant/jobs', payload);
}

export function fetchAssistantJob<T = unknown>(id: string): Promise<{ job?: T | null }> {
    return apiGet(`/assistant/jobs?id=${encodeURIComponent(id)}`);
}

export function fetchAssistantJobs<T = unknown>(): Promise<{ jobs?: T[] }> {
    return apiGet('/assistant/jobs');
}

export function controlAssistantJob(
    id: string,
    act: 'pause' | 'resume',
): Promise<{ ok?: boolean; status?: string }> {
    return apiPost(`/assistant/jobs?id=${encodeURIComponent(id)}&act=${act}`, {});
}

export function cancelAssistantJob(id: string): Promise<{ cancelled: boolean }> {
    return apiDelete(`/assistant/jobs?id=${encodeURIComponent(id)}`);
}
