/**
 * 管理助手 · 写盘（apply，原 Phase 2B）
 * ===========================================================================
 * 抓取（grab）只拿地址不落盘；这里把「命中的封面 / 演员头像」真正写进移动硬盘。
 * 输入是一个已完成 job 的结果行（可选 picks 白名单），输出是**按"一份资产"分组**的
 * 写盘结果（同样活在 job 里）。
 *
 * 行为定义（2026-09-25 用户明确，**取代**早期"只写封面、不搬动"的决策）：
 *
 *   - **文件形态**（裸视频散在某一层）：以番号建一个**同名文件夹**，把这一部的**全部分卷**
 *     rename 进去，封面写成 `<番号>/<番号>.jpg`（与文件夹同名 —— 用户 2026-09-25 拍板）。
 *   - **目录形态**（一部片已经在一个文件夹里）：什么都不搬，只补 `<目录名>.jpg`。
 *   - **换封面形态**（`kind:'cover'`）：目标是**用户已有的那个封面文件**，直接**覆盖**它
 *     —— 破坏性，所以**写入前必须先备份**。
 *   - **人物形态**（`kind:'person'`，2026-11-27 Stage 3 新增）：目标是 `<演员目录>/avatar.jpg`，
 *     同样是覆盖既有脸 ⇒ 必须先备份；写完把该目录的 `folderRole` 自然变成 `person`
 *     （`classifyDirCoverName('avatar.jpg')` 就是 person），并在 `library.sqlite` 里绑定演员。
 *
 * ⚠️ 四条形态走的是**同一条**写盘管道：同一个原子写、同一个备份目录
 * （`assistant/cover-backup/<serial>/`）、同一份日志、同一套缓存失效与收藏夹同步。
 * 原来 `avatarApply.ts` 自己维护 `backups/<serial>/` + 自己的 8 并发下载循环，
 * 那就是"第二条链路"，它和主链路的口径迟早会漂。
 *
 * 硬约束：
 *
 *  1. **搬迁只用 rename**。源和目标都在同一块盘上，同卷 rename 是瞬时的、不复制数据 ——
 *     遵守"少碰移动硬盘"第一原则。冲突一律**跳过并记录**，不覆盖、不删除、不中断整批。
 *
 *  2. **下载走 Chromium 网络栈**（`coverImage.getVerifiedCover`）：cf_clearance 与
 *     IP+UA+TLS 三绑定，不能拿 URL 出去给 Node fetch。
 *
 *  3. **转真 JPEG**。站点给的"jpg"实际常是 WebP/PNG 改后缀；直接落盘会让缩略图链路
 *     解不开 ⇒ 空白卡片。
 *
 *  4. **⚠️ 先拿到封面，再动盘**（2026-11-10）：任何一步失败 ⇒ **盘上一个字节都不动**
 *     （本次新建的空文件夹也会收掉）。
 *
 *  5. **写完必须失效目录缓存**（否则 UI 永远是旧脸）。
 */
import * as fsasync from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { atomicWrite } from '../../../utils/fileAtomic';
import { findDriveBySerial } from '../../../utils/driveIdentity';
import { findCache, removeCache } from '../../repos/cacheRepo';
import type { OpenMode } from '../../repos/cacheRepo';
import { patchItemByLocation } from '../../repos/playlistStore';
import { enqueue, CancelledError } from '../browser/queue';
import { cardKeyOf } from '../lib/cardKey';
import { isSafeSubRelPath } from '../lib/textNormalize';
import { getVerifiedCover, toJpeg } from '../lib/coverImage';
import type { CoverCheck } from '../lib/coverImage';
import { framePath } from './frame';
import { bindActorAvatar } from './actorMatch';
import { upsertWorkAndActors, markScrapeTombstone, saveCoverProvenance } from '../../repos/libraryRepo';
import type { SaveCoverProvenanceInput } from '../../repos/libraryRepo';
import type { CoverSource, GrabRow } from './grab';
import type { Job } from '../stores/jobs';
import { bumpProgress, finishJob, pushRow } from '../stores/jobs';

/** 一行写盘结果（= 一份资产 / 一个分组）。ok = 真的写进盘了（rename 完成才算） */
export interface ApplyRow {
    /** 写入位置（盘内相对路径） */
    writeRel: string;
    ok: boolean;
    message: string;
    /**
     * 只对 `kind:'person'` 有值：被写入的那个**演员目录**（盘内相对路径）。
     * 「批量换头像」面板是按 `relDir` 把结果贴回界面行的（它发出去的也是 relDir），
     * 少了这一项，那一批行会全部匹配不上 ⇒ 界面一个都不变绿（静默无反馈）。
     */
    relDir?: string;
}

