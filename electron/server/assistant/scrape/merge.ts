import type { ActorGender, ExtractedActor, ExtractedFields } from '../../../../shared/contracts';
import type { WorkMetadataInput } from '../../repos/libraryRepo';
import { normalizeActorName, toKanjiVariant } from '../lib/textNormalize';
import { metadataReady } from '../stores/rules';
import { sanitizeExtractedFields } from './normalize';
import type { WorkDraft } from './types';

export const EIGHT_METADATA_FIELDS = [
    'title',
    'releaseDate',
    'duration',
    'director',
    'studio',
    'series',
    'tags',
    'actors',
] as const;

/** 八字段全齐判据（与前端 metadataModel.completeness === 'full' 保持同一口径） */
export function isFullWork(fields?: ExtractedFields | null): boolean {
    if (!fields) return false;
    return Boolean(
        fields.title &&
        fields.releaseDate &&
        fields.duration &&
        fields.director &&
        fields.studio &&
        fields.series &&
        fields.tags?.length &&
        fields.actors?.length,
    );
}

export interface MergedActorEntry extends ExtractedActor {
    siteId: string;
}

export interface MergedWorkDraft extends WorkDraft {
    actorSources: MergedActorEntry[];
}

export interface MergeDraftsOptions {
    /** 站点权重映射（越大越优先）；未传则按入参顺序优先 */
    providerWeights?: Record<string, number>;
    origin?: string;
}

const SCALAR_FIELDS = [
    'cover',
    'title',
    'releaseDate',
    'duration',
    'director',
    'studio',
    'series',
    'summary',
] as const;

function actorDedupeKey(name: string): string {
    const trimmed = name.trim();
    if (!trimmed) return '';
    return normalizeActorName(toKanjiVariant(trimmed)) || trimmed.toLowerCase();
}

/**
 * 多 Provider 字段级聚合：
 * - 按站点权重（或输入顺序）逐字段补空；
 * - 聚合去重 `tags` 与 `actors`（保留每个演员来源 `siteId` 以便对齐 `actor_site_refs`）；
 * - 剥离 `publisher`/`code`，保证返回的 `fields` 仅为纯净 `ExtractedFields`。
 */
export function mergeDrafts(
    drafts: readonly WorkDraft[],
    opts: MergeDraftsOptions = {},
): MergedWorkDraft {
    if (!drafts.length) {
        throw new Error('mergeDrafts requires at least one draft');
    }

    const weights = opts.providerWeights;
    const ordered = weights
        ? drafts
              .map((d, idx) => ({ d, idx, w: weights[d.primarySite] ?? 0 }))
              .sort((a, b) => (b.w !== a.w ? b.w - a.w : a.idx - b.idx))
              .map((x) => x.d)
        : [...drafts];

    const primarySite = ordered[0].primarySite;
    const fieldSources: Record<string, string> = {};
    const mergedRaw: Partial<ExtractedFields> = {
        imgCount: 0,
        sampleSrcs: [],
    };

    for (const key of SCALAR_FIELDS) {
        for (const draft of ordered) {
            const val = draft.fields[key];
            if (typeof val === 'string' && val.trim()) {
                mergedRaw[key] = val.trim();
                fieldSources[key] = draft.fieldSources[key] || draft.primarySite;
                break;
            }
        }
    }

    let publisher: string | null = null;
    for (const draft of ordered) {
        const pub = typeof draft.publisher === 'string' ? draft.publisher.trim() : '';
        if (pub) {
            publisher = pub;
            fieldSources.publisher = draft.fieldSources.publisher || draft.primarySite;
            break;
        }
    }

    const mergedTags: string[] = [];
    const seenTags = new Set<string>();
    const tagContributors = new Set<string>();
    for (const draft of ordered) {
        const list = draft.fields.tags ?? [];
        let contributed = false;
        for (const t of list) {
            const clean = (t || '').trim();
            if (!clean || seenTags.has(clean)) continue;
            seenTags.add(clean);
            mergedTags.push(clean);
            contributed = true;
        }
        if (contributed) {
            tagContributors.add(draft.fieldSources.tags || draft.primarySite);
        }
    }
    if (mergedTags.length) {
        mergedRaw.tags = mergedTags;
        fieldSources.tags = [...tagContributors].join(',');
    }

    const mergedActors: ExtractedActor[] = [];
    const actorSources: MergedActorEntry[] = [];
    const actorIdxByKey = new Map<string, number>();
    const actorContributors = new Set<string>();

    for (const draft of ordered) {
        const siteId = draft.fieldSources.actors || draft.primarySite;
        const list = draft.fields.actors ?? [];
        for (const act of list) {
            const name = (act.name || '').trim();
            const link = act.link?.trim() || undefined;
            const gender: ActorGender =
                act.gender === 'female' || act.gender === 'male' ? act.gender : 'unknown';
            if (!name && !link) continue;

            const key = name ? actorDedupeKey(name) : `link:${siteId}:${link}`;
            const existingIdx = actorIdxByKey.get(key);
            if (existingIdx !== undefined) {
                const cur = mergedActors[existingIdx];
                if ((!cur.gender || cur.gender === 'unknown') && gender !== 'unknown') {
                    cur.gender = gender;
                    actorSources[existingIdx].gender = gender;
                }
                if (!cur.link && link) {
                    cur.link = link;
                    actorSources[existingIdx].link = link;
                    actorSources[existingIdx].siteId = siteId;
                }
                continue;
            }

            actorIdxByKey.set(key, mergedActors.length);
            const cleanActor: ExtractedActor = {
                name,
                gender,
                ...(link ? { link } : {}),
            };
            mergedActors.push(cleanActor);
            actorSources.push({ ...cleanActor, siteId });
            actorContributors.add(siteId);
        }
    }
    if (mergedActors.length) {
        mergedRaw.actors = mergedActors;
        fieldSources.actors = [...actorContributors].join(',');
    }

    const fields = sanitizeExtractedFields(mergedRaw as Record<string, unknown>, {
        origin: opts.origin,
    });

    const rawArchive =
        ordered.length === 1
            ? ordered[0].rawArchive
            : Object.fromEntries(
                  ordered
                      .filter((d) => d.rawArchive !== undefined)
                      .map((d) => [d.primarySite, d.rawArchive]),
              );

    return {
        fields,
        publisher,
        ...(rawArchive && Object.keys(rawArchive).length ? { rawArchive } : {}),
        fieldSources,
        primarySite,
        actorSources,
    };
}

/** 转为 libraryRepo.upsertWorkAndActors 的单次原子写库入参 */
export function toMergedWorkInput(workKey: string, draft: WorkDraft): WorkMetadataInput {
    const f = draft.fields;
    return {
        workKey,
        title: f.title ?? null,
        releaseDate: f.releaseDate ?? null,
        duration: f.duration ?? null,
        director: f.director ?? null,
        studio: f.studio ?? null,
        series: f.series ?? null,
        tags: f.tags?.length ? f.tags : null,
        summary: f.summary ?? null,
        actors: f.actors?.length ? f.actors : undefined,
        metaSource: draft.primarySite,
        markMetaComplete: metadataReady(f),
    };
}
