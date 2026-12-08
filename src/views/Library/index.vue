<template>
    <div class="lib-page">
        <ActorProfileView
            v-if="activeId"
            ref="actorProfileRef"
            :actor-id="activeId"
            :filling="jobRunning"
            :refresh-tick="profileRefreshTick"
            :header-owner="isHeaderOwner"
            @back="closeActor"
            @merge="onMerge"
            @fill-avatar="fillOne"
            @removed-from-wall="onRemovedFromWall"
            @renamed="onActorMutated"
            @actor-name="actorName = $event"
            @loading="actorLoading = $event"
            @open-actor="switchActor"
            @view-in-library="viewActorWorksInLibrary"
            @filter-library="jumpToLibraryFilter"
            @locate-in-files="locateWorkInFiles"
        />

        <!-- 双视图同步门控：进演员主页时立即摘除片库控件，仅留中间面包屑与演员动作按钮 -->
        <Teleport v-if="isHeaderOwner && !activeId" :to="SHELL_HEADER_SLOTS.left">
            <FfSegment v-model="tabModel" :options="tabOptions" />
        </Teleport>

        <!-- 演员主页：中间槽显示返回路径面包屑，右侧动作由 ActorProfileView 投射 -->
        <Teleport v-if="isHeaderOwner && activeId" :to="SHELL_HEADER_SLOTS.center">
            <nav class="lib-crumbs" aria-label="当前位置">
                <button type="button" class="lib-crumb is-link" @click="closeActor">
                    <n-icon class="lib-crumb-icon" :size="14" :component="FilmOutline" />
                    <span>片库</span>
                </button>
                <span class="lib-crumb-sep" aria-hidden="true">›</span>
                <span class="lib-crumb is-group">演员详情</span>
                <template v-if="actorName">
                    <span class="lib-crumb-sep" aria-hidden="true">›</span>
                    <span class="lib-crumb is-cur" :title="actorName">{{ actorName }}</span>
                </template>
            </nav>
        </Teleport>

        <Teleport v-if="isHeaderOwner && !activeId" :to="SHELL_HEADER_SLOTS.center">
            <ActiveFilterBar
                :chips="chips"
                :total="tab === 'works' ? worksTotal : shownActorsCount"
                :title-prefix="tab === 'works' ? '片库 · 作品' : '片库 · 演员'"
                @remove="onRemoveChip"
                @clear="onClearFilter"
            />
        </Teleport>

        <Teleport v-if="isHeaderOwner && !activeId" :to="SHELL_HEADER_SLOTS.actions">
            <div class="head-acts">
                <button
                    type="button"
                    class="icon-menu-btn"
                    :class="{ 'is-on': !sidebarCollapsed }"
                    v-tip="sidebarCollapsed ? '展开多维筛选' : '收起多维筛选'"
                    aria-label="切换筛选侧栏"
                    @click="sidebarCollapsed = !sidebarCollapsed"
                >
                    <n-icon :component="FunnelOutline" :size="15" />
                </button>

                <SearchBox v-model="queryInput" placeholder="搜番号、标题、演员或拼音" />

                <n-dropdown
                    v-if="tab === 'works'"
                    trigger="click"
                    placement="bottom-end"
                    :options="sortOptions"
                    @select="onSelectSort"
                >
                    <button type="button" class="icon-menu-btn" v-tip="currentSortLabel" aria-label="排序方式">
                        <n-icon :component="SwapVerticalOutline" :size="15" />
                    </button>
                </n-dropdown>

                <button
                    v-if="showJobState"
                    type="button"
                    class="job-pill"
                    v-tip="'点击查看补头像任务详情'"
                    @click="onJobPillClick"
                >
                    <span v-if="jobRunning" class="job-dot" />
                    <span class="job-text">{{ jobText }}</span>
                </button>

                <button
                    v-if="tab === 'actors'"
                    type="button"
                    class="icon-menu-btn"
                    v-tip="'新建演员'"
                    aria-label="新建演员"
                    @click="newActorEditor = true"
                >
                    <n-icon :component="AddOutline" :size="16" />
                </button>

                <button
                    type="button"
                    class="head-btn"
                    v-tip="'待分配与未入库作品批量治理'"
                    @click="openGovernance('missing')"
                >
                    <span>入库治理</span>
                    <span v-if="governanceBadgeCount > 0" class="head-badge">{{ governanceBadgeCount }}</span>
                </button>

                <n-dropdown
                    trigger="click"
                    placement="bottom-end"
                    :options="wallMenuOptions"
                    @select="onWallMenu"
                >
                    <button type="button" class="icon-menu-btn" v-tip="'更多操作'" aria-label="更多操作">
                        <n-icon :component="EllipsisHorizontal" :size="16" />
                    </button>
                </n-dropdown>
            </div>
        </Teleport>

        <div v-show="!activeId" class="lib-shell">
            <LibraryFilterSidebar
                v-if="facetsReady"
                ref="sidebarRef"
                :filter="filter"
                :facets="facets"
                :collapsed="sidebarCollapsed"
                :show-missing-flag="tab === 'works'"
                @update:filter="onSidebarFilterUpdate"
                @reset="onClearFilter"
            />

            <main class="lib-main">
                <div v-show="tab === 'works'" class="lib-works-pane">
                    <div v-if="filter.missingActorsOnly" class="lib-missing-bar">
                        <span>当前仅显示未关联演员的待分配作品（{{ worksTotal }} 部）</span>
                        <button type="button" class="lib-missing-btn" @click="openGovernance('missing')">
                            <span>打开批量分配工作台</span>
                            <span v-if="missing.length > 0" class="head-badge">{{ missing.length }}</span>
                        </button>
                    </div>

                    <WorkGridCanvas
                        ref="workGridRef"
                        :items="works"
                        :total="worksTotal"
                        :loading="worksLoading"
                        :loading-more="worksLoadingMore"
                        :active="pageActive && !activeId && tab === 'works' && !governanceOpen"
                        :has-filter="hasFilter"
                        @load-more="fetchWorks({ append: true })"
                        @scroll="onWorkGridScroll"
                        @cursor-change="onWorkCursorChange"
                        @updated="onWorkUpdated"
                        @click-actor="openActorFromWork"
                        @click-tag="(v) => jumpToLibraryFilter({ tags: { values: [v], mode: 'all' } })"
                        @click-studio="(v) => jumpToLibraryFilter({ studios: [v] })"
                        @click-series="(v) => jumpToLibraryFilter({ series: [v] })"
                        @click-year="(v) => jumpToLibraryFilter({ years: [v] })"
                        @click-director="(v) => jumpToLibraryFilter({ directors: [v] })"
                        @locate-in-files="locateWorkInFiles"
                    >
                        <template #empty-actions>
                            <button type="button" class="ffo-btn ffo-btn--outline" @click="onClearFilter">清空筛选</button>
                        </template>
                    </WorkGridCanvas>
                </div>

                <div v-show="tab === 'actors'" ref="actorsBodyRef" class="lib-actors-body" @scroll.passive="onActorsBodyScroll">
                    <div class="lib-scope-bar">
                        <div class="lib-scope-pills" role="tablist" aria-label="演员视角名单">
                            <button
                                type="button"
                                class="lib-scope-pill"
                                :class="{ 'is-on': actorScope === 'wall' }"
                                @click="switchActorScope('wall')"
                            >全部演员</button>
                            <button
                                type="button"
                                class="lib-scope-pill"
                                :class="{ 'is-on': actorScope === 'hidden' }"
                                @click="switchActorScope('hidden')"
                            >
                                <n-icon :component="EyeOffOutline" :size="12" />
                                <span>已移出</span>
                            </button>
                        </div>
                    </div>

                    <template v-if="actorScope === 'wall'">
                        <div v-if="actorsLoading && !actors.length" class="actor-grid" aria-busy="true">
                            <div v-for="i in 12" :key="i" class="actor-card sk-card">
                                <div class="face sk" />
                                <div class="card-foot">
                                    <span class="sk sk-name" />
                                    <span class="sk sk-badge" />
                                </div>
                            </div>
                        </div>

                        <EmptyState
                            v-else-if="!actors.length"
                            class="empty-center"
                            :title="hasFilter ? '没有匹配的演员' : '还没有入库演员'"
                            :desc="hasFilter ? '试试调整搜索词或左侧筛选条件。' : '在文件页运行「补封面」或「补全影片资料」后，演员会自动聚合到这里。'"
                        >
                            <template #icon><n-icon :component="PeopleOutline" :size="24" /></template>
                            <template v-if="hasFilter" #actions>
                                <button type="button" class="ffo-btn ffo-btn--outline" @click="onClearFilter">清空筛选</button>
                            </template>
                        </EmptyState>

                        <template v-else>
                            <div class="actor-grid">
                                <button
                                    v-for="a in actors.slice(0, actorLimit)"
                                    :key="a.actorId"
                                    type="button"
                                    class="actor-card"
                                    @click="openActor(a)"
                                >
                                    <div class="face">
                                        <img v-if="actorFaceUrl(a)" :src="actorFaceUrl(a)" alt="" loading="lazy" decoding="async" />
                                        <div v-else class="face-placeholder">
                                            <span>{{ a.canonicalName.slice(0, 1) }}</span>
                                        </div>
                                    </div>
                                    <div class="card-foot">
                                        <span class="name" :title="a.canonicalName">{{ a.canonicalName }}</span>
                                        <span class="work-badge">{{ a.workCount }} 部</span>
                                    </div>
                                </button>
                            </div>
                            <div v-if="actors.length > actorLimit" ref="wallSentinel" class="grid-sentinel" aria-hidden="true" />
                        </template>
                    </template>

                    <template v-else>
                        <div v-if="actorsLoading && !actors.length" class="hide-none">正在读取…</div>

                        <EmptyState
                            v-else-if="!actors.length"
                            class="empty-center"
                            :title="hasFilter ? '没有匹配的演员' : '没有移出的演员'"
                            :desc="hasFilter
                                ? '试试调整搜索词或筛选条件查看全部已移出的演员。'
                                : '在演员主页的 ⋯ 菜单里可以把人「移出墙外」，之后都会出现在这里，随时能恢复。'"
                        >
                            <template #icon><n-icon :component="EyeOffOutline" :size="24" /></template>
                        </EmptyState>

                        <template v-else>
                            <div class="hide-filter" role="group" aria-label="按性别筛选已移出的演员">
                                <button
                                    v-for="f in hideFilterOptions"
                                    :key="f.value"
                                    type="button"
                                    class="hide-chip"
                                    :class="{ on: hideFilter === f.value }"
                                    :aria-pressed="hideFilter === f.value"
                                    @click="toggleHideFilter(f.value)"
                                >
                                    <n-icon
                                        :component="f.value === 'female' ? FemaleOutline : MaleOutline"
                                        :size="12"
                                        :class="f.value === 'female' ? 'gender-female' : 'gender-male'"
                                    />
                                    <span>{{ f.label }}</span>
                                    <span class="hide-chip-n">{{ f.count }}</span>
                                </button>
                            </div>

                            <div v-if="!hiddenShown.length" class="hide-none">
                                {{ `没有${hideFilter === 'female' ? '女' : '男'}演员` }}
                            </div>
                            <div v-else class="actor-grid off-grid">
                                <div v-for="a in hiddenShown" :key="a.actorId" class="actor-card">
                                    <button type="button" class="off-open" @click="openActor(a)">
                                        <div class="face">
                                            <img v-if="actorFaceUrl(a)" :src="actorFaceUrl(a)" alt="" loading="lazy" decoding="async" />
                                            <div v-else class="face-placeholder">
                                                <span>{{ a.canonicalName.slice(0, 1) }}</span>
                                            </div>
                                        </div>
                                        <div class="card-foot">
                                            <span class="name" :title="a.canonicalName">{{ a.canonicalName }}</span>
                                            <span class="work-badge">{{ a.workCount }} 部</span>
                                        </div>
                                    </button>

                                    <button
                                        v-if="!actorFaceUrl(a)"
                                        type="button"
                                        class="face-fill"
                                        v-tip="'补这位的头像'"
                                        aria-label="补这位的头像"
                                        @click="fillHiddenAvatar(a)"
                                    >
                                        <n-icon :component="SparklesOutline" :size="12" />
                                    </button>

                                    <div class="off-acts">
                                        <button
                                            type="button"
                                            class="sex-tag sex-btn"
                                            :title="sexTip(a)"
                                            @click="flipHiddenGender(a)"
                                        >{{ sexLabel(a) }}</button>
                                        <button type="button" class="restore-btn" @click="restoreToWall(a)">恢复</button>
                                    </div>
                                </div>
                            </div>
                        </template>
                    </template>
                </div>
            </main>
        </div>

        <n-drawer v-model:show="governanceOpen" placement="right" :width="920">
            <n-drawer-content title="入库治理" closable>
                <div class="gov-body">
                    <div class="gov-head-bar">
                        <FfSegment v-model="govTab" :options="govTabOptions" />
                    </div>
                    <div v-if="govTab === 'missing'" class="gov-pane">
                        <EmptyState
                            v-if="!missing.length"
                            class="empty-center"
                            title="没有待分配的影片"
                            desc="每一部已入库的作品都已经关联了至少一位演员。"
                        >
                            <template #icon><n-icon :component="CheckmarkCircleOutline" :size="24" /></template>
                        </EmptyState>
                        <MissingAssign v-else :works="missing" @bound="onGovernanceMutated" />
                    </div>
                    <div v-else class="gov-pane">
                        <div v-if="!unknownLoaded" class="hide-none">正在读取…</div>
                        <EmptyState
                            v-else-if="!notInLibrary.length"
                            variant="inline"
                            class="unknown-empty"
                            title="缓存里没有「认得出番号但未入库」的目录 —— 都已经入库了"
                        />
                        <div v-else class="unknown-grid">
                            <div v-for="r in notInLibrary" :key="r.workKey" class="unknown-card">
                                <div class="uk-cover">
                                    <img v-if="r.coverThumb" :src="thumbUrl(r.coverThumb)" alt="" loading="lazy" decoding="async" />
                                    <div v-else class="uk-cover-none">
                                        <n-icon :component="FilmOutline" :size="24" />
                                        <span>无封面</span>
                                    </div>
                                </div>
                                <div class="uk-body">
                                    <div class="uk-head">
                                        <span class="mono uk-key" :title="r.workKey">{{ r.workKey }}</span>
                                        <button type="button" class="uk-btn" @click="openCreateMeta(r)">填写资料</button>
                                    </div>
                                    <span class="uk-loc" :title="r.locations[0]?.path">{{ locLine(r) }}</span>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </n-drawer-content>
        </n-drawer>

        <ActorAliasModal
            v-model:show="aliasShow"
            :actor-id="aliasFor?.actorId ?? ''"
            :actor-name="aliasFor?.canonicalName ?? ''"
            @merged="onAliasChanged"
        />
        <AvatarFillPanel
            v-model:show="taskPanelShow"
            :job="activeJob"
            @control="onControlJob"
            @retry="onRetryFailed"
            @skip="onSkipActors"
            @open-actor="openActorById"
        />
        <ActorEditModal v-model:show="newActorEditor" :actor="null" @saved="onActorCreated" />
        <WorkMetaEditModal
            v-model:show="unknownCreate.show"
            :work="null"
            :work-key="unknownCreate.workKey"
            :from-path="unknownCreate.fromPath"
            @saved="onUnknownMetaSaved"
        />
    </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch, type Component } from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import { NDrawer, NDrawerContent, NDropdown, NIcon, type DropdownOption } from 'naive-ui';