/**
 * 整理策略（设计 §5.2 L4：把落盘动作显式收口成配置）。
 *
 * 当前阶段全按主人的个人整理规则开启；未来若要切到"通用影视"口径，
 * 只改这份配置的来源，不动主流程。
 */
export interface OrganizePolicy {
    /** 裸视频是否建 `<番号>/` 文件夹并搬进去 */
    wrapFolder: boolean;
    /** 搬迁时把视频主名的英文转大写（`a1b1.mp4 → A1B1.mp4`，扩展名不动） */
    uppercaseBasename: boolean;
    /** 封面命名：与文件夹同名（`<番号>/<番号>.jpg`） */
    coverNaming: 'match-folder';
}

export const DEFAULT_ORGANIZE_POLICY: OrganizePolicy = {
    wrapFolder: true,
    uppercaseBasename: true,
    coverNaming: 'match-folder',
};

/** 头像批量写入的一项（原 `avatarApply.ts` 的 `AvatarApplyItem`） */
export interface AvatarWriteItem {
    relDir: string;
    avatarUrl: string;
    /** 演员名（写库绑定用；缺省取目录末段） */
    name?: string;
}

/** 一部片 / 一个目录 / 一位演员的写盘动作 */
interface ApplyGroup {
    /** 分组键：`file|层目录|番号` / `dir|写入路径` / `person|写入路径` */
    key: string;
    kind: 'file' | 'dir' | 'person';
    /** 番号（墓碑缓存要用）；person 组为空串 */
    query: string;
    /** 封面最终位置（盘内相对路径） */
    coverWriteRel: string;
    /** 文件形态 = 分卷所在的层；目录/人物形态 = 目标目录自己 */
    layerDir: string;
    /** 文件形态 = 番号文件夹（盘内相对路径）；其它形态 = '' */
    folderRel: string;
    /** 要搬进番号文件夹的源视频（盘内相对路径，含扩展名） */
    srcRels: string[];
    /** 字节来源（站点 URL 或本地抽帧缓存文件） */
    source: CoverSource;
    /**
     * `true` = 覆盖**用户已有的那个文件**（换封面 / 演员头像）⇒ 写入前必须先备份。
     * `false` = 写的是**新文件** `<目录名>.jpg` ⇒ 无破坏、不备份。
     */
    overwrite: boolean;
    /** 作品标识（有它才会补资料；换封面/抽帧行没有 —— 位置从缓存派生，与它无关） */
    workKey?: string;
    /** 资料最后来自哪个站（`works.meta_source`） */
    metaSource?: string;
    /** 演员名（person 组） */
    personName?: string;
}

/** 盘内相对路径拼接 */
function joinRel(parent: string, name: string): string {
    return parent ? `${parent}/${name}` : name;
}

/** 取路径的最后一段 */
function baseOf(rel: string): string {
    const i = rel.lastIndexOf('/');
    return i === -1 ? rel : rel.slice(i + 1);
}

function dirOf(rel: string): string {
    const i = rel.lastIndexOf('/');
    return i === -1 ? '' : rel.slice(0, i);
}

/** 目录在不在。只用来判断"这个空文件夹是不是本次新建的"，不读内容、不递归 */
async function exists(abs: string): Promise<boolean> {
    try { await fsasync.access(abs); return true; } catch { return false; }
}

/**
 * 把命中行折成"一份资产"分组。分卷（`AAA-123-A`/`TST-014-01…08`）在 scan/parse 阶段
 * 就归一到同一番号了，这里按 `(所在层, 番号)` 再收拢一次：同一部的所有分卷
 * 进同一个文件夹、共用一张封面 —— 用户 2026-09-25 的要求。
 *
 * 形态判定用 `GrabRow.kind`（scan 透传），**不靠 writeRel 的文件名猜**。
 * `export` 仅为探针可测（`docs/probes/faces/verify.mjs`）—— 纯函数、只依赖入参。
 */
