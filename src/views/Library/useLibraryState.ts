/**
 * 片库前端状态引擎、拼音协同与历史快照恢复。
 *
 * 纯变换 / 序列化 / 胶囊生成统一委托给 `filterState.ts`（零运行时外部依赖），
 * 本模块负责异步请求防竞态、拼音 actorId 注入与 `useGlobalHistory` 快照衔接。
 */
import { computed, ref } from 'vue';
import type {
    ActorSummaryRow,
    LibraryFacetsResponse,
    LibraryFilterState,
    LibrarySortMode,
    LibraryTab,
    LibraryWorkItem,
} from '../../../shared/contracts';
import { fetchLibraryFacets, queryLibraryActors, queryLibraryWorks } from '@/api/library';
import { buildIndex, matchIndex } from '@/views/Actors/actorSearch';
import type { LibraryHistoryPayload } from '@/views/Shell/useGlobalHistory';
import {
    buildActiveFilterChips,
    cloneFilter,
    emptyFacets,
    isFilterActive,
    normalizeLibraryFilter,
    parseLibraryFilter,
    removeFilterChip,
    serializeLibraryFilter,
} from './filterState';

export {
    buildActiveFilterChips,
    emptyFacets,
    normalizeLibraryFilter,
    parseLibraryFilter,
    removeFilterChip,
    serializeLibraryFilter,
};

export const LIBRARY_PAGE_SIZE = 200;

export function useLibraryState(options?: {
    onError?: (err: unknown) => void;
}) {
    const tab = ref<LibraryTab>('works');
    const actorScope = ref<'wall' | 'hidden'>('wall');
    const sort = ref<LibrarySortMode>('release_desc');
    const filter = ref<LibraryFilterState>({});
    const facets = ref<LibraryFacetsResponse>(emptyFacets());
    const facetsReady = ref(false);

    const works = ref<LibraryWorkItem[]>([]);
    const worksTotal = ref(0);
    const worksLoading = ref(false);
    const worksLoadingMore = ref(false);

    const actors = ref<ActorSummaryRow[]>([]);
    const actorsTotal = ref(0);
    const actorsLoading = ref(false);

    const chips = computed(() => buildActiveFilterChips(filter.value, facets.value));
    const hasFilter = computed(() => isFilterActive(filter.value));
    const actorPinyinIndex = computed(() => buildIndex(facets.value.actors));

    let worksSeq = 0;
    let actorsSeq = 0;
    let queryTimer: ReturnType<typeof setTimeout> | null = null;

    const clearQueryTimer = () => {
        if (queryTimer !== null) {
            clearTimeout(queryTimer);
            queryTimer = null;
        }
    };

    const buildWireFilter = (): LibraryFilterState => {
        const normalized = normalizeLibraryFilter(filter.value);
        const q = normalized.q;
        if (q && actorPinyinIndex.value.length > 0) {
            const hits = matchIndex(actorPinyinIndex.value, q).map((a) => a.actorId);
            if (hits.length > 0) {
                normalized.pinyinActorIds = hits;
            }
        }
        return normalized;
    };

    const loadFacets = async () => {
        try {
            facets.value = await fetchLibraryFacets();
            facetsReady.value = true;
        } catch (err) {
            options?.onError?.(err);
        }
    };

    const fetchWorks = async (opts?: { append?: boolean; limit?: number }) => {
        const append = Boolean(opts?.append);
        const seq = ++worksSeq;
        if (append) {
            worksLoadingMore.value = true;
        } else {
            worksLoading.value = true;
        }
        try {
            const offset = append ? works.value.length : 0;
            const limit = opts?.limit ?? LIBRARY_PAGE_SIZE;
            const res = await queryLibraryWorks({
                filter: buildWireFilter(),
                sort: sort.value,
                offset,
                limit,
            });
            if (seq !== worksSeq) return;
            worksTotal.value = res.total;
            works.value = append ? [...works.value, ...res.items] : res.items;
        } catch (err) {
            if (seq === worksSeq) options?.onError?.(err);
        } finally {
            if (seq === worksSeq) {
                worksLoading.value = false;
                worksLoadingMore.value = false;
            }
        }
    };

    const fetchActorsList = async () => {
        const seq = ++actorsSeq;
        actorsLoading.value = true;
        try {
            const res = await queryLibraryActors({
                filter: buildWireFilter(),
                scope: actorScope.value,
            });
            if (seq !== actorsSeq) return;
            actorsTotal.value = res.total;
            actors.value = res.actors;
        } catch (err) {
            if (seq === actorsSeq) options?.onError?.(err);
        } finally {
            if (seq === actorsSeq) actorsLoading.value = false;
        }
    };

    const refreshCurrentTab = async (opts?: { limitOverride?: number }) => {
        if (tab.value === 'works') {
            await fetchWorks({ append: false, limit: opts?.limitOverride });
        } else {
            await fetchActorsList();
        }
    };

    const scheduleRefresh = (delayMs = 0) => {
        clearQueryTimer();
        if (delayMs <= 0) {
            void refreshCurrentTab();
            return;
        }
        queryTimer = setTimeout(() => {
            queryTimer = null;
            void refreshCurrentTab();
        }, delayMs);
    };

    const setFilter = (next: LibraryFilterState, opts?: { debounceMs?: number }) => {
        filter.value = normalizeLibraryFilter(next);
        scheduleRefresh(opts?.debounceMs ?? 0);
    };

    const setQuery = (q: string) => {
        const next = cloneFilter(filter.value);
        const trimmed = q.trim();
        if (trimmed) next.q = q;
        else delete next.q;
        delete next.pinyinActorIds;
        filter.value = next;
        scheduleRefresh(160);
    };

    const removeChip = (chipId: string) => {
        setFilter(removeFilterChip(filter.value, chipId));
    };

    const clearFilter = () => {
        setFilter({});
    };

    const resetToSingleCondition = (single: LibraryFilterState) => {
        tab.value = 'works';
        setFilter(single);
    };

    const snapshotPayload = (
        scrollY: number,
        cursorKey: string,
        actorId?: string,
    ): LibraryHistoryPayload => ({
        tab: tab.value,
        filterJson: serializeLibraryFilter(filter.value),
        actorId: actorId || undefined,
        scrollY,
        cursorKey,
        loadedCount: tab.value === 'works'
            ? Math.max(LIBRARY_PAGE_SIZE, works.value.length)
            : undefined,
    });

    const restoreFromHistory = async (payload: LibraryHistoryPayload) => {
        clearQueryTimer();
        tab.value = payload.tab;
        filter.value = parseLibraryFilter(payload.filterJson);
        const limitOverride = payload.tab === 'works'
            ? Math.max(LIBRARY_PAGE_SIZE, payload.loadedCount ?? LIBRARY_PAGE_SIZE)
            : undefined;
        await refreshCurrentTab({ limitOverride });
    };

    return {
        tab,
        actorScope,
        sort,
        filter,
        facets,
        facetsReady,
        works,
        worksTotal,
        worksLoading,
        worksLoadingMore,
        actors,
        actorsTotal,
        actorsLoading,
        chips,
        hasFilter,
        loadFacets,
        fetchWorks,
        fetchActorsList,
        refreshCurrentTab,
        scheduleRefresh,
        setFilter,
        setQuery,
        removeChip,
        clearFilter,
        resetToSingleCondition,
        snapshotPayload,
        restoreFromHistory,
        clearQueryTimer,
    };
}