import {
    AddOutline,
    CalendarOutline,
    CheckmarkCircleOutline,
    ConstructOutline,
    DownloadOutline,
    EllipsisHorizontal,
    EyeOffOutline,
    FemaleOutline,
    FilmOutline,
    FunnelOutline,
    MaleOutline,
    PeopleOutline,
    SparklesOutline,
    SwapVerticalOutline,
    TimeOutline,
} from '@vicons/ionicons5';
import { SortNameAsc24 } from '@/components/icons/sort';
import EmptyState from '@/components/EmptyState.vue';
import FfSegment from '@/components/FfSegment/index.vue';
import WorkGridCanvas from '@/components/WorkPreview/WorkGridCanvas.vue';
import WorkMetaEditModal from '@/components/WorkPreview/WorkMetaEditModal.vue';
import useNotify from '@/hooks/useNotify';
import useProgressiveList from '@/hooks/useProgressiveList';
import { thumbUrl } from '@/utils/thumb';
import { menuIcon } from '@/utils/dropdown';
import ActorAliasModal from '@/views/Actors/ActorAliasModal.vue';
import ActorEditModal from '@/views/Actors/ActorEditModal.vue';
import ActorProfileView from '@/views/Actors/ActorProfileView.vue';
import AvatarFillPanel from '@/views/Actors/AvatarFillPanel.vue';
import MissingAssign from '@/views/Actors/MissingAssign.vue';
import SearchBox from '@/views/Actors/SearchBox.vue';
import { actorFaceUrl } from '@/views/Actors/actorFace';
import { openInFiles } from '@/views/FileFinder/target';
import { useGlobalHistory, type LibraryHistoryPayload } from '@/views/Shell/useGlobalHistory';
import { useShellHeader, SHELL_HEADER_SLOTS } from '@/views/Shell/useShellHeader';
import {
    controlAvatarFillJob,
    fetchAvatarFillJob,
    fetchMissingActorWorks,
    fetchWorksNotInLibrary,
    fillActorAvatars,
    setActorAvatarSkipApi,
    setActorWallHiddenApi,
    type ActorDetailRow,
    type ActorSummaryRow,
    type AvatarFillJobSnapshot,
    type LibraryFilterState,
    type LibrarySortMode,
    type LibraryTab,
    type MissingActorWorkRow,
    type NotInLibraryRow,
} from '@/api/library';
import ActiveFilterBar from './ActiveFilterBar.vue';
import LibraryFilterSidebar from './LibraryFilterSidebar.vue';
import { serializeLibraryFilter } from './filterState';
import { useLibraryState } from './useLibraryState';