export function buildGroups(
    rows: GrabRow[],
    policy: OrganizePolicy = DEFAULT_ORGANIZE_POLICY,
): ApplyGroup[] {
    const groups = new Map<string, ApplyGroup>();
    for (const r of rows) {
        // 门槛只有一条：这一行真的抓到了东西，且字节来源明确
        if (r.status !== 'ok' || !r.source) continue;

        if (r.kind === 'dir' || r.kind === 'cover' || r.kind === 'person') {
            // 三者都是「**只写一个文件、不搬任何东西**」，区别只在写哪、有没有破坏：
            //   · dir    → 写**新文件** `<目录名>.jpg`（旧文件一个不动）
            //   · cover  → **覆盖**用户已有的那个封面文件 ⇒ 必须先备份
            //   · person → **覆盖** `<演员目录>/avatar.jpg` ⇒ 必须先备份
            //
            // ⚠️ 分组键必须带 `writeRel`，**不能只用 layerDir**：同一层可能有多个待写目标
            //（`演员A/` 下同时有 `TST-001/`、`TST-002/`…）。原版用 `dir|layerDir` 作键，
            // 后面同层的会被 `groups.has()` 吞掉、**静默丢失**。这里一并修掉。
            const overwrite = r.kind !== 'dir';
            const kind: ApplyGroup['kind'] = r.kind === 'person' ? 'person' : 'dir';
            const key = cardKeyOf({ kind: r.kind, writeRel: r.writeRel });
            if (!groups.has(key)) {
                groups.set(key, {
                    key, kind, query: r.query, coverWriteRel: r.writeRel,
                    layerDir: dirOf(r.writeRel), folderRel: '', srcRels: [],
                    source: r.source, overwrite,
                    workKey: r.workKey, metaSource: r.hitSite ?? undefined,
                    personName: kind === 'person' ? (r.name || baseOf(dirOf(r.writeRel))) : undefined,
                });
            }
            continue;
        }

        // 文件形态：同层同番号的所有分卷 → 一个番号文件夹，封面与文件夹同名
        const layerDir = dirOf(r.writeRel);
        const key = cardKeyOf({ kind: 'file', writeRel: r.writeRel, query: r.query });
        const folderRel = joinRel(layerDir, r.query);
        let g = groups.get(key);
        if (!g) {
            g = {
                key, kind: 'file', query: r.query,
                coverWriteRel: policy.wrapFolder
                    ? joinRel(folderRel, `${r.query}.jpg`)
                    : r.writeRel,
                layerDir,
                folderRel: policy.wrapFolder ? folderRel : layerDir,
                srcRels: [],
                source: r.source,
                overwrite: false,
                workKey: r.workKey,
                metaSource: r.hitSite ?? undefined,
            };
            groups.set(key, g);
        }
        if (r.srcRel && !g.srcRels.includes(r.srcRel)) g.srcRels.push(r.srcRel);
    }
    return [...groups.values()];
}

/**
 * 组的字节来源：站点行读网络（走统一判据），抽帧行读系统盘缓存文件（**不出网**）。
 *
 * 形状与 `getVerifiedCover` 的返回值一致（`CoverCheck`），让 `runApply` 只保留一个分支点：
 * 走到这里之后，站点封面与抽帧封面完全同路（备份 / 原子写 / 搬迁 / 日志都不分叉）。
 */
async function coverBytesOf(
    g: ApplyGroup,
    dataDir: string,
    serial: string,
    signal: AbortSignal,
): Promise<CoverCheck> {
    if (g.source.kind === 'frame') return localCover(dataDir, serial, g.source.frameFile);
    return getVerifiedCover(g.source.url, signal, enqueue);
}

/**
 * 帧行的字节来源：读系统盘缓存文件，**不出网**。
 * `urlBad` 恒 false：没有 URL 可怪，缓存没了就让用户重抽一次。
 */
async function localCover(dataDir: string, serial: string, file: string): Promise<CoverCheck> {
    let raw: Buffer;
    try {
        raw = await fsasync.readFile(framePath(dataDir, serial, file));
    } catch {
        return { ok: false, jpg: null, urlBad: false, why: '抽帧缓存不在了，重抽一次' };
    }
    if (!raw.length) return { ok: false, jpg: null, urlBad: false, why: '抽帧缓存是空文件' };
    const jpg = await toJpeg(raw);
    if (!jpg) return { ok: false, jpg: null, urlBad: false, why: '抽帧图解不出来' };
    return { ok: true, jpg, urlBad: false, why: '' };
}

export type CoverRenditionRefresher = (
    serial: string,
    targetDir: string,
    coverWriteRel: string,
    absPath: string,
) => Promise<boolean>;

export interface ApplyVerifiedCoverResultItem {
    writeRel: string;
    kind: 'file' | 'dir' | 'person';
    overwrite: boolean;
    ok: boolean;
    message: string;
}

export interface ApplyVerifiedCoverInput {
    serial: string;
    root: string;
    drive: string;
    rows: GrabRow[];
    jpg: Buffer;
    dataDir: string;
    scanAndCache?: (
        serial: string, drive: string, relPath: string, mode: OpenMode, opts?: { lazyRenditions?: boolean },
    ) => Promise<unknown>;
    refreshCoverRendition?: CoverRenditionRefresher;
    policy?: OrganizePolicy;
    upsertWork?: boolean;
    saveProvenance?: (input: SaveCoverProvenanceInput) => Promise<void>;
    cancelled?: () => boolean;
}

