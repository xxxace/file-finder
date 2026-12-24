/**
 * 片库抓取 · 按需封面读取与回填/替换抽帧封面。
 *
 * 硬约束：
 * 1. **先判需不需要、盘在不在线，再出网下载**：正版/非抽帧封面与离线盘零 CDN 请求；
 * 2. **只认来源账明确标记为 `frame` 的既有封面**（且 size/mtime 未被盘外手动替换），不靠猜图误盖正版；
 * 3. **无封面裸视频 / 无封面影片目录**走 `apply.ts` 同一条写盘管道（建夹搬分卷 / 补同名封面 / 备份 / 写来源账 / 刷新缩略图）。
 */
import type { FileInfo, MetadataHttpTarget, OpenMode } from '../../../../shared/contracts';
import { findDriveBySerial, type DriveInfo } from '../../../utils/driveIdentity';
import { findCache } from '../../repos/cacheRepo';
import {
    getCoverProvenance,
    listLocationsFor,
    type CoverProvenanceRecord,
    type WorkLocationRecord,
} from '../../repos/libraryRepo';
import { DIR_COVER_FILES } from '../../services/dirCover';
import { ensureLocationsReady } from '../../services/locationIndex';
import { CancelledError } from '../browser/queue';
import { getVerifiedCover, isUsableCoverUrl, type CoverCheck } from '../lib/coverImage';
import { parseTitle } from '../lib/match';
import { relOfPath } from '../lib/textNormalize';
import {
    applyVerifiedCoverRows,
    type ApplyVerifiedCoverInput,
    type ApplyVerifiedCoverResultItem,
    type CoverRenditionRefresher,
} from '../pipelines/apply';
import type { GrabRow } from '../pipelines/grab';
import { listJobs } from '../stores/jobs';

export type CoverSyncAction = 'skipped' | 'replaced' | 'filled' | 'offline' | 'failed' | 'cancelled';

export interface CoverSyncResult {
    action: CoverSyncAction;
    message?: string;
    replacedCount?: number;
    filledCount?: number;
    offlineCount?: number;
    failedCount?: number;
}

export interface SyncWorkCoverInput {
    workKey: string;
    targets: readonly MetadataHttpTarget[];
    coverUrl: string | null;
    providerId: string;
    providerOrigin?: string;
    getSignal: () => AbortSignal;
}

export type SyncWorkCoverFn = (input: SyncWorkCoverInput) => Promise<CoverSyncResult>;

export interface WorkCoverSyncDeps {
    dataDir: string;
    fallbackSerial?: string;
    scanAndCache?: (
        serial: string, drive: string, relPath: string, mode: OpenMode, opts?: { lazyRenditions?: boolean },
    ) => Promise<unknown>;
    refreshCoverRendition?: CoverRenditionRefresher;
    ensureLocationsReady?: () => Promise<void>;
    listLocationsFor?: (workKeys: string[]) => Map<string, WorkLocationRecord[]>;
    findCache?: (serial: string, relPath: string, mode: OpenMode) => Promise<{ relPath: string; data: FileInfo[] } | null>;
    getCoverProvenance?: (serial: string, relPath: string) => CoverProvenanceRecord | null;
    findDriveBySerial?: (serial: string) => Promise<DriveInfo | null>;
    getVerifiedCover?: (url: string, signal: AbortSignal, referer?: string) => Promise<CoverCheck>;
    applyRows?: (
        input: ApplyVerifiedCoverInput,
    ) => Promise<{ written: number; failed: number; results: ApplyVerifiedCoverResultItem[] }>;
    hasActiveWriteJob?: () => boolean;
}

const SERIAL_PREFIX_RE = /^#([0-9A-Za-z_-]+)\/(.+)$/;

function joinRel(parent: string, name: string): string {
    return parent ? `${parent}/${name}` : name;
}

function dirOf(rel: string): string {
    const i = rel.lastIndexOf('/');
    return i === -1 ? '' : rel.slice(0, i);
}

function baseOf(rel: string): string {
    const i = rel.lastIndexOf('/');
    return i === -1 ? rel : rel.slice(i + 1);
}

