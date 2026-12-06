/**
 * 数据目录查询与迁移控制器（`/dataDir` · `/migrateDataDir`）
 * ===========================================================================
 * 与 `controllers/disks.ts` 同一依赖注入模式（`{ sendJson }`），
 * 经 `server/index.ts` 的 `route()` 咽喉点注册。
 */
import type http from 'node:http';
import path from 'node:path';
import * as fsasync from 'node:fs/promises';
import config, { DATA_DIR_POINTER_FILE, DEFAULT_USER_BASE_PATH } from '../../config';
import { closeBinStore, initBinStore } from '../../utils/binStore';
import { atomicWrite } from '../../utils/fileAtomic';
import { listJobs } from '../assistant/stores/jobs';
import { closeLibraryDb, initLibraryDb } from '../repos/libraryDb';
import { closeCacheDb, initCacheDb } from '../repos/cacheRepo';

type ReqLike = http.IncomingMessage & { params?: URLSearchParams; body?: unknown };
type SendJson = (res: http.ServerResponse, body: unknown, status?: number) => void;

export interface DataDirRouteDeps {
    sendJson: SendJson;
}

export type DataDirRoute = [string, (req: ReqLike, res: http.ServerResponse) => unknown];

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

export function createDataDirRoutes(deps: DataDirRouteDeps): DataDirRoute[] {
    const { sendJson } = deps;

    function dataDirController(_req: ReqLike, res: http.ServerResponse) {
        const currentDir = path.resolve(config.userBasePath);
        const defaultDir = path.resolve(DEFAULT_USER_BASE_PATH);
        return sendJson(res, {
            code: 200,
            data: {
                currentDir,
                defaultDir,
                isDefault: sameFsPath(currentDir, defaultDir),
            },
        });
    }

    async function migrateDataDirController(req: ReqLike, res: http.ServerResponse) {
        const rawTarget = (req.body as { path?: unknown } | undefined)?.path;
        if (typeof rawTarget !== 'string' || !rawTarget.trim()) {
            return sendJson(res, { code: 400, error: '请选择有效的目标文件夹' }, 400);
        }

        const src = path.resolve(config.userBasePath);
        const dest = path.resolve(rawTarget.trim());
        const defaultDir = path.resolve(DEFAULT_USER_BASE_PATH);

        if (sameFsPath(src, dest)) {
            return sendJson(res, { code: 400, error: '目标文件夹与当前目录相同' }, 400);
        }
        if (isNestedPath(src, dest) || isNestedPath(dest, src)) {
            return sendJson(res, { code: 400, error: '目标文件夹不能与当前目录存在包含关系' }, 400);
        }
        if (listJobs().some(j => j.status === 'running')) {
            return sendJson(res, { code: 409, error: '还有后台抓取/写入任务正在运行，请先暂停或完成后再迁移' }, 409);
        }

        try {
            await fsasync.mkdir(dest, { recursive: true });
            const probeFile = path.join(dest, `.ff-write-test-${process.pid}.tmp`);
            await fsasync.writeFile(probeFile, 'ok', 'utf8');
            await fsasync.unlink(probeFile);
        } catch (e) {
            return sendJson(res, { code: 400, error: `目标文件夹不可写：${e instanceof Error ? e.message : e}` }, 400);
        }

        await closeCacheDb();
        await closeLibraryDb();
        await closeBinStore();

        const skipName = (name: string) => {
            if (name === 'data-dir.json') return true;
            if (name.endsWith('.tmp') || name.endsWith('-wal') || name.endsWith('-shm')) return true;
            return false;
        };

        const migratedNames: string[] = [];
        try {
            const entries = await fsasync.readdir(src, { withFileTypes: true }).catch(() => []);
            for (const ent of entries) {
                if (skipName(ent.name)) continue;
                const sPath = path.join(src, ent.name);
                const dPath = path.join(dest, ent.name);
                await fsasync.cp(sPath, dPath, { recursive: true, force: true });
                migratedNames.push(ent.name);
            }

            if (sameFsPath(dest, defaultDir)) {
                await fsasync.rm(DATA_DIR_POINTER_FILE, { force: true }).catch(() => {});
            } else {
                await atomicWrite(DATA_DIR_POINTER_FILE, JSON.stringify({ dataDir: dest }, null, 2));
            }
        } catch (e) {
            await initBinStore(src).catch(() => {});
            await initCacheDb(src).catch(() => {});
            await initLibraryDb(src).catch(() => {});
            return sendJson(res, { code: 500, error: `迁移失败（原数据未丢失）：${e instanceof Error ? e.message : e}` }, 500);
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

        return sendJson(res, {
            code: 200,
            data: {
                targetDir: dest,
                cleanupWarnings,
            },
        });
    }

    return [
        ['/dataDir', dataDirController],
        ['/migrateDataDir', migrateDataDirController],
    ];
}