interface WriteGroupOutcome {
    ok: boolean;
    why: string;
    notes: string[];
    targetDir: string | null;
    absPath: string | null;
}

/**
 * 把已经验证好的封面 JPEG 真正写入盘（备份 → 原子写 → 搬分卷 → 写来源账 → 失效缓存 → 写日志）。
 * `runApply` 与 `metadata-http` 按需换封面/补封面共用这一个函数，避免分叉出第二条写盘链路。
 */
async function writeCoverGroup(
    g: ApplyGroup,
    jpg: Buffer,
    ctx: {
        root: string;
        serial: string;
        dataDir: string;
        policy: OrganizePolicy;
        hasScanAndCache: boolean;
        upsertWork: boolean;
        saveProvenance: (input: SaveCoverProvenanceInput) => Promise<void>;
        cancelled?: () => boolean;
        initialNotes?: string[];
    },
): Promise<WriteGroupOutcome> {
    const notes: string[] = ctx.initialNotes ? [...ctx.initialNotes] : [];

    // ── ② 覆盖前备份（换封面 / 演员头像）──────────────────────────────
    // 备份落系统盘数据目录；备份失败 ⇒ 放弃覆盖，不在没有退路时覆盖用户文件。
    if (g.overwrite) {
        const b = await backupCover(ctx.root, g.coverWriteRel, ctx.dataDir, ctx.serial);
        if (!b.ok) {
            return {
                ok: false,
                why: '原图备份失败，这条没写（你的文件没被动过）',
                notes,
                targetDir: null,
                absPath: null,
            };
        }
        if (b.file) notes.push(`原图已备份：${b.file}`);
        notes.push(g.kind === 'person' ? '覆盖演员头像（已备份到数据目录）' : '覆盖原封面（已备份到数据目录）');
    } else {
        notes.push(g.kind === 'dir' ? '已有文件夹，只补封面' : '新建番号文件夹');
    }

    // ── ③ 落盘：目标目录内 tmp → rename 原子写 ──────────────────────────
    // 只在「本次新建」时记下 createdFolder，写失败时收掉空文件夹（非递归 rmdir）。
    const abs = `${ctx.root}${g.coverWriteRel}`;
    const absDir = path.dirname(abs);
    const tmp = path.join(absDir, `.cover-${process.pid}-${Date.now()}.tmp`);
    let createdFolder = false;
    let ok = false;
    let why = '';
    try {
        createdFolder = g.kind === 'file' && !(await exists(absDir));
        await atomicWrite(abs, jpg, { tmpPath: tmp });
        ok = true;
    } catch (e) {
        why = e instanceof Error ? e.message : String(e);
    }
    if (!ok) {
        if (createdFolder) await fsasync.rmdir(absDir).catch(() => {});
        return { ok: false, why, notes, targetDir: null, absPath: null };
    }

    // ── ④ 搬分卷（只文件形态；同卷 rename，瞬时、不复制数据）────────────
    if (g.kind === 'file' && ctx.policy.wrapFolder) {
        let moved = 0;
        for (const src of g.srcRels) {
            if (ctx.cancelled?.()) break;
            const base = baseOf(src);
            const dot = base.lastIndexOf('.');
            const stem = dot === -1 ? base : base.slice(0, dot);
            const extPart = dot === -1 ? '' : base.slice(dot);
            const newName = `${ctx.policy.uppercaseBasename ? stem.replace(/[a-z]/g, c => c.toUpperCase()) : stem}${extPart}`;
            try {
                await fsasync.rename(`${ctx.root}${src}`, `${ctx.root}${g.folderRel}/${newName}`);
                moved += 1;
            } catch (e) {
                notes.push(`${base} 没搬（${e instanceof Error ? e.message : e}）`);
            }
        }
        notes.unshift(`搬入 ${moved}/${g.srcRels.length} 个分卷`);
    }

    // ── ⑤ 领域库同步（头像 / 补资料 / 封面来源账）──────────────────────
    if (g.kind === 'person') {
        notes.push(...await bindPerson(g, jpg));
    } else {
        if (ctx.upsertWork && g.workKey) {
            try {
                await upsertWorkAndActors(
                    { workKey: g.workKey, metaSource: g.metaSource ?? '', markMetaComplete: false },
                );
            } catch (e) {
                notes.push(`库里补资料失败：${e instanceof Error ? e.message : e}`);
            }
        }
        const sourceTag = g.source.kind === 'frame' ? 'frame' : 'remote';
        try {
            const writtenStat = await fsasync.stat(abs).catch(() => null);
            await ctx.saveProvenance({
                serial: ctx.serial,
                relPath: g.coverWriteRel,
                workKey: g.workKey || g.query || null,
                source: sourceTag,
                sourceSite: g.metaSource ?? null,
                fileSize: writtenStat?.size ?? jpg.length,
                fileMtime: writtenStat?.mtimeMs ?? null,
            });
            notes.push(sourceTag === 'frame' ? '封面来源：抽帧' : '封面来源：站点');
        } catch (e) {
            notes.push(`记录封面来源失败：${e instanceof Error ? e.message : e}`);
        }
    }

    // ── ⑥ 失效目录缓存（帧缓存只在真正落盘后回收）──────────────────────
    if (g.source.kind === 'frame') {
        fsasync.unlink(framePath(ctx.dataDir, ctx.serial, g.source.frameFile)).catch(() => {});
    }
    const targetDir = g.kind === 'file' ? g.layerDir : dirOf(g.layerDir);
    if (g.kind === 'dir') {
        removeCache(ctx.serial, g.layerDir, 'cover').catch(() => {});
    }
    if (!ctx.hasScanAndCache) {
        removeCache(ctx.serial, g.layerDir, 'cover').catch(() => {});
        if (g.kind !== 'file') removeCache(ctx.serial, targetDir, 'cover').catch(() => {});
    }
    appendLog(ctx.dataDir, `${new Date().toISOString()}\t${ctx.serial}\t${g.coverWriteRel}\tok\t${notes.join('；')}`);
    return { ok: true, why: '', notes, targetDir, absPath: abs };
}

