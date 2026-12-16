import type { ActorGender, ExtractedActor, ExtractedFields } from '../../../../shared/contracts';
import { normalizeReleaseDate } from '../stores/rules';

export { normalizeReleaseDate };

const DURATION_UNIT_RE = /(\d+)\s*(?:minute\(s\)|minutes?|mins?|分[鐘鍾钟]?)/i;

/**
 * 归一化片长文本：兼容 `71 minute(s)` / `100 min` / `150 分鍾` / `150 分鐘` / `90 分钟` → `N 分钟`，
 * 认不出则保留原样（如 `02:15:00`）。
 */
export function normDuration(raw?: string | null): string | undefined {
    if (!raw) return undefined;
    const trimmed = String(raw).replace(/\s+/g, ' ').trim();
    if (!trimmed) return undefined;
    const m = DURATION_UNIT_RE.exec(trimmed);
    return m ? `${Number(m[1])} 分钟` : trimmed;
}

/**
 * 统一将 `//...` 或 `/...` 相对地址转换为绝对 `https://...` / `http(s)://...` 地址。
 */
export function toAbsoluteUrl(raw?: string | null, origin?: string): string | undefined {
    if (!raw) return undefined;
    const trimmed = String(raw).trim();
    if (!trimmed) return undefined;
    if (/^(?:data|blob|javascript):/i.test(trimmed)) return undefined;

    let resolved: string;
    if (/^https?:\/\//i.test(trimmed)) {
        resolved = trimmed;
    } else if (trimmed.startsWith('//')) {
        resolved = `https:${trimmed}`;
    } else if (origin) {
        try {
            resolved = new URL(trimmed, origin).href;
        } catch {
            return undefined;
        }
    } else {
        return undefined;
    }

    try {
        const u = new URL(resolved);
        if ((u.protocol === 'http:' || u.protocol === 'https:') && u.host) {
            return u.href;
        }
        return undefined;
    } catch {
        return undefined;
    }
}

function cleanText(v: unknown): string | undefined {
    if (typeof v !== 'string') return undefined;
    const s = v.replace(/\s+/g, ' ').trim();
    return s || undefined;
}

function normalizeGender(v: unknown): ActorGender {
    return v === 'female' || v === 'male' ? v : 'unknown';
}

function cleanActors(raw: unknown): ExtractedActor[] | undefined {
    if (!Array.isArray(raw)) return undefined;
    const out: ExtractedActor[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const name = cleanText(rec.name);
        const link = cleanText(rec.link);
        if (!name && !link) continue;
        const key = `${name ?? ''}|${link ?? ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const actor: ExtractedActor = {
            name: name ?? '',
            gender: normalizeGender(rec.gender),
        };
        if (link) actor.link = link;
        out.push(actor);
    }
    return out.length ? out : undefined;
}

function cleanTags(raw: unknown): string[] | undefined {
    if (!Array.isArray(raw)) return undefined;
    const out: string[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
        const t = cleanText(item);
        if (!t || seen.has(t)) continue;
        seen.add(t);
        out.push(t);
    }
    return out.length ? out : undefined;
}

export interface SanitizeFieldsOptions {
    origin?: string;
    coverFallback?: string;
}

/**
 * 清洗并裁剪为纯净 10 字段 `ExtractedFields`：
 * - 显式剥离 `publisher` / `code` 等非主表字段（仅留作 archive / row 展示）；
 * - 统一归一化 `duration`、`releaseDate` 与绝对 `cover` URL。
 */
export function sanitizeExtractedFields(
    raw: Partial<ExtractedFields> & Record<string, unknown>,
    opts: SanitizeFieldsOptions = {},
): ExtractedFields {
    const cover =
        toAbsoluteUrl(cleanText(raw.cover), opts.origin) ??
        toAbsoluteUrl(opts.coverFallback, opts.origin);

    const out: ExtractedFields = {
        imgCount: typeof raw.imgCount === 'number' && Number.isFinite(raw.imgCount) ? raw.imgCount : 0,
        sampleSrcs: Array.isArray(raw.sampleSrcs)
            ? raw.sampleSrcs.filter((s): s is string => typeof s === 'string')
            : [],
    };

    if (cover) out.cover = cover;
    const title = cleanText(raw.title);
    if (title) out.title = title;
    const actors = cleanActors(raw.actors);
    if (actors) out.actors = actors;
    const releaseDate = normalizeReleaseDate(cleanText(raw.releaseDate));
    if (releaseDate) out.releaseDate = releaseDate;
    const duration = normDuration(cleanText(raw.duration));
    if (duration) out.duration = duration;
    const director = cleanText(raw.director);
    if (director) out.director = director;
    const studio = cleanText(raw.studio);
    if (studio) out.studio = studio;
    const series = cleanText(raw.series);
    if (series) out.series = series;
    const tags = cleanTags(raw.tags);
    if (tags) out.tags = tags;
    const summary = cleanText(raw.summary);
    if (summary) out.summary = summary;

    return out;
}

/** 对缓存（scrape_hits）里的历史 metadata 做一遍同样的归一化清洗 */
export function normalizeCachedMetadata(payload: unknown, origin?: string): ExtractedFields | null {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
        return null;
    }
    return sanitizeExtractedFields(payload as Record<string, unknown>, { origin });
}
