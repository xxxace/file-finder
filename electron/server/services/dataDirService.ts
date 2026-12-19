/**
 * 数据目录迁移：复制 → 切换运行时（config + 三个持久化 store）→ 写指针 → 清理旧目录。
 * 所有入口（含「恢复默认」）都走这一个实现；失败时把运行时切回原目录并重开 store，保证不重启可用。
 */
import path from 'node:path';
import type { Dirent } from 'node:fs';
import * as fsasync from 'node:fs/promises';
import config, { DATA_DIR_POINTER_FILE, DEFAULT_USER_BASE_PATH } from '../../config';
import { binStoreFailed, closeBinStore, initBinStore } from '../../utils/binStore';
import { atomicWrite } from '../../utils/fileAtomic';
import { closeLibraryDb, initLibraryDb } from '../repos/libraryDb';
import { closeCacheDb, initCacheDb } from '../repos/cacheRepo';
import { closeUncachedRepo, initUncachedRepo } from '../repos/uncachedFolderRepo';
import { clearEphemeralFolders } from './ephemeralFolder';
import {
    currentDataExclusiveOp,
    dataExclusiveLabel,
    endDataExclusive,
    listActiveJobs,
    tryBeginDataExclusive,
} from '../assistant/stores/jobs';

export interface MigrateDataDirOptions {
    /** 仅测试/调用方显式指定；默认取 config.userBasePath */
    currentDir?: string;
    /** 仅测试/调用方显式指定；默认取 DEFAULT_USER_BASE_PATH */
    defaultDir?: string;
    /** 仅测试/调用方显式指定；默认取 DATA_DIR_POINTER_FILE */
    pointerFile?: string;
}

export interface MigrateDataDirResult {
    targetDir: string;
    cleanupWarnings: number;
}

export class DataDirError extends Error {
    readonly status: number;
    readonly kind?: string;

    constructor(status: number, message: string, kind?: string) {
        super(message);
        this.status = status;
        this.kind = kind;
    }
}

function errMsg(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
}