/**
 * 供片库抓取复用同一条写盘管道：字节已下载并校验成真 JPEG，跳过重复出网与 job 生命周期控制。
 */
export async function applyVerifiedCoverRows(
    input: ApplyVerifiedCoverInput,
): Promise<{ written: number; failed: number; results: ApplyVerifiedCoverResultItem[] }> {
    const root = input.root.endsWith('/') || input.root.endsWith('\\') ? input.root : `${input.root}/`;
    const policy = input.policy ?? DEFAULT_ORGANIZE_POLICY;
    const saveProv = input.saveProvenance ?? saveCoverProvenance;
    const groups = buildGroups(input.rows, policy);
    const results: ApplyVerifiedCoverResultItem[] = [];
    const okEntries: Array<{ g: ApplyGroup; targetDir: string; absPath: string }> = [];
    const affectedDirs = new Set<string>();
    let written = 0;
    let failed = 0;

    for (const g of groups) {
        if (!isSafeSubRelPath(g.coverWriteRel)) {
            const why = '目标路径不合法（包含越界或空路径）';
            appendLog(input.dataDir, `${new Date().toISOString()}\t${input.serial}\t${g.coverWriteRel}\tfail\t${why}\t`);
            results.push({ writeRel: g.coverWriteRel, kind: g.kind, overwrite: g.overwrite, ok: false, message: why });
            failed += 1;
            continue;
        }
        const out = await writeCoverGroup(g, input.jpg, {
            root,
            serial: input.serial,
            dataDir: input.dataDir,
            policy,
            hasScanAndCache: Boolean(input.scanAndCache),
            upsertWork: input.upsertWork === true,
            saveProvenance: saveProv,
            cancelled: input.cancelled,
        });
        if (!out.ok) {
            appendLog(
                input.dataDir,
                `${new Date().toISOString()}\t${input.serial}\t${g.coverWriteRel}\tfail\t${out.why}\t${out.notes.join('；')}`,
            );
            results.push({
                writeRel: g.coverWriteRel,
                kind: g.kind,
                overwrite: g.overwrite,
                ok: false,
                message: `${out.notes.join('；')}；没写成：${out.why}`,
            });
            failed += 1;
            continue;
        }
        written += 1;
        if (out.targetDir !== null) affectedDirs.add(out.targetDir);
        if (out.targetDir !== null && out.absPath) {
            okEntries.push({ g, targetDir: out.targetDir, absPath: out.absPath });
        }
        results.push({
            writeRel: g.coverWriteRel,
            kind: g.kind,
            overwrite: g.overwrite,
            ok: true,
            message: out.notes.join('；'),
        });
    }

    if (input.scanAndCache && affectedDirs.size) {
        for (const dir of affectedDirs) {
            try {
                await input.scanAndCache(input.serial, input.drive, dir, 'cover', { lazyRenditions: true });
            } catch (e) {
                console.error('[apply] 写入后重建缓存失败:', dir, e);
            }
        }
    }

    if (input.refreshCoverRendition && okEntries.length) {
        for (const entry of okEntries) {
            if (entry.g.kind === 'person') continue;
            try {
                await input.refreshCoverRendition(input.serial, entry.targetDir, entry.g.coverWriteRel, entry.absPath);
            } catch (e) {
                console.error('[apply] 刷新单张封面缩略图失败:', entry.g.coverWriteRel, e);
            }
        }
    }

    try {
        await syncPlaylistsAfterApply(
            input.dataDir,
            input.serial,
            okEntries.filter((e) => e.g.kind !== 'person').map((e) => e.g),
            (s, r, m) => findCache(s, r, m),
        );
    } catch (e) {
        console.error('[apply] 同步收藏夹失败:', e);
    }

    return { written, failed, results };
}

