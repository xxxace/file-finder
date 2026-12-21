import type http from 'node:http';
import * as fs from 'node:fs';
import * as fsasync from 'node:fs/promises';
import { imageRenditions } from '../../utils/thumbnail';
import { getBin, putBin, detectImageFmt } from '../../utils/binStore';
import { splitPath } from '../../utils/driveIdentity';
import { getExt, isImage } from '../services/folderCache';
import { VIDEO_MIME } from '../videoExt';
import type { ReqLike, RouteEntry } from './types';

/** /preview 现场生成大图时的源文件上限（8 MB），超限仍现场返回但不落长缓存 */
const PREVIEW_SOURCE_MAX = 8 * 1024 * 1024;

const MIME: Record<string, string> = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', bmp: 'image/bmp',
    gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
    ...VIDEO_MIME,
};

/**
 * 图片出口专用 CORS：`ACAO: *` 且移除 `Vary: Origin`，
 * 让 no-cors `<img>` 与 cors `crossOrigin='anonymous'` WebGL 纹理共用一条缓存。
 */
function imageCors(res: http.ServerResponse) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.removeHeader('Vary');
}

export function createMediaRoutes(): RouteEntry[] {
    const inflightPreviews = new Map<string, Promise<Buffer | null>>();

    async function thumbController(req: ReqLike, res: http.ServerResponse) {
        const name = req.params?.get('k') || '';
        if (!/^t-[0-9a-f]{40}\.enc$/.test(name)) {
            res.writeHead(400, { 'Content-Type': 'text/plain' });
            return res.end('bad key');
        }
        const entry = getBin(name);
        if (!entry) {
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            return res.end('thumb not found');
        }

        imageCors(res);
        res.writeHead(200, {
            'Content-Type': entry.contentType,
            'Content-Length': entry.buf.length,
            'Cache-Control': 'private, max-age=31536000, immutable',
        });
        res.end(entry.buf);
    }

    async function previewController(req: ReqLike, res: http.ServerResponse) {
        const name = req.params?.get('k') || '';
        if (!/^p-[0-9a-f]{40}\.enc$/.test(name)) {
            res.writeHead(400, { 'Content-Type': 'text/plain' });
            return res.end('bad key');
        }

        const cached = getBin(name);
        if (cached) {
            imageCors(res);
            res.writeHead(200, {
                'Content-Type': cached.contentType,
                'Content-Length': cached.buf.length,
                'Cache-Control': 'private, max-age=31536000, immutable',
            });
            return res.end(cached.buf);
        }

        const filepath = req.params?.get('p') || '';
        if (!filepath || !splitPath(filepath) || filepath.includes('..')) {
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            return res.end('preview not ready');
        }

        let stat: fs.Stats;
        try {
            stat = await fsasync.stat(filepath);
        } catch {
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            return res.end('source missing');
        }
        if (!stat.isFile() || !isImage(getExt(filepath))) {
            res.writeHead(400, { 'Content-Type': 'text/plain' });
            return res.end('not a cached image');
        }
        const tooBig = stat.size > PREVIEW_SOURCE_MAX;

        let pending = inflightPreviews.get(name);
        if (!pending) {
            pending = (async () => {
                const built = (await imageRenditions(filepath)).preview;
                if (!built) return null;
                // 按请求的槽位名 `p-<sig>` 写盘，保证懒生成幂等；缓存写入失败不拦本次响应（只是下次再生成）
                if (!tooBig) {
                    try {
                        await putBin(name, built);
                    } catch (e) {
                        console.error('[media] 预览图写入图片仓失败（本次仍返回图片）:', name, e);
                    }
                }
                return built;
            })().finally(() => {
                inflightPreviews.delete(name);
            });
            inflightPreviews.set(name, pending);
        }

        const buf = await pending;
        if (!buf) {
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            return res.end('cannot build preview');
        }

        imageCors(res);
        res.writeHead(200, {
            'Content-Type': detectImageFmt(buf) === 2 ? 'image/webp' : 'image/jpeg',
            'Content-Length': buf.length,
            'Cache-Control': tooBig ? 'no-store' : 'private, max-age=31536000, immutable',
        });
        res.end(buf);
    }

    async function rawController(req: ReqLike, res: http.ServerResponse) {
        const filepath = req.params?.get('p') || '';

        if (!splitPath(filepath) || filepath.includes('..')) {
            res.writeHead(400, { 'Content-Type': 'text/plain' });
            return res.end('bad path');
        }

        let stat: fs.Stats;
        try {
            stat = await fsasync.stat(filepath);
        } catch {
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            return res.end('not found');
        }

        if (!stat.isFile()) {
            res.writeHead(400, { 'Content-Type': 'text/plain' });
            return res.end('not a file');
        }

        res.writeHead(200, {
            'Content-Type': MIME[getExt(filepath).toLowerCase()] || 'application/octet-stream',
            'Content-Length': stat.size,
        });

        const stream = fs.createReadStream(filepath);
        stream.on('error', () => res.end());
        stream.pipe(res);
    }

    return [
        ['GET', '/thumb', thumbController],
        ['GET', '/preview', previewController],
        ['GET', '/raw', rawController],
    ];
}
