/**
 * 片库前端状态引擎、拼音协同与历史快照恢复。
 *
 * 作品列表采用「稀疏分页窗口 + LRU 查询桶缓存」：
 * - 首屏即由 `worksTotal` 撑满虚拟总高度，按视口页码（`LIBRARY_PAGE_SIZE = 200`）拉取与邻页预取；
 * - 按 `(sort, filter)` 保留最近 6 组查询桶，切换「作品 ↔ 演员」或来回切换筛选/排序时零重复请求；
 * - 发生写库操作或用户手动刷新时显式清空缓存并递增 `worksQueryEpoch` 防竞态。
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
const PREFETCH_THRESHOLD_ITEMS = 80;
const MAX_WORKS_BUCKETS = 6;
const MAX_ACTORS_BUCKETS = 4;

interface WorksBucket {
    total: number;
    pages: Map<number, LibraryWorkItem[]>;
    keyToIndex: Map<string, number>;
}

interface ActorsBucket {
    total: number;
    actors: ActorSummaryRow[];
}

export function useLibraryState(options?: {
    onError?: (err: unknown) => void;
}) {
    const tab = ref<LibraryTab>('works');
    const actorScope = ref<'wall' | 'hidden'>('wall');
    const sort = ref<LibrarySortMode>('release_desc');
    const filter = ref<LibraryFilterState>({});
    const facets = ref<LibraryFacetsResponse>(emptyFacets());
    const facetsReady = ref(false);

    const worksTotal = ref(0);
    const worksLoading = ref(false);
    const worksVersion = ref(0);

    const actors = ref<ActorSummaryRow[]>([]);
    const actorsTotal = ref(0);
    const actorsLoading = ref(false);

    const chips = computed(() => buildActiveFilterChips(filter.value, facets.value));
    const hasFilter = computed(() => isFilterActive(filter.value));
    const actorPinyinIndex = computed(() => buildIndex(facets.value.actors));

    const worksBuckets = new Map<string, WorksBucket>();
    const actorsBuckets = new Map<string, ActorsBucket>();
    let activeBucket: WorksBucket = { total: 0, pages: new Map(), keyToIndex: new Map() };
    let activeWorksKey = '';
    const inFlightPages = new Map<number, Promise<void>>();
    let worksQueryEpoch = 0;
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

    const currentWorksQueryKey = (wire = buildWireFilter()): string =>
        `${sort.value}::${serializeLibraryFilter(wire)}`;

    const currentActorsQueryKey = (wire = buildWireFilter()): string =>
        `${actorScope.value}::${serializeLibraryFilter(wire)}`;

    const touchWorksBucket = (key: string, bucket: WorksBucket) => {
        worksBuckets.delete(key);
        worksBuckets.set(key, bucket);
        if (worksBuckets.size > MAX_WORKS_BUCKETS) {
            const oldest = worksBuckets.keys().next().value;
            if (oldest !== undefined && oldest !== key) worksBuckets.delete(oldest);
        }
    };

    const invalidateWorksCache = () => {
        worksQueryEpoch += 1;
        worksBuckets.clear();
        activeBucket = { total: 0, pages: new Map(), keyToIndex: new Map() };
        activeWorksKey = '';
        inFlightPages.clear();
        worksLoading.value = false;
        worksVersion.value += 1;
    };

    const invalidateAllCaches = () => {
        invalidateWorksCache();
        actorsBuckets.clear();
    };

    const getWorkAt = (index: number): LibraryWorkItem | undefined => {
        void worksVersion.value;
        if (index < 0 || index >= worksTotal.value) return undefined;
        const page = Math.floor(index / LIBRARY_PAGE_SIZE);
        return activeBucket.pages.get(page)?.[index % LIBRARY_PAGE_SIZE];
    };

    const indexOfWorkKey = (workKey: string): number => {
        void worksVersion.value;
        if (!workKey) return -1;
        return activeBucket.keyToIndex.get(workKey) ?? -1;
    };

    const loadFacets = async () => {
        try {
            facets.value = await fetchLibraryFacets();
            facetsReady.value = true;
        } catch (err) {
            options?.onError?.(err);
        }
    };

    const loadWorksPage = (page: number, opts?: { initial?: boolean }): Promise<void> => {
        if (page < 0) return Promise.resolve();
        if (!opts?.initial && worksTotal.value > 0 && page * LIBRARY_PAGE_SIZE >= worksTotal.value) {
            return Promise.resolve();
        }
        if (activeBucket.pages.has(page)) return Promise.resolve();
        const existing = inFlightPages.get(page);
        if (existing) return existing;

        const epoch = worksQueryEpoch;
        const targetBucket = activeBucket;
        const wireFilter = buildWireFilter();
        const queryKey = currentWorksQueryKey(wireFilter);
        if (opts?.initial) worksLoading.value = true;

        const p = (async () => {
            try {
                const offset = page * LIBRARY_PAGE_SIZE;
                const res = await queryLibraryWorks({
                    filter: wireFilter,
                    sort: sort.value,
                    offset,
                    limit: LIBRARY_PAGE_SIZE,
                });
                if (epoch !== worksQueryEpoch) return;
                targetBucket.total = res.total;
                targetBucket.pages.set(page, res.items);
                for (let i = 0; i < res.items.length; i++) {
                    targetBucket.keyToIndex.set(res.items[i]!.workKey, offset + i);
                }
                touchWorksBucket(queryKey, targetBucket);
                worksTotal.value = res.total;
                worksVersion.value += 1;
            } catch (err) {
                if (epoch === worksQueryEpoch) options?.onError?.(err);
            } finally {
                if (epoch === worksQueryEpoch) {
                    inFlightPages.delete(page);
                    if (inFlightPages.size === 0) {
                        worksLoading.value = false;
                    }
                }
            }
        })();

        inFlightPages.set(page, p);
        return p;
    };

    const fetchWorks = async (opts?: { force?: boolean }) => {
        const wire = buildWireFilter();
        const qKey = currentWorksQueryKey(wire);
        if (!opts?.force) {
            const cached = worksBuckets.get(qKey);
            if (cached && cached.pages.has(0)) {
                if (activeWorksKey !== qKey || activeBucket !== cached) {
                    worksQueryEpoch += 1;
                    inFlightPages.clear();
                    activeBucket = cached;
                    activeWorksKey = qKey;
                    touchWorksBucket(qKey, cached);
                    worksTotal.value = cached.total;
                    worksLoading.value = false;
                    worksVersion.value += 1;
                }
                return;
            }
        }

        const sameQuery = activeWorksKey === qKey;
        worksQueryEpoch += 1;
        inFlightPages.clear();
        activeBucket = { total: 0, pages: new Map(), keyToIndex: new Map() };
        activeWorksKey = qKey;
        if (!sameQuery) worksTotal.value = 0;
        if (opts?.force) worksBuckets.delete(qKey);
        worksVersion.value += 1;
        await loadWorksPage(0, { initial: true });
    };

    const ensureWorkIndex = async (index: number) => {
        if (index < 0) return;
        if (worksTotal.value > 0 && index >= worksTotal.value) return;
        const page = Math.floor(index / LIBRARY_PAGE_SIZE);
        await loadWorksPage(page);
    };

    const ensureVisibleWorkRange = (startIndex: number, endIndex: number, isFastScrolling: boolean) => {
        if (worksTotal.value <= 0 || endIndex < startIndex || isFastScrolling) return;
        const clampedStart = Math.max(0, startIndex);
        const clampedEnd = Math.min(worksTotal.value - 1, endIndex);
        const firstPage = Math.floor(clampedStart / LIBRARY_PAGE_SIZE);
        const lastPage = Math.floor(clampedEnd / LIBRARY_PAGE_SIZE);
        const maxPage = Math.floor((worksTotal.value - 1) / LIBRARY_PAGE_SIZE);

        for (let page = firstPage; page <= lastPage; page++) {
            if (!activeBucket.pages.has(page) && !inFlightPages.has(page)) {
                void loadWorksPage(page);
            }
        }

        if (clampedEnd % LIBRARY_PAGE_SIZE >= LIBRARY_PAGE_SIZE - PREFETCH_THRESHOLD_ITEMS && lastPage + 1 <= maxPage) {
            const nextPage = lastPage + 1;
            if (!activeBucket.pages.has(nextPage) && !inFlightPages.has(nextPage)) {
                void loadWorksPage(nextPage);
            }
        }
        if (clampedStart % LIBRARY_PAGE_SIZE < PREFETCH_THRESHOLD_ITEMS && firstPage > 0) {
            const prevPage = firstPage - 1;
            if (!activeBucket.pages.has(prevPage) && !inFlightPages.has(prevPage)) {
                void loadWorksPage(prevPage);
            }
        }
    };

    const fetchActorsList = async (opts?: { force?: boolean }) => {
        const wire = buildWireFilter();
        const key = currentActorsQueryKey(wire);
        if (!opts?.force) {
            const cached = actorsBuckets.get(key);
            if (cached) {
                actorsBuckets.delete(key);
                actorsBuckets.set(key, cached);
                actorsTotal.value = cached.total;
                actors.value = cached.actors;
                actorsLoading.value = false;
                return;
            }
        }

        const seq = ++actorsSeq;
        actorsLoading.value = true;
        try {
            const res = await queryLibraryActors({
                filter: wire,
                scope: actorScope.value,
            });
            if (seq !== actorsSeq) return;
            actorsTotal.value = res.total;
            actors.value = res.actors;
            actorsBuckets.delete(key);
            actorsBuckets.set(key, { total: res.total, actors: res.actors });
            if (actorsBuckets.size > MAX_ACTORS_BUCKETS) {
                const oldest = actorsBuckets.keys().next().value;
                if (oldest !== undefined && oldest !== key) actorsBuckets.delete(oldest);
            }
        } catch (err) {
            if (seq === actorsSeq) options?.onError?.(err);
        } finally {
            if (seq === actorsSeq) actorsLoading.value = false;
        }
    };

    const refreshCurrentTab = async (opts?: { force?: boolean }) => {
        if (tab.value === 'works') {
            await fetchWorks(opts);
        } else {
            await fetchActorsList(opts);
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
    ): LibraryHistoryPayload => {
        const payload: LibraryHistoryPayload = {
            tab: tab.value,
            filterJson: serializeLibraryFilter(filter.value),
            scrollY,
            cursorKey,
        };
        // ⚠️ 不能写成 `actorId: actorId || undefined`：`snapshotTrack` 是 `Object.assign`，
        // 显式 undefined 会**覆盖**节点上原有的 actorId ⇒ 出了演员主页就再也"前进"不回去。
        if (actorId) payload.actorId = actorId;
        return payload;
    };

    const restoreFromHistory = async (payload: LibraryHistoryPayload) => {
        clearQueryTimer();
        tab.value = payload.tab;
        filter.value = parseLibraryFilter(payload.filterJson);
        await refreshCurrentTab();
    };

    return {
        tab,
        actorScope,
        sort,
        filter,
        facets,
        facetsReady,
        worksTotal,
        worksLoading,
        worksVersion,
        actors,
        actorsTotal,
        actorsLoading,
        chips,
        hasFilter,
        getWorkAt,
        indexOfWorkKey,
        ensureWorkIndex,
        ensureVisibleWorkRange,
        invalidateWorksCache,
        invalidateAllCaches,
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
