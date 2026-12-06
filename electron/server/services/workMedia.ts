import { hasBin, previewNameOf, thumbNameOf } from '../../utils/binStore';
import { toAnchorPath } from '../../utils/driveIdentity';
import { findCache } from '../repos/cacheRepo';
import type { WorkLocationRecord } from '../repos/libraryRepo';
import { isSubtitleFile } from '../subtitleExt';
import { relOfPath } from '../assistant/lib/textNormalize';
import type { FileInfo } from '../../../shared/contracts';

/** 盘根补上分隔符（`H:` → `H:/`） */
function withSlash(root: string): string {
    return root.endsWith('/') || root.endsWith('\\') ? root : `${root}/`;
}

/** 位置 → 前端地址（在线给真实路径，离线给只读锚点） */
export function locationPath(
    loc: WorkLocationRecord,
    roots: Map<string, string>,
): { path: string; online: boolean } {
    const root = roots.get(loc.serial.toUpperCase());
    if (root) return { path: `${withSlash(root)}${loc.relPath}`, online: true };
    return { path: toAnchorPath(loc.serial, loc.relPath), online: false };
}

/**
 * 从内存/SQLite 缓存（cache.sqlite + bin.sqlite）零读盘补全作品的封面缩略图与主视频路径。
 * 按 (serial, parentRel) 批量查一次，避免 N 次查询；缓存未就绪时静默降级为 null。
 */
export async function resolveWorkMediaFromCache(
    workKeys: string[],
    locations: Map<string, WorkLocationRecord[]>,
    roots: Map<string, string>,
): Promise<Map<string, { coverThumb: string | null; coverPreview: string | null; playPath: string | null }>> {
    const out = new Map<string, { coverThumb: string | null; coverPreview: string | null; playPath: string | null }>();
    const cacheByParent = new Map<string, FileInfo[]>();

    const loadParent = async (serial: string, parentRel: string): Promise<FileInfo[]> => {
        const key = `${serial}\0${parentRel.toLowerCase()}`;
        if (cacheByParent.has(key)) return cacheByParent.get(key)!;
        let items: FileInfo[] = [];
        try {
            const doc = (await findCache(serial, parentRel, 'cover'))
                ?? (await findCache(serial, parentRel, 'folder'));
            if (doc && Array.isArray(doc.data)) items = doc.data as FileInfo[];
        } catch {
            items = [];
        }
        cacheByParent.set(key, items);
        return items;
    };

    for (const wk of workKeys) {
        const locs = locations.get(wk) ?? [];
        let coverThumb: string | null = null;
        let coverPreview: string | null = null;
        let playPath: string | null = null;

        for (const loc of locs) {
            const norm = relOfPath(loc.relPath);
            const cut = norm.lastIndexOf('/');
            const parentRel = cut === -1 ? '' : norm.slice(0, cut);
            const items = await loadParent(loc.serial, parentRel);

            const hit = items.find(it => {
                if (it.type === 'work' || it.type === 'image') {
                    return (it.dir || '').replace(/\\/g, '/').toLowerCase() === norm.toLowerCase();
                }
                const full = `${it.dir ? `${it.dir}/` : ''}${it.name}${it.ext ? `.${it.ext}` : ''}`.toLowerCase();
                return full === norm.toLowerCase();
            });

            if (!coverThumb && hit?.sig) {
                const tn = thumbNameOf(hit.sig);
                if (tn && hasBin(tn)) coverThumb = tn;
            }
            if (!coverPreview && hit?.sig) {
                const pn = previewNameOf(hit.sig);
                if (pn && hasBin(pn)) coverPreview = pn;
            }
            if (!playPath) {
                const resolved = locationPath(loc, roots);
                if (resolved.online) {
                    if (loc.kind === 'bare-file') {
                        playPath = resolved.path;
                    } else if (hit?.files?.length) {
                        const vid = hit.files.find(f => !isSubtitleFile(f.name)) ?? hit.files[0];
                        if (vid?.name) playPath = `${resolved.path}/${vid.name}`;
                    }
                }
            }
            if (coverThumb && coverPreview && playPath) break;
        }
        out.set(wk, { coverThumb, coverPreview, playPath });
    }
    return out;
}