function sameFsPath(a: string, b: string): boolean {
    const na = path.resolve(a);
    const nb = path.resolve(b);
    return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

function isNestedPath(parent: string, child: string): boolean {
    const p = process.platform === 'win32' ? path.resolve(parent).toLowerCase() : path.resolve(parent);
    const c = process.platform === 'win32' ? path.resolve(child).toLowerCase() : path.resolve(child);
    const prefix = p.endsWith(path.sep) ? p : p + path.sep;
    return c.startsWith(prefix);
}

/**
 * 把进程内所有绑定数据目录的状态切到 dir 并重开 store。
 * 即使某个 store 初始化失败也继续尝试其余 store，避免留下「部分打开、部分关闭」的半状态。
 */
async function activateDataDir(dir: string): Promise<void> {
    config.userBasePath = dir;
    const failures: string[] = [];
    try {
        await initBinStore(dir);
        // initBinStore 把打开失败吞成 loadError；不检查会把「开关关闭的图片仓」当成功切过去
        if (binStoreFailed()) throw new Error('图片仓初始化失败');
    } catch (e) {
        failures.push(`图片仓：${errMsg(e)}`);
    }
    try {
        await initCacheDb(dir);
    } catch (e) {
        failures.push(`缓存库：${errMsg(e)}`);
    }
    try {
        await initLibraryDb(dir);
    } catch (e) {
        failures.push(`领域库：${errMsg(e)}`);
    }
    try {
        clearEphemeralFolders();
        initUncachedRepo(dir);
    } catch (e) {
        failures.push(`未缓存快照库：${errMsg(e)}`);
    }
    if (failures.length) throw new Error(failures.join('；'));
}

function skipOnMigrate(name: string): boolean {
    if (name === 'data-dir.json') return true;
    if (name.endsWith('.tmp') || name.endsWith('-wal') || name.endsWith('-shm')) return true;
    return false;
}

export async function migrateDataDir(
    rawTarget: unknown,
    opts: MigrateDataDirOptions = {},
): Promise<MigrateDataDirResult> {
    if (typeof rawTarget !== 'string' || !rawTarget.trim()) {
        throw new DataDirError(400, '请选择有效的目标文件夹');
    }

    const src = path.resolve(opts.currentDir ?? config.userBasePath);
    const dest = path.resolve(rawTarget.trim());
    const defaultDir = path.resolve(opts.defaultDir ?? DEFAULT_USER_BASE_PATH);
    const pointerFile = opts.pointerFile ?? DATA_DIR_POINTER_FILE;

    if (sameFsPath(src, dest)) {
        throw new DataDirError(400, '目标文件夹与当前目录相同');
    }
    if (isNestedPath(src, dest) || isNestedPath(dest, src)) {
        throw new DataDirError(400, '目标文件夹不能与当前目录存在包含关系');
    }

    const exclusive = currentDataExclusiveOp();
    if (exclusive) {
        const why = exclusive === 'migrate'
            ? '正在迁移数据目录，请稍后再试'
            : `正在${dataExclusiveLabel(exclusive)}，请等它结束再迁移`;
        throw new DataDirError(409, why, 'job-conflict');
    }
    const activeJob = listActiveJobs()[0];
    if (activeJob) {
        throw new DataDirError(
            409,
            '还有后台抓取/写入任务正在运行或暂停中，请先暂停或完成后再迁移',
            'job-conflict',
        );
    }
    if (!tryBeginDataExclusive('migrate')) {
        throw new DataDirError(409, '正在迁移数据目录，请稍后再试', 'job-conflict');
    }

    try {
        try {
            await fsasync.mkdir(dest, { recursive: true });
            const probeFile = path.join(dest, `.ff-write-test-${process.pid}.tmp`);
            await fsasync.writeFile(probeFile, 'ok', 'utf8');
            await fsasync.unlink(probeFile);
        } catch (e) {
            throw new DataDirError(400, `目标文件夹不可写：${errMsg(e)}`);
        }

        await closeCacheDb();
        await closeLibraryDb();
        await closeBinStore();
        closeUncachedRepo();

        const migratedNames: string[] = [];
        try {
            let entries: Dirent[];
            try {
                entries = await fsasync.readdir(src, { withFileTypes: true });
            } catch (e) {
                // 源目录不存在 = 没有数据可迁；其他读失败必须中止，否则会把空目标当成功并改指针
                if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') entries = [];
                else throw e;
            }
            for (const ent of entries) {
                if (skipOnMigrate(ent.name)) continue;
                const sPath = path.join(src, ent.name);
                const dPath = path.join(dest, ent.name);
                await fsasync.cp(sPath, dPath, { recursive: true, force: true });
                migratedNames.push(ent.name);
            }
        } catch (e) {
            const failMsg = `迁移失败（原数据未丢失）：${errMsg(e)}`;
            try {
                await activateDataDir(src);
            } catch (re) {
                throw new DataDirError(500, `${failMsg}；但回滚重开原目录失败：${errMsg(re)}。请重启应用`);
            }
            throw new DataDirError(500, failMsg);
        }

        // 先把运行时切到新目录并重开三个 store，再落指针：任何一步失败都能无损切回原目录
        try {
            await activateDataDir(dest);
            if (sameFsPath(dest, defaultDir)) {
                await fsasync.rm(pointerFile, { force: true });
            } else {
                await atomicWrite(pointerFile, JSON.stringify({ dataDir: dest }, null, 2));
            }
        } catch (e) {
            const failMsg = `迁移失败（原数据未丢失）：${errMsg(e)}`;
            try {
                await activateDataDir(src);
            } catch (re) {
                throw new DataDirError(500, `${failMsg}；但回滚重开原目录失败：${errMsg(re)}。请重启应用`);
            }
            throw new DataDirError(500, failMsg);
        }

        let cleanupWarnings = 0;
        for (const name of migratedNames) {
            try {
                await fsasync.rm(path.join(src, name), { recursive: true, force: true });
            } catch {
                cleanupWarnings++;
            }
        }
        if (!sameFsPath(src, defaultDir)) {
            await fsasync.rmdir(src).catch(() => {});
        }

        return { targetDir: dest, cleanupWarnings };
    } finally {
        endDataExclusive('migrate');
    }
}