const notify = useNotify();
const route = useRoute();
const router = useRouter();
const globalHistory = useGlobalHistory();
const { isOwner, registerHeader } = useShellHeader();
const isHeaderOwner = isOwner('library');

const pageActive = ref(true);
const sidebarCollapsed = ref(false);
const activeId = ref('');
/** 当前演员主页的主名 —— 只给顶栏面包屑用；名字由 ActorProfileView 取到后上报 */
const actorName = ref('');
const actorLoading = ref(false);
const profileRefreshTick = ref(0);
const actorProfileRef = ref<InstanceType<typeof ActorProfileView> | null>(null);
const workGridRef = ref<InstanceType<typeof WorkGridCanvas> | null>(null);
const sidebarRef = ref<InstanceType<typeof LibraryFilterSidebar> | null>(null);
const actorsBodyRef = ref<HTMLElement | null>(null);

let lastWorksScrollY = 0;
let lastActorsScrollY = 0;
let lastCursorKey = '';

const state = useLibraryState({
    onError: (err) => notify('error', '片库', String(err)),
});
const {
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
    refreshCurrentTab,
    setFilter,
    setQuery,
    removeChip,
    clearFilter,
    snapshotPayload,
    restoreFromHistory,
} = state;

const queryInput = ref('');
watch(() => filter.value.q ?? '', (val) => {
    if (queryInput.value !== val) queryInput.value = val;
});
watch(queryInput, (val) => {
    if ((filter.value.q ?? '') === val.trim()) return;
    setQuery(val);
});