/**
 * 跑写盘任务。`rows` 必须来自 grab / frame 结果里 `status==='ok'` 且带 `source` 的行
 * （调用方过滤，见 index.ts）；`picks` 是前端确认弹窗勾选的 writeRel 白名单（不传 = 全写）。
 */
export async function runApply(
    serial: string,
    rows: GrabRow[],
    job: Job<ApplyRow>,
    dataDir: string,
    picks?: string[],
    scanAndCache?: (
        serial: string, drive: string, relPath: string, mode: OpenMode, opts?: { lazyRenditions?: boolean },
    ) => Promise<unknown>,
    policy: OrganizePolicy = DEFAULT_ORGANIZE_POLICY,
): Promise<void> {
    // 盘必须在线：写盘的路径从「卷序列号 → 当前盘符」现场反查。
    // 盘符不是身份、序列号才是 —— 拿缓存里冻过的盘符写盘等于往别的盘上写。
    const drive = await findDriveBySerial(serial);
    if (!drive) {
        finishJob(job, 'error', '这块盘现在不在线，插上盘再写入');
        return;
    }
    const root = drive.root.endsWith('/') || drive.root.endsWith('\\') ? drive.root : `${drive.root}/`;

    const picked = picks?.length ? rows.filter(r => picks.includes(r.writeRel)) : rows;
    const groups = buildGroups(picked, policy);
    bumpProgress(job, { total: groups.length });
    if (!groups.length) {
        finishJob(job, 'done', '没有可写入的项');
        return;
    }

    let written = 0;
    const affectedDirs = new Set<string>();
    /** 只有真正写成了的组才能进「同步收藏夹」——失败的组盘上什么都没变 */
    const okGroups: ApplyGroup[] = [];

    /** 一条失败的统一记账口：三个失败分支不许各写一遍 */
    const fail = (g: ApplyGroup, why: string, notes: string[], urlBad: boolean) => {
        appendLog(dataDir, `${new Date().toISOString()}\t${serial}\t${g.coverWriteRel}\tfail\t${why}\t${notes.join('；')}`);
        // URL 永久坏 → 命中缓存立墓碑，下次抓取重新真抓
        if (urlBad && g.query) {
            markScrapeTombstone(g.query, 'cover').catch(() => { /* 库没就绪就算了 */ });
        }
        pushRow(job, {
            writeRel: g.coverWriteRel, ok: false,
            message: `${notes.join('；')}；没写成：${why}`,
            relDir: g.kind === 'person' ? g.layerDir : undefined,
        });
        bumpProgress(job, { processed: job.progress.processed + 1, current: '' });
    };

    /**
     * 待写队列（**不是**索引游标）：暂停现在会中断在飞下载 ⇒ 被打断的那一组要放回队首
     * （2026-11-23 暂停语义反转，见 `jobs.pauseJob`）。
     *
     * 为什么放回是安全的：中断只可能发生在**取字节**那一步（`getVerifiedCover` 的下载/等槽），
     * 而这一步之前盘上一个字节都没动（顶部 §4）。写到一半的 fs 调用**不接 signal**，
     * 所以不可能停在"封面写了、视频没搬"的中间态 —— 那正是不能被打断的那一段。
     */
    const queued = [...groups];
    try {
        while (queued.length) {
            if (job.cancelled) break;
            await job.gate.wait();
            if (job.cancelled) break;
            const g = queued.shift()!;

            bumpProgress(job, { current: g.folderRel || g.layerDir });
            const notes: string[] = [];

            if (!isSafeSubRelPath(g.coverWriteRel)) {
                fail(g, '目标路径不合法（包含越界或空路径）', notes, false);
                continue;
            }

            // ── ① 判据先行：拿到能解码成 JPEG 的字节，**此刻盘上一个字节都没动** ──
            let cover: CoverCheck;
            try {
                cover = await coverBytesOf(g, dataDir, serial, job.controller.signal);
            } catch (e) {
                // 取消是控制流，不是"这一部写失败"
                if (e instanceof CancelledError) {
                    if (!job.cancelled) {
                        queued.unshift(g); // 暂停打断：这一组还没动盘，放回队首
                        continue;
                    }
                    break;
                }
                throw e;
            }
            if (!cover.ok) {
                fail(g, cover.why, notes, cover.urlBad);
                continue;
            }
            const jpg = cover.jpg!;

            const out = await writeCoverGroup(g, jpg, {
                root,
                serial,
                dataDir,
                policy,
                hasScanAndCache: Boolean(scanAndCache),
                upsertWork: true,
                saveProvenance: saveCoverProvenance,
                cancelled: () => job.cancelled,
                initialNotes: notes,
            });
            if (!out.ok) {
                fail(g, out.why, out.notes, false);
                continue;
            }
            written += 1;
            okGroups.push(g);
            if (out.targetDir !== null) affectedDirs.add(out.targetDir);

            pushRow(job, {
                writeRel: g.coverWriteRel,
                ok: true,
                message: out.notes.join('；'),
                relDir: g.kind === 'person' ? g.layerDir : undefined,
            });
            bumpProgress(job, { processed: job.progress.processed + 1, hits: written, current: '' });
        }

        if (scanAndCache && drive && affectedDirs.size) {
            for (const dir of affectedDirs) {
                try {
                    // 快速重建：封面已写好，其余未补的图交给后台补图队列（别在 apply 里同步抽整层）
                    await scanAndCache(serial, drive.drive, dir, 'cover', { lazyRenditions: true });
                } catch (e) {
                    console.error('[apply] 写入后重建缓存失败:', dir, e);
                }
            }
        }

        // ── ⑦ 主动同步收藏夹（只把**真写成了**的片交过去；头像与人无关，跳过） ──
        try {
            await syncPlaylistsAfterApply(
                dataDir, serial,
                okGroups.filter(g => g.kind !== 'person'),
                (s, r, m) => findCache(s, r, m),
            );
        } catch (e) {
            console.error('[apply] 同步收藏夹失败:', e);
        }

        const { processed, total } = job.progress;
        if (job.cancelled) {
            finishJob(job, 'cancelled', `已终止：写了 ${written} 组（处理到 ${processed}/${total}，剩 ${total - processed} 组没写）`);
        } else {
            const failed = processed - written;
            finishJob(job, 'done', `写入完成：成功 ${written}，失败 ${failed}`);
        }
    } catch (e) {
        finishJob(job, 'error', e instanceof Error ? e.message : String(e));
    }
}

