/**
 * 数据目录查询与迁移控制器（`/dataDir` · `/migrateDataDir`）
 * ===========================================================================
 * 与 `routes/disks.ts` 同一依赖注入模式（`{ sendJson }`），
 * 经 `server/index.ts` 的 `route()` 咽喉点注册。
 */
import type http from 'node:http';
import path from 'node:path';
import config, { DEFAULT_USER_BASE_PATH } from '../../config';
import { DataDirError, migrateDataDir } from '../services/dataDirService';
import type { ReqLike, RouteDeps, RouteEntry } from './types';

function sameFsPath(a: string, b: string): boolean {
    const na = path.resolve(a);
    const nb = path.resolve(b);
    return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

export function createDataDirRoutes(deps: RouteDeps): RouteEntry[] {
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
        try {
            const data = await migrateDataDir(rawTarget);
            return sendJson(res, { code: 200, data });
        } catch (e) {
            if (e instanceof DataDirError) {
                return sendJson(
                    res,
                    { code: e.status, error: e.message, ...(e.kind ? { kind: e.kind } : {}) },
                    e.status,
                );
            }
            return sendJson(res, { code: 500, error: `迁移失败（原数据未丢失）：${e instanceof Error ? e.message : e}` }, 500);
        }
    }

    return [
        ['GET', '/dataDir', dataDirController],
        ['POST', '/migrateDataDir', migrateDataDirController],
    ];
}