const tabOptions = computed(() => [
    { label: '作品', value: 'works' },
    { label: '演员', value: 'actors' },
]);

const tabModel = computed<string>({
    get: () => tab.value,
    set: (next) => {
        const targetTab: LibraryTab = next === 'actors' ? 'actors' : 'works';
        if (targetTab === tab.value) return;
        pushHistoryEntry(targetTab);
        tab.value = targetTab;
        void refreshCurrentTab().then(() => globalHistory.markShown('library'));
    },
});

const SORT_DEFS: ReadonlyArray<{ label: string; key: LibrarySortMode; icon: Component }> = [
    { label: '发行日最新', key: 'release_desc', icon: CalendarOutline },
    { label: '发行日最早', key: 'release_asc', icon: TimeOutline },
    { label: '最新入库', key: 'created_desc', icon: DownloadOutline },
    { label: '番号升序', key: 'work_key_asc', icon: SortNameAsc24 },
];

const sortOptions = computed<DropdownOption[]>(() =>
    SORT_DEFS.map((o) => ({
        label: `${o.key === sort.value ? '✓ ' : ''}${o.label}`,
        key: o.key,
        icon: menuIcon(o.icon),
    })),
);

const currentSortLabel = computed(() => {
    const hit = SORT_DEFS.find((o) => o.key === sort.value);
    return `排序：${hit?.label ?? '发行日最新'}`;
});