/**
 * 人物形态写成功后：头像落 `bin.sqlite` + 在 `library.sqlite` 创建/绑定演员。
 *
 * 为什么两处都要：`avatar.jpg` 让**盘上**这个目录有脸（拔了库也认得出是演员目录）；
 * `avatar_sig` 让「演员」页在**离线**时也有图（以片推人的演员在盘上根本没有目录）。
 */
async function bindPerson(g: ApplyGroup, jpg: Buffer): Promise<string[]> {
    const notes: string[] = [];
    try {
        const { sig, actorId } = await bindActorAvatar(g.personName || '', jpg, {
            avatarUrl: g.source.kind === 'remote' ? g.source.url : undefined,
            source: 'disk',
        });
        if (sig) notes.push('头像已缓存（离线可见）');
        if (actorId) notes.push(`已绑定演员「${g.personName}」`);
    } catch (e) {
        notes.push(`绑定演员失败：${e instanceof Error ? e.message : e}`);
    }
    return notes;
}

/**
 * 助手写盘完成后，主动同步收藏夹（playlists.json）：
 * 1. 单视频被整理进同名文件夹（kind === 'file'）：将旧路径 (serial, layerDir, query)
 *    更新为新文件夹代言卡路径 (serial, folderRel, query)，type 升级为 'work'，并同步新 sig 与 files
 * 2. 换封面/补封面（kind === 'dir'）：同步最新封面 sig
 */