function diskNameOf(it: Pick<FileInfo, 'name' | 'ext'>): string {
    return it.ext ? `${it.name}.${it.ext}` : it.name;
}

function stripSerialPrefix(writeRel: string): { serial: string | null; rel: string } {
    const norm = relOfPath(writeRel);
    const m = SERIAL_PREFIX_RE.exec(norm);
    if (m) return { serial: m[1]!, rel: relOfPath(m[2]!) };
    return { serial: null, rel: norm };
}

function resolveTargetSerial(target: MetadataHttpTarget, fallbackSerial?: string): string | null {
    const explicit = target.serial?.trim();
    if (explicit && explicit !== 'manual' && explicit !== '__all__') return explicit;
    const parsed = stripSerialPrefix(target.writeRel).serial;
    if (parsed && parsed !== 'manual' && parsed !== '__all__') return parsed;
    const fb = fallbackSerial?.trim();
    if (fb && fb !== 'manual' && fb !== '__all__') return fb;
    return null;
}

export function isFrameCoverMatch(
    prov: CoverProvenanceRecord | null,
    entry: { srcBytes?: number; srcMtime?: number },
): boolean {
    if (!prov || prov.source !== 'frame') return false;
    if (prov.fileSize !== null && entry.srcBytes !== undefined && prov.fileSize !== entry.srcBytes) {
        return false;
    }
    if (prov.fileMtime !== null && entry.srcMtime !== undefined && prov.fileMtime !== entry.srcMtime) {
        return false;
    }
    return true;
}

interface CandidateLoc {
    serial: string;
    relPath: string;
    kind: 'work' | 'bare-file';
    fallbackTarget?: MetadataHttpTarget;
}

function buildRow(
    base: Pick<GrabRow, 'kind' | 'writeRel' | 'name' | 'srcRel'>,
    workKey: string,
    providerId: string,
    coverUrl: string,
): GrabRow {
    return {
        kind: base.kind,
        writeRel: base.writeRel,
        name: base.name,
        srcRel: base.srcRel,
        query: workKey,
        workKey,
        hitSite: providerId,
        coverUrl,
        title: null,
        status: 'ok',
        message: '',
        source: { kind: 'remote', url: coverUrl },
    };
}

function defaultHasActiveWriteJob(): boolean {
    return listJobs().some(
        (j) => (j.kind === 'apply' || j.kind === 'avatar') && j.status === 'running',
    );
}