function onSelectSort(key: string) {
    const mode = key as LibrarySortMode;
    if (sort.value === mode) return;
    sort.value = mode;
    void fetchWorks({ append: false });
}

// ── 历史记录同步 ──────────────────────────────────────────────────────────
function currentScrollY(): number {
    if (tab.value === 'works') return workGridRef.value?.getScrollTop() ?? lastWorksScrollY;
    return actorsBodyRef.value?.scrollTop ?? lastActorsScrollY;
}

function currentSnapshot(): LibraryHistoryPayload {
    return snapshotPayload(currentScrollY(), lastCursorKey, activeId.value);
}

function pushHistoryEntry(nextTab = tab.value, nextFilter = filter.value, nextActorId = activeId.value) {
    globalHistory.pushInPage('library', {
        kind: 'library',
        payload: {
            tab: nextTab,
            filterJson: serializeLibraryFilter(nextFilter),
            actorId: nextActorId || undefined,
            scrollY: 0,
            cursorKey: '',
            loadedCount: nextTab === 'works' ? Math.max(200, works.value.length) : undefined,
        },
    });
}

globalHistory.registerTrack('library', {
    snapshot: () => currentSnapshot(),
});

function onWorkGridScroll(y: number) {
    lastWorksScrollY = y;
}

function onActorsBodyScroll() {
    if (pageActive.value && actorsBodyRef.value) {
        lastActorsScrollY = actorsBodyRef.value.scrollTop;
    }
}

function onWorkCursorChange(key: string) {
    lastCursorKey = key;
}

function onSidebarFilterUpdate(next: LibraryFilterState) {
    setFilter(next);
    if (tab.value === 'works') lastWorksScrollY = 0;
    else lastActorsScrollY = 0;
}

function onRemoveChip(id: string) {
    removeChip(id);
}

function onClearFilter() {
    queryInput.value = '';
    clearFilter();
}

// ── 演员视角：已移出、性别筛选与渐进渲染 ──────────────────────────────────
const hideFilter = ref<'female' | 'male' | null>(null);
const hideFilterOptions = computed(() => [
    { label: '女', value: 'female' as const, count: actors.value.filter((a) => a.gender === 'female').length },
    { label: '男', value: 'male' as const, count: actors.value.filter((a) => a.gender === 'male').length },
]);
const hiddenShown = computed(() =>
    hideFilter.value ? actors.value.filter((a) => a.gender === hideFilter.value) : actors.value,
);
const shownActorsCount = computed(() =>
    actorScope.value === 'hidden' ? hiddenShown.value.length : actorsTotal.value,
);

function toggleHideFilter(g: 'female' | 'male') {
    hideFilter.value = hideFilter.value === g ? null : g;
}

watch(actors, (rows) => {
    const f = hideFilter.value;
    if (actorScope.value === 'hidden' && f && !rows.some((a) => a.gender === f)) {
        hideFilter.value = null;
    }
});

const { limit: actorLimit, sentinel: wallSentinel } = useProgressiveList(computed(() => actors.value.length));

function switchActorScope(scope: 'wall' | 'hidden') {
    if (actorScope.value === scope) return;
    actorScope.value = scope;
    hideFilter.value = null;
    if (actorsBodyRef.value) actorsBodyRef.value.scrollTop = 0;
    lastActorsScrollY = 0;
    void refreshCurrentTab();
}

function openActor(a: ActorSummaryRow) {
    openActorById(a.actorId);
}

/** 换人先清名：新演员的名字要等 ActorProfileView 取回，别让上一位的名字在顶栏闪一下 */
watch(activeId, () => {
    actorName.value = '';
});