export async function syncPlaylistsAfterApply(
    dataDir: string,
    serial: string,
    groups: Array<{ kind: 'file' | 'dir' | 'person'; query: string; layerDir: string; folderRel: string }>,
    findCacheFn: (serial: string, relPath: string, mode: OpenMode) => Promise<any>,
): Promise<void> {
    for (const g of groups) {
        if (g.kind === 'file') {
            const cache = await findCacheFn(serial, g.layerDir, 'cover');
            const hit = cache?.data?.find((e: any) => e.name === g.query && (e.type === 'work' || e.type === 'image' || e.dir === g.folderRel));
            // 守卫：只有当真正确认生成了封面代言卡时，才触发条目迁移，避免任务失败时盲目改写
            if (hit && (hit.type === 'work' || hit.type === 'image' || hit.sig)) {
                await patchItemByLocation(dataDir, serial, g.layerDir, g.query, {
                    relPath: g.folderRel,
                    type: hit.type === 'work' ? 'work' : 'image',
                    sig: hit.sig,
                    files: Array.isArray(hit.files) ? hit.files : undefined,
                    size: typeof hit.size === 'number' ? hit.size : undefined,
                });
            }
        } else if (g.kind === 'dir') {
            const parentDir = dirOf(g.layerDir);
            const cache = await findCacheFn(serial, parentDir, 'cover');
            const hit = cache?.data?.find((e: any) => e.name === g.query || e.dir === g.layerDir);
            if (hit?.sig) {
                await patchItemByLocation(dataDir, serial, g.layerDir, g.query, {
                    sig: hit.sig,
                    files: Array.isArray(hit.files) ? hit.files : undefined,
                    size: typeof hit.size === 'number' ? hit.size : undefined,
                });
            }
        }
    }
}

/**
 * 覆盖前把原图备份到**系统盘**的数据目录（`~/.file-finder/assistant/cover-backup/<serial>/`）。
 *
 * 返回（调用方据此决定要不要继续）：
 *   - `{ ok: true }`  —— 已备份好；**或**源文件本来就不存在（没有可毁的东西）⇒ 可以继续写
 *   - `{ ok: true, file }` —— 已备份，`file` 是**数据目录内的相对路径**（写进 `apply.log`）
 *   - `{ ok: false }` —— 读取/写备份失败 ⇒ 调用方**必须放弃覆盖**
 *
 * 文件名 = `<时间戳>__<路径哈希>__<原文件名尾巴>`，**一层平铺**、不重建目录树：
 * 盘内相对路径可能很长，Windows 有 260 字符的路径上限。
 */
async function backupCover(
    root: string, rel: string, dataDir: string, serial: string,
): Promise<{ ok: boolean; file?: string }> {
    const abs = `${root}${rel}`;
    let buf: Buffer;
    try {
        buf = await fsasync.readFile(abs);
    } catch (e) {
        // ENOENT：这张脸已经不在盘上了（缓存过期 / 用户手动删过）。
        // 没有可备份的东西 = 没有可毁的东西 ⇒ 放行，让后面的写入照常走。
        return { ok: (e as NodeJS.ErrnoException)?.code === 'ENOENT' };
    }

    try {
        const dir = path.join(dataDir, 'assistant', 'cover-backup', serial);
        await fsasync.mkdir(dir, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const hash = crypto.createHash('sha1').update(rel).digest('hex').slice(0, 10);
        const tail = baseOf(rel).replace(/[\\/]/g, '_').slice(-48);
        const name = `${stamp}__${hash}__${tail}`;
        await fsasync.writeFile(path.join(dir, name), buf);
        return { ok: true, file: `assistant/cover-backup/${serial}/${name}` };
    } catch (e) {
        console.error('[assistant/apply] 备份原封面失败:', rel, e);
        return { ok: false };
    }
}

/** 追加 apply.log（数据目录里，不碰移动硬盘）。写日志失败只打控制台 —— 不能让它连累写盘结果 */
function appendLog(dataDir: string, line: string): void {
    fsasync.appendFile(path.join(dataDir, 'apply.log'), `${line}\n`, 'utf8').catch(e => {
        console.error('[assistant/apply] 写 apply.log 失败:', e);
    });
}

/**
 * 从 apply.log 收集这块盘上**写过的目录**（「深度重扫」用）。
 *
 * 新格式里封面一律是 `.../cover.jpg`，所以对每行取两级父目录：
 *   dir-form：dirOf = 影片目录自己；file-form：dirOf = 番号文件夹、dirOf² = 分卷原在的层。
 * 两个都收（去重）—— 多重建一个目录只是把缓存刷成盘上现状，无害。
 */
export async function readWrittenDirs(dataDir: string, serial: string): Promise<string[]> {
    let text = '';
    try {
        text = await fsasync.readFile(path.join(dataDir, 'apply.log'), 'utf8');
    } catch {
        return []; // 还没写入过任何东西
    }
    const dirs = new Set<string>();
    for (const line of text.split('\n')) {
        const f = line.split('\t');
        if (f.length < 3 || f[1] !== serial) continue;
        // 失败行也收（无害）：2026-11-10 起「先拿封面再动盘」，失败时盘上零改动，
        // 但日志里仍有这条路径；多重扫一个目录只是把缓存刷成盘上现状。
        const a = dirOf(f[2]);
        if (a) dirs.add(a);
        const b = dirOf(a);
        if (b) dirs.add(b);
    }
    return [...dirs];
}