export function createWorkCoverSync(deps: WorkCoverSyncDeps): SyncWorkCoverFn {
    const ensureReady = deps.ensureLocationsReady ?? ensureLocationsReady;
    const listLocs = deps.listLocationsFor ?? listLocationsFor;
    const readCache = deps.findCache ?? ((s, r, m) => findCache(s, r, m) as Promise<{ relPath: string; data: FileInfo[] } | null>);
    const getProv = deps.getCoverProvenance ?? getCoverProvenance;
    const lookupDrive = deps.findDriveBySerial ?? findDriveBySerial;
    const fetchCover =
        deps.getVerifiedCover ??
        ((url, signal, referer) => getVerifiedCover(url, signal, undefined, referer));
    const applyRows = deps.applyRows ?? applyVerifiedCoverRows;
    const hasActiveWriteJob = deps.hasActiveWriteJob ?? defaultHasActiveWriteJob;

    return async (input: SyncWorkCoverInput): Promise<CoverSyncResult> => {
        const workKey = input.workKey.trim();
        if (!workKey) return { action: 'skipped' };

        // ── ① 零读盘零出网规划：合并 target 位置与位置索引里的所有副本 ──
        await ensureReady().catch(() => undefined);

        const candidates: CandidateLoc[] = [];
        const seenCand = new Set<string>();
        const pushCandidate = (c: CandidateLoc) => {
            const rel = relOfPath(c.relPath);
            if (!c.serial || !rel) return;
            const key = `${c.serial.toUpperCase()}|${c.kind}|${rel.toLowerCase()}`;
            if (seenCand.has(key)) return;
            seenCand.add(key);
            candidates.push({ ...c, relPath: rel });
        };

        for (const t of input.targets) {
            const serial = resolveTargetSerial(t, deps.fallbackSerial);
            if (!serial) continue;
            const stripped = stripSerialPrefix(t.writeRel).rel;
            if (t.kind === 'file') {
                const srcRel = relOfPath(t.srcRel || t.workRel || stripped);
                pushCandidate({ serial, relPath: srcRel, kind: 'bare-file', fallbackTarget: t });
            } else if (t.kind === 'dir' || t.kind === 'cover') {
                const workRel = relOfPath(t.workRel || dirOf(stripped));
                pushCandidate({ serial, relPath: workRel, kind: 'work', fallbackTarget: t });
            }
        }

        let indexed: WorkLocationRecord[] = [];
        try {
            indexed = listLocs([workKey]).get(workKey) ?? [];
        } catch {
            indexed = [];
        }
        for (const loc of indexed) {
            pushCandidate({ serial: loc.serial, relPath: loc.relPath, kind: loc.kind });
        }

        if (!candidates.length) return { action: 'skipped' };

        const cacheMemo = new Map<string, { relPath: string; data: FileInfo[] } | null>();
        const loadDoc = async (serial: string, rel: string) => {
            const key = `${serial.toUpperCase()}\0${rel.toLowerCase()}`;
            if (cacheMemo.has(key)) return cacheMemo.get(key)!;
            let doc: { relPath: string; data: FileInfo[] } | null = null;
            try {
                doc = await readCache(serial, rel, 'cover');
            } catch {
                doc = null;
            }
            cacheMemo.set(key, doc);
            return doc;
        };

        const rawCoverUrl = (input.coverUrl ?? '').trim();
        const rowsBySerial = new Map<string, GrabRow[]>();
        const seenWriteKey = new Set<string>();
        const pushPlan = (serial: string, row: GrabRow) => {
            const sKey = serial.toUpperCase();
            const wKey = `${sKey}|${relOfPath(row.writeRel).toLowerCase()}`;
            if (seenWriteKey.has(wKey)) return;
            seenWriteKey.add(wKey);
            const list = rowsBySerial.get(serial) ?? [];
            list.push(row);
            rowsBySerial.set(serial, list);
        };

        for (const cand of candidates) {
            const parentRel = dirOf(cand.relPath);
            const parentDoc = await loadDoc(cand.serial, parentRel);

            if (cand.kind === 'work') {
                const relLower = cand.relPath.toLowerCase();
                const coverEntry = parentDoc?.data.find((it) => {
                    if (it.type !== 'work' && it.type !== 'image') return false;
                    const atDir = relOfPath(it.dir || parentDoc.relPath || '');
                    return atDir.toLowerCase() === relLower;
                });

                if (coverEntry) {
                    const atDir = relOfPath(coverEntry.dir || parentDoc!.relPath || '');
                    const coverRel = joinRel(atDir, diskNameOf(coverEntry));
                    let prov: CoverProvenanceRecord | null = null;
                    try {
                        prov = getProv(cand.serial, coverRel);
                    } catch {
                        prov = null;
                    }
                    if (isFrameCoverMatch(prov, coverEntry)) {
                        pushPlan(
                            cand.serial,
                            buildRow({ kind: 'cover', writeRel: coverRel, name: coverEntry.name }, workKey, input.providerId, rawCoverUrl),
                        );
                    }
                    continue;
                }

                const folderEntry = parentDoc?.data.find((it) => {
                    if (it.type !== 'folder') return false;
                    const atDir = relOfPath(it.dir || parentDoc.relPath || '');
                    return joinRel(atDir, diskNameOf(it)).toLowerCase() === relLower;
                });
                if (!folderEntry) {
                    // 兜底：若封面以未收敛的 image 条目留在目录自身缓存里，仍按来源账精确判定
                    const childDoc = await loadDoc(cand.serial, cand.relPath);
                    const selfImg = childDoc?.data.find((it) => it.type === 'image');
                    if (selfImg) {
                        const atDir = relOfPath(selfImg.dir || childDoc!.relPath || cand.relPath);
                        const coverRel = joinRel(atDir, diskNameOf(selfImg));
                        let prov: CoverProvenanceRecord | null = null;
                        try {
                            prov = getProv(cand.serial, coverRel);
                        } catch {
                            prov = null;
                        }
                        if (isFrameCoverMatch(prov, selfImg)) {
                            pushPlan(
                                cand.serial,
                                buildRow({ kind: 'cover', writeRel: coverRel, name: selfImg.name }, workKey, input.providerId, rawCoverUrl),
                            );
                        }
                    }
                    continue;
                }

                const folderName = diskNameOf(folderEntry);
                if (!folderEntry.sig) {
                    const childDoc = await loadDoc(cand.serial, cand.relPath);
                    if (childDoc?.data?.some((c) => c.type === 'folder')) continue;
                    if (parseTitle(folderName).id !== workKey) continue;
                    pushPlan(
                        cand.serial,
                        buildRow(
                            { kind: 'dir', writeRel: joinRel(cand.relPath, `${folderName}.jpg`), name: folderName },
                            workKey,
                            input.providerId,
                            rawCoverUrl,
                        ),
                    );
                    continue;
                }

                for (const coverFile of DIR_COVER_FILES) {
                    const coverRel = joinRel(cand.relPath, coverFile);
                    let prov: CoverProvenanceRecord | null = null;
                    try {
                        prov = getProv(cand.serial, coverRel);
                    } catch {
                        prov = null;
                    }
                    if (isFrameCoverMatch(prov, folderEntry)) {
                        pushPlan(
                            cand.serial,
                            buildRow({ kind: 'cover', writeRel: coverRel, name: folderName }, workKey, input.providerId, rawCoverUrl),
                        );
                        break;
                    }
                }
                continue;
            }

            // bare-file：无封面裸视频，沿用「补封面」规则（影片目录内不重复套娃建夹）
            const layerDir = parentRel;
            const hasSiblingCover = Boolean(
                parentDoc?.data.some((it) => {
                    if (it.type !== 'work' && it.type !== 'image') return false;
                    const atDir = relOfPath(it.dir || parentDoc.relPath || '');
                    return parseTitle(it.name).id === workKey || parseTitle(baseOf(atDir)).id === workKey;
                }),
            );
            if (hasSiblingCover) continue;

            const layerBase = baseOf(layerDir);
            if (layerDir && parseTitle(layerBase).id === workKey) {
                const grandDoc = await loadDoc(cand.serial, dirOf(layerDir));
                const layerLower = layerDir.toLowerCase();
                const alreadyFacedInParent = Boolean(
                    grandDoc?.data.some((it) => {
                        const atDir = relOfPath(it.dir || grandDoc.relPath || '');
                        if (it.type === 'work' || it.type === 'image') {
                            return atDir.toLowerCase() === layerLower;
                        }
                        if (it.type === 'folder' && it.sig) {
                            return joinRel(atDir, diskNameOf(it)).toLowerCase() === layerLower;
                        }
                        return false;
                    }),
                );
                if (alreadyFacedInParent) continue;
                pushPlan(
                    cand.serial,
                    buildRow(
                        { kind: 'dir', writeRel: joinRel(layerDir, `${layerBase}.jpg`), name: layerBase },
                        workKey,
                        input.providerId,
                        rawCoverUrl,
                    ),
                );
                continue;
            }

            const siblingVideos = (parentDoc?.data ?? []).filter((it) => {
                if (it.type !== 'video') return false;
                return parseTitle(it.name).id === workKey;
            });
            if (siblingVideos.length) {
                for (const v of siblingVideos) {
                    const atDir = relOfPath(v.dir || parentDoc?.relPath || layerDir);
                    const srcRel = joinRel(atDir, diskNameOf(v));
                    pushPlan(
                        cand.serial,
                        buildRow(
                            { kind: 'file', writeRel: joinRel(atDir, `${v.name}.jpg`), srcRel, name: v.name },
                            workKey,
                            input.providerId,
                            rawCoverUrl,
                        ),
                    );
                }
            } else if (cand.fallbackTarget?.srcRel) {
                const srcRel = relOfPath(cand.fallbackTarget.srcRel);
                const writeRel = joinRel(dirOf(srcRel), `${cand.fallbackTarget.name}.jpg`);
                pushPlan(
                    cand.serial,
                    buildRow(
                        { kind: 'file', writeRel, srcRel, name: cand.fallbackTarget.name },
                        workKey,
                        input.providerId,
                        rawCoverUrl,
                    ),
                );
            }
        }

        if (!rowsBySerial.size) return { action: 'skipped' };

        // ── ② 下载前检查 URL / 并发写任务 / 盘在线状态（杜绝无谓 CDN 请求）──
        if (!isUsableCoverUrl(rawCoverUrl)) {
            return {
                action: 'failed',
                failedCount: rowsBySerial.size,
                message: '无可用封面链接，未能替换或补全封面',
            };
        }
        if (hasActiveWriteJob()) {
            return {
                action: 'failed',
                failedCount: rowsBySerial.size,
                message: '已有写入任务进行中，暂未替换或补全封面',
            };
        }

        const onlinePlans: Array<{ serial: string; drive: DriveInfo; rows: GrabRow[] }> = [];
        let offlineCount = 0;
        for (const [serial, rows] of rowsBySerial.entries()) {
            const drive = await lookupDrive(serial).catch(() => null);
            if (!drive) {
                offlineCount += 1;
                continue;
            }
            onlinePlans.push({ serial, drive, rows });
        }

        if (!onlinePlans.length) {
            return {
                action: 'offline',
                offlineCount,
                message: '对应硬盘不在线，暂未替换或补全封面',
            };
        }

        // ── ③ 只在确定要写盘且盘在线时下载并校验一次封面 ──
        const referer = input.providerOrigin
            ? `${input.providerOrigin.replace(/\/+$/, '')}/`
            : undefined;
        let check: CoverCheck;
        try {
            check = await fetchCover(rawCoverUrl, input.getSignal(), referer);
        } catch (e) {
            if (e instanceof CancelledError || input.getSignal().aborted) {
                return { action: 'cancelled', message: '封面下载已中断' };
            }
            const msg = e instanceof Error ? e.message : String(e);
            return { action: 'failed', failedCount: onlinePlans.length, message: `封面下载失败：${msg}` };
        }
        if (!check.ok || !check.jpg) {
            return {
                action: 'failed',
                failedCount: onlinePlans.length,
                message: `封面不可用：${check.why || '下载失败'}`,
            };
        }

        // ── ④ 走 apply.ts 同一条写盘管道 ──
        let replacedCount = 0;
        let filledCount = 0;
        let failedCount = 0;
        const failNotes: string[] = [];

        for (const plan of onlinePlans) {
            const res = await applyRows({
                serial: plan.serial,
                root: plan.drive.root,
                drive: plan.drive.drive,
                rows: plan.rows,
                jpg: check.jpg,
                dataDir: deps.dataDir,
                scanAndCache: deps.scanAndCache,
                refreshCoverRendition: deps.refreshCoverRendition,
                upsertWork: false,
                cancelled: () => input.getSignal().aborted,
            });
            for (const item of res.results) {
                if (item.ok) {
                    if (item.overwrite) replacedCount += 1;
                    else filledCount += 1;
                } else {
                    failedCount += 1;
                    if (item.message) failNotes.push(item.message);
                }
            }
        }

        const notes: string[] = [];
        if (replacedCount > 0) notes.push(`已替换抽帧封面${replacedCount > 1 ? `（${replacedCount} 处）` : ''}`);
        if (filledCount > 0) notes.push(`已补全封面${filledCount > 1 ? `（${filledCount} 处）` : ''}`);
        if (offlineCount > 0) notes.push(`${offlineCount} 块盘不在线未处理`);
        if (failedCount > 0) notes.push(`${failedCount} 处写入失败${failNotes[0] ? `：${failNotes[0]}` : ''}`);

        const action: CoverSyncAction =
            replacedCount > 0
                ? 'replaced'
                : filledCount > 0
                  ? 'filled'
                  : failedCount > 0
                    ? 'failed'
                    : offlineCount > 0
                      ? 'offline'
                      : 'skipped';

        return {
            action,
            ...(notes.length ? { message: notes.join('；') } : {}),
            replacedCount,
            filledCount,
            offlineCount,
            failedCount,
        };
    };
}