function openActorById(actorId: string) {
    if (!actorId) return;
    lastActorsScrollY = actorsBodyRef.value?.scrollTop ?? lastActorsScrollY;
    pushHistoryEntry(tab.value, filter.value, actorId);
    activeId.value = actorId;
    void nextTick(() => globalHistory.markShown('library'));
}

function openActorFromWork(actorId: string) {
    openActorById(actorId);
}

function switchActor(actorId: string) {
    if (!actorId || actorId === activeId.value) return;
    pushHistoryEntry(tab.value, filter.value, actorId);
    activeId.value = actorId;
    if (route.query.id) void router.replace({ path: '/library' });
    void nextTick(() => globalHistory.markShown('library'));
}

async function closeActor() {
    activeId.value = '';
    if (route.query.id) void router.replace({ path: '/library' });
    await nextTick();
    if (actorsBodyRef.value) actorsBodyRef.value.scrollTop = lastActorsScrollY;
    void loadFacets();
    void refreshCurrentTab();
}

function jumpToLibraryFilter(nextFilter: LibraryFilterState) {
    pushHistoryEntry('works', nextFilter, '');
    activeId.value = '';
    if (route.query.id) void router.replace({ path: '/library' });
    queryInput.value = nextFilter.q ?? '';
    tab.value = 'works';
    lastWorksScrollY = 0;
    lastCursorKey = '';
    setFilter(nextFilter);
    void nextTick(() => {
        workGridRef.value?.scrollTo(0);
        globalHistory.markShown('library');
    });
}

function viewActorWorksInLibrary(actorId: string) {
    if (!actorId) return;
    jumpToLibraryFilter({ actors: { values: [actorId], mode: 'all' } });
}

function locateWorkInFiles(payload: { workKey: string; path: string; focusKey?: string }) {
    globalHistory.freezeSnapshot('library', currentSnapshot());
    openInFiles({
        kind: 'path',
        path: payload.path,
        focusKey: payload.focusKey,
        fromRoute: 'library',
    });
    void router.push('/');
}

async function restoreToWall(a: ActorSummaryRow) {
    try {
        await setActorWallHiddenApi(a.actorId, false);
        notify('success', '片库', `已将「${a.canonicalName}」恢复到演员墙`);
        void loadFacets();
        await refreshCurrentTab();
    } catch (e) {
        notify('error', '片库', String(e));
    }
}

function sexLabel(a: ActorSummaryRow): string {
    return a.gender === 'female' ? '女' : a.gender === 'male' ? '男' : '未定';
}

function sexTip(a: ActorSummaryRow): string {
    return `当前按「${sexLabel(a)}」记着，点一下改成「${a.gender === 'female' ? '男' : '女'}」`;
}

async function flipHiddenGender(a: ActorSummaryRow) {
    const next = a.gender === 'female' ? 'male' : 'female';
    try {
        await setActorWallHiddenApi(a.actorId, true, next);
        await refreshCurrentTab();
    } catch (e) {
        notify('error', '片库', String(e));
    }
}

// ── 入库治理（待分配 + 未入库） ──────────────────────────────────────────
const governanceOpen = ref(false);
const govTab = ref<'missing' | 'unknown'>('missing');
const missing = ref<MissingActorWorkRow[]>([]);
const notInLibrary = ref<NotInLibraryRow[]>([]);
const unknownLoaded = ref(false);

const govTabOptions = computed(() => [
    { label: '待分配', value: 'missing', badge: missing.value.length },
    { label: '未入库', value: 'unknown', badge: unknownLoaded.value ? notInLibrary.value.length : undefined },
]);
const governanceBadgeCount = computed(() => missing.value.length + notInLibrary.value.length);

async function reloadMissing() {
    try {
        missing.value = await fetchMissingActorWorks();
    } catch (e) {
        notify('error', '待分配', String(e));
    }
}

async function reloadNotInLibrary() {
    try {
        notInLibrary.value = await fetchWorksNotInLibrary();
    } catch (e) {
        notify('error', '未入库', String(e));
    } finally {
        unknownLoaded.value = true;
    }
}

async function reloadGovernance() {
    await Promise.all([reloadMissing(), reloadNotInLibrary()]);
}

function openGovernance(initialTab: 'missing' | 'unknown' = 'missing') {
    govTab.value = initialTab;
    governanceOpen.value = true;
    void reloadGovernance();
}

async function onGovernanceMutated() {
    await Promise.all([reloadGovernance(), loadFacets(), refreshCurrentTab()]);
}

const unknownCreate = ref({ show: false, workKey: '', fromPath: '' });
function openCreateMeta(row: NotInLibraryRow) {
    unknownCreate.value = { show: true, workKey: row.workKey, fromPath: row.locations[0]?.path ?? '' };
}
async function onUnknownMetaSaved() {
    await onGovernanceMutated();
}

function locLine(row: NotInLibraryRow): string {
    const loc = row.locations[0];
    if (!loc) return '位置未知';
    const base = `#${loc.label || loc.serial}/${loc.relPath}`;
    return row.locations.length > 1 ? `${base} +${row.locations.length - 1} 处` : base;
}

// ── 弹窗：新建演员 / 别名合并 / 补头像后台任务 ─────────────────────────────
const newActorEditor = ref(false);
const aliasShow = ref(false);
const aliasFor = ref<ActorDetailRow | null>(null);

function onMerge(actor: ActorDetailRow) {
    aliasFor.value = actor;
    aliasShow.value = true;
}

async function onAliasChanged(target: ActorDetailRow | null) {
    await Promise.all([loadFacets(), refreshCurrentTab()]);
    if (target) activeId.value = target.actorId;
    profileRefreshTick.value += 1;
}

function onActorCreated(actorId: string) {
    void loadFacets();
    void refreshCurrentTab();
    if (actorId) openActorById(actorId);
}

function onActorMutated() {
    void loadFacets();
    void refreshCurrentTab();
}

function onRemovedFromWall() {
    void closeActor();
}

function onWorkUpdated() {
    void loadFacets();
    void refreshCurrentTab();
    void reloadMissing();
}

const filling = ref(false);
const activeJob = ref<AvatarFillJobSnapshot | null>(null);
const taskPanelShow = ref(false);
const resultSeen = ref(true);
let jobTimer: number | undefined;
let lastObservedHits = 0;
let pollFails = 0;

const jobRunning = computed(() => activeJob.value?.status === 'running' || activeJob.value?.status === 'paused');
const showJobState = computed(() => jobRunning.value || (activeJob.value != null && !resultSeen.value));
const jobText = computed(() => {
    const j = activeJob.value;
    if (!j) return '';
    const p = j.progress;
    if (j.status === 'running' || j.status === 'paused') {
        const head = `${j.status === 'paused' ? '已暂停' : '补头像'} ${p.processed}/${p.total}`;
        return p.current ? `${head} · ${p.current}` : head;
    }
    return `补头像结果 · 命中 ${p.hits}/${p.total}`;
});

function onJobPillClick() {
    resultSeen.value = true;
    taskPanelShow.value = true;
}

function stopJobPoll() {
    window.clearTimeout(jobTimer);
    jobTimer = undefined;
}

async function pollJob(jobId: string) {
    stopJobPoll();
    try {
        const snap = await fetchAvatarFillJob(jobId);
        pollFails = 0;
        activeJob.value = snap;
        if (snap && snap.progress.hits > lastObservedHits) {
            lastObservedHits = snap.progress.hits;
            void refreshCurrentTab();
            profileRefreshTick.value += 1;
        }
        if (snap && (snap.status === 'running' || snap.status === 'paused')) {
            jobTimer = window.setTimeout(() => { void pollJob(jobId); }, 800);
            return;
        }
        if (snap) {
            notify(snap.status === 'error' ? 'error' : 'success', '片库', snap.message || '头像补齐已结束');
            void loadFacets();
            await refreshCurrentTab();
            profileRefreshTick.value += 1;
        }
    } catch {
        if (pollFails >= 5) return;
        pollFails += 1;
        jobTimer = window.setTimeout(() => { void pollJob(jobId); }, 800);
    }
}

async function startFill(opts: { ids?: string[]; scope?: 'wall' | 'hidden'; includeExisting?: boolean } = {}) {
    filling.value = true;
    lastObservedHits = 0;
    pollFails = 0;
    resultSeen.value = false;
    try {
        const res = await fillActorAvatars(opts.ids, opts.includeExisting ?? false, opts.scope);
        if (res.jobId) void pollJob(res.jobId);
        else notify('info', '片库', res.message || '没有需要补头像的演员');
    } catch (e) {
        notify('error', '片库', String(e));
    } finally {
        filling.value = false;
    }
}

const fillScope = computed<'wall' | 'hidden'>(() => (actorScope.value === 'hidden' ? 'hidden' : 'wall'));
const fillOne = (actorId: string) => startFill({ ids: [actorId] });
const fillHiddenAvatar = (a: ActorSummaryRow) => { void startFill({ ids: [a.actorId] }); };

async function onControlJob(act: 'pause' | 'resume' | 'cancel') {
    if (!activeJob.value) return;
    try {
        await controlAvatarFillJob(activeJob.value.id, act);
        void pollJob(activeJob.value.id);
    } catch (e) {
        notify('error', '片库', String(e));
    }
}

async function onRetryFailed(ids: string[]) {
    if (!ids.length) return;
    taskPanelShow.value = false;
    await startFill({ ids });
}

async function onSkipActors(ids: string[]) {
    if (!ids.length) return;
    try {
        await Promise.all(ids.map((id) => setActorAvatarSkipApi(id, true)));
        notify('success', '片库', `已标记 ${ids.length} 位不再自动补，墙上显示默认占位图`);
        await refreshCurrentTab();
    } catch (e) {
        notify('error', '片库', String(e));
    }
}

const wallMenuOptions = computed<DropdownOption[]>(() => {
    const scopeName = fillScope.value === 'hidden' ? '已移出' : '全部演员';
    const items: DropdownOption[] = [
        {
            label: jobRunning.value ? '补头像进行中…' : `补齐头像 · ${scopeName}`,
            key: 'fill-all',
            disabled: Boolean(filling.value || jobRunning.value),
            icon: menuIcon(SparklesOutline),
        },
        {
            label: '入库治理（待分配 / 未入库）',
            key: 'governance',
            icon: menuIcon(ConstructOutline),
        },
    ];
    if (tab.value === 'actors') {
        items.push({
            label: actorScope.value === 'hidden' ? '切回全部演员' : '查看已移出名单',
            key: 'toggle-hidden',
            icon: menuIcon(actorScope.value === 'hidden' ? PeopleOutline : EyeOffOutline),
        });
    }
    return items;
});

function onWallMenu(key: string) {
    if (key === 'fill-all') void startFill({ scope: fillScope.value });
    else if (key === 'governance') openGovernance('missing');
    else if (key === 'toggle-hidden') switchActorScope(actorScope.value === 'hidden' ? 'wall' : 'hidden');
}

// ── 跨页历史恢复与生命周期 ────────────────────────────────────────────────
async function applyHistoryPayload(payload: LibraryHistoryPayload) {
    activeId.value = payload.actorId ?? '';
    await restoreFromHistory(payload);
    await nextTick();
    if (!activeId.value) {
        if (payload.tab === 'works') {
            workGridRef.value?.scrollTo(payload.scrollY);
            lastWorksScrollY = payload.scrollY;
            if (payload.cursorKey) {
                workGridRef.value?.setCursorKey(payload.cursorKey);
                lastCursorKey = payload.cursorKey;
            }
        } else if (actorsBodyRef.value) {
            actorsBodyRef.value.scrollTop = payload.scrollY;
            lastActorsScrollY = payload.scrollY;
        }
    }
    globalHistory.markShown('library');
}

async function flushPendingRestore(): Promise<boolean> {
    const pending = globalHistory.consumePending('library');
    if (!pending || pending.kind !== 'library') return false;
    await applyHistoryPayload(pending.payload);
    return true;
}

watch(
    () => globalHistory.peekPending('library'),
    (pending) => {
        if (pending && pageActive.value) void flushPendingRestore();
    },
);

function openFromQuery() {
    const id = String(route.query.id ?? '');
    if (id) activeId.value = id;
}

onMounted(async () => {
    pageActive.value = true;
    void loadFacets();
    void reloadGovernance();
    if (await flushPendingRestore()) return;
    openFromQuery();
    if (!globalHistory.hasAny('library')) {
        globalHistory.pushInPage('library', {
            kind: 'library',
            payload: snapshotPayload(0, '', activeId.value),
        });
    }
    await refreshCurrentTab();
    globalHistory.markShown('library');
});

onBeforeRouteLeave(() => {
    if (pageActive.value) {
        globalHistory.freezeSnapshot('library', currentSnapshot());
    }
});

onActivated(async () => {
    pageActive.value = true;
    void loadFacets();
    void reloadGovernance();
    if (await flushPendingRestore()) return;
    openFromQuery();
    const saved = globalHistory.currentOf('library');
    await nextTick();
    if (saved?.kind === 'library' && !activeId.value) {
        if (tab.value === 'works' && saved.payload.scrollY > 0) {
            workGridRef.value?.scrollTo(saved.payload.scrollY);
            lastWorksScrollY = saved.payload.scrollY;
        } else if (tab.value === 'actors' && actorsBodyRef.value && saved.payload.scrollY > 0) {
            actorsBodyRef.value.scrollTop = saved.payload.scrollY;
            lastActorsScrollY = saved.payload.scrollY;
        }
    }
    globalHistory.unfreeze('library');
    await refreshCurrentTab();
    globalHistory.markShown('library');
});

onDeactivated(() => {
    pageActive.value = false;
    globalHistory.freezeSnapshot('library', currentSnapshot());
});

onBeforeUnmount(() => {
    stopJobPoll();
    state.clearQueryTimer();
});

registerHeader('library', {
    title: '片库',
    onRefresh: () => {
        if (activeId.value) {
            profileRefreshTick.value += 1;
            return;
        }
        void loadFacets();
        void reloadGovernance();
        void refreshCurrentTab();
    },
    refreshing: computed(() => (activeId.value ? actorLoading.value : tab.value === 'works' ? worksLoading.value : actorsLoading.value)),
    onBackShortcut: () => {
        if (sidebarRef.value?.isOverlayOpen()) {
            sidebarRef.value.closeOverlay();
            return true;
        }
        if (workGridRef.value?.isDetailOpen()) {
            return true;
        }
        if (aliasShow.value || taskPanelShow.value || newActorEditor.value || unknownCreate.value.show) {
            return true;
        }
        if (governanceOpen.value) {
            governanceOpen.value = false;
            return true;
        }
        if (activeId.value) {
            if (actorProfileRef.value?.hasOpenOverlay()) return true;
            void closeActor();
            return true;
        }
        return false;
    },
});
</script>

<style lang="less" scoped src="./styles/library.less"></style>
