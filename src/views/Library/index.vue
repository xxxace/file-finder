<template>
    <div class="lib-page">
        <ActorProfileView
            v-if="activeId"
            ref="actorProfileRef"
            :actor-id="activeId"
            :filling="jobRunning"
            :profile-filling="profileJobRunning"
            :profile-job-status="profileJob?.status ?? ''"
            :refresh-tick="profileRefreshTick"
            :header-owner="isHeaderOwner"
            @back="openActorWall"
            @merge="onMerge"
            @fill-avatar="fillOne"
            @fill-profile="fillProfileOne"
            @override-changed="onActorOverrideChanged"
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
                <button type="button" class="lib-crumb is-link" @click="openActorWall">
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
            <div v-if="tab === 'scrape'" class="scrape-head-bar" :title="scrapeWb.headerTitle.value">
                <n-icon class="scrape-head-icon" :size="14" :component="FilmOutline" />
                <span>{{ scrapeWb.headerTitle.value }}</span>
            </div>
            <ActiveFilterBar
                v-else
                :chips="chips"
                :total="tab === 'works' ? worksTotal : shownActorsCount"
                :title-prefix="tab === 'works' ? '片库 · 作品' : '片库 · 演员'"
                @remove="onRemoveChip"
                @clear="onClearFilter"
            />
        </Teleport>

        <Teleport v-if="isHeaderOwner && !activeId" :to="SHELL_HEADER_SLOTS.actions">
            <div v-if="tab === 'scrape'" class="head-acts">
                <button
                    type="button"
                    class="icon-menu-btn"
                    :class="{ 'is-on': !scrapeWb.railCollapsed.value }"
                    v-tip="scrapeWb.railCollapsed.value ? '展开任务与历史轨' : '收起任务与历史轨'"
                    aria-label="切换任务与历史轨"
                    @click="scrapeWb.railCollapsed.value = !scrapeWb.railCollapsed.value"
                >
                    <n-icon :component="MenuOutline" :size="16" />
                </button>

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

            </div>

            <div v-else class="head-acts">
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
                    v-if="scrapeWb.crossTabPill.value"
                    type="button"
                    class="scrape-pill"
                    :class="{ 'is-active': scrapeWb.crossTabPill.value.dot === 'active' }"
                    v-tip="'点击切到抓取工作台'"
                    @click="onScrapePillClick"
                >
                    <span class="scrape-pill-dot" :class="`is-${scrapeWb.crossTabPill.value.dot}`" />
                    <span class="job-text">{{ scrapeWb.crossTabPill.value.text }}</span>
                </button>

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
                    v-if="showProfileJobState"
                    type="button"
                    class="job-pill"
                    :class="{ 'is-paused': profileJob?.status === 'paused' }"
                    v-tip="'点击查看演员补资料详情'"
                    @click="onProfileJobPillClick"
                >
                    <span v-if="profileJobRunning" class="job-dot" />
                    <span class="job-text">{{ profileJobText }}</span>
                </button>

                <button
                    v-if="tab === 'actors'"
                    type="button"
                    class="head-btn"
                    v-tip="'从 minnano 补全演员资料'"
                    @click="openActorProfilePanel"
                >
                    <span>补资料</span>
                    <span v-if="profileBadgeCount > 0" class="head-badge">{{ profileBadgeCount }}</span>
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
                v-if="facetsReady && tab !== 'scrape'"
                ref="sidebarRef"
                :filter="filter"
                :facets="facets"
                :collapsed="sidebarCollapsed"
                :show-missing-flag="tab === 'works'"
                @update:filter="onSidebarFilterUpdate"
                @reset="onClearFilter"
            />

            <main class="lib-main">
                <ScrapeWorkbench
                    v-if="tab === 'scrape'"
                    :workbench="scrapeWb"
                    @open-work="openScrapeWorkDetail"
                    @open-actor="openActorById"
                    @view-works="viewScrapedWorks"
                    @go-files="goFilesForScan"
                />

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
                        :total="worksTotal"
                        :get-item="state.getWorkAt"
                        :index-of-key="state.indexOfWorkKey"
                        :data-version="worksVersion"
                        :ensure-index="state.ensureWorkIndex"
                        :loading="worksLoading"
                        :active="pageActive && !activeId && tab === 'works' && !governanceOpen"
                        :has-filter="hasFilter"
                        @visible-range="onWorkVisibleRange"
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

                <div v-show="tab === 'actors'" class="lib-actors-pane">
                    <VirtualGrid
                        ref="actorGridRef"
                        :items="actorGridItems"
                        :get-key="(a) => a.actorId"
                        :min-col-width="actorScope === 'wall' ? 120 : 140"
                        :max-cols="actorScope === 'wall' ? 8 : 6"
                        :row-height="actorRowHeight"
                        :gap-x="12"
                        :gap-y="12"
                        :padding-top="16"
                        :padding-right="18"
                        :padding-bottom="24"
                        :padding-left="18"
                        :overscan-rows="6"
                        :data-version="actorsDataVersion"
                        :slot-version="actorScope"
                        host-class="lib-actors-body"
                        @scroll="onActorsGridScroll"
                        @visible-range="onActorsVisibleRange"
                    >
                        <template #header>
                            <div class="lib-scope-bar">
                                <div class="lib-scope-pills" role="group" aria-label="演员视角名单">
                                    <button
                                        type="button"
                                        class="lib-scope-pill"
                                        :class="{ 'is-on': actorScope === 'wall' }"
                                        :aria-pressed="actorScope === 'wall'"
                                        @click="switchActorScope('wall')"
                                    >全部演员</button>
                                    <button
                                        type="button"
                                        class="lib-scope-pill"
                                        :class="{ 'is-on': actorScope === 'hidden' }"
                                        :aria-pressed="actorScope === 'hidden'"
                                        @click="switchActorScope('hidden')"
                                    >
                                        <n-icon :component="EyeOffOutline" :size="12" />
                                        <span>已移出</span>
                                    </button>
                                </div>
                            </div>

                            <div v-if="actorScope === 'hidden' && actors.length" class="hide-filter" role="group" aria-label="按性别筛选已移出的演员">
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
                        </template>

                        <template #empty>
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
                                    v-else
                                    class="empty-center"
                                    :title="hasFilter ? '没有匹配的演员' : '还没有入库演员'"
                                    :desc="hasFilter ? '试试调整搜索词或左侧筛选条件。' : '在文件页运行「补封面」或使用「片库抓取」后，演员会自动聚合到这里。'"
                                >
                                    <template #icon><n-icon :component="PeopleOutline" :size="24" /></template>
                                    <template v-if="hasFilter" #actions>
                                        <button type="button" class="ffo-btn ffo-btn--outline" @click="onClearFilter">清空筛选</button>
                                    </template>
                                </EmptyState>
                            </template>

                            <template v-else>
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
                                    :title="hasFilter ? '没有匹配的演员' : '没有移出的演员'"
                                    :desc="hasFilter
                                        ? '试试调整搜索词或筛选条件查看全部已移出的演员。'
                                        : '在演员主页的 ⋯ 菜单里可以把人「移出墙外」，之后都会出现在这里，随时能恢复。'"
                                >
                                    <template #icon><n-icon :component="EyeOffOutline" :size="24" /></template>
                                </EmptyState>

                                <div v-else class="hide-none">
                                    {{ `没有${hideFilter === 'female' ? '女' : '男'}演员` }}
                                </div>
                            </template>
                        </template>

                        <template #skeleton>
                            <div class="actor-card sk-card vg-sk-card" aria-hidden="true">
                                <div class="face sk" />
                                <div class="card-foot">
                                    <span class="sk sk-name" />
                                    <span class="sk sk-badge" />
                                </div>
                            </div>
                        </template>

                        <template #item="{ item: a, lightweight }">
                            <button
                                v-if="actorScope === 'wall'"
                                v-memo="[a, actorScope, lightweight]"
                                type="button"
                                class="actor-card"
                                @click="openActor(a)"
                            >
                                <div class="face">
                                    <div v-if="lightweight" class="face-sk" aria-hidden="true" />
                                    <img
                                        v-else-if="faceUrlOf(a)"
                                        :key="faceUrlOf(a)"
                                        :ref="mountThumbImg"
                                        :src="faceUrlOf(a)"
                                        alt=""
                                        decoding="async"
                                        @load="handleThumbLoad"
                                        @error="handleThumbError"
                                    />
                                    <div v-else class="face-placeholder">
                                        <span>{{ a.canonicalName.slice(0, 1) }}</span>
                                    </div>
                                </div>
                                <div class="card-foot">
                                    <span class="name" :title="a.canonicalName">{{ a.canonicalName }}</span>
                                    <span class="work-badge">{{ a.workCount }} 部</span>
                                </div>
                            </button>

                            <div v-else v-memo="[a, actorScope, lightweight]" class="actor-card">
                                <button type="button" class="off-open" @click="openActor(a)">
                                    <div class="face">
                                        <div v-if="lightweight" class="face-sk" aria-hidden="true" />
                                        <img
                                            v-else-if="faceUrlOf(a)"
                                            :key="faceUrlOf(a)"
                                            :ref="mountThumbImg"
                                            :src="faceUrlOf(a)"
                                            alt=""
                                            decoding="async"
                                            @load="handleThumbLoad"
                                            @error="handleThumbError"
                                        />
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
                                    v-if="!lightweight && !faceUrlOf(a)"
                                    type="button"
                                    class="face-fill"
                                    title="补这位的头像"
                                    aria-label="补这位的头像"
                                    @click="fillHiddenAvatar(a)"
                                >
                                    <n-icon :component="SparklesOutline" :size="12" />
                                </button>

                                <div v-if="lightweight" class="off-acts-sk" aria-hidden="true">
                                    <span class="sk-static sk-sex" />
                                    <span class="sk-static sk-restore" />
                                </div>
                                <div v-else class="off-acts">
                                    <button
                                        type="button"
                                        class="sex-tag sex-btn"
                                        :title="sexTip(a)"
                                        @click="flipHiddenGender(a)"
                                    >{{ sexLabel(a) }}</button>
                                    <button type="button" class="restore-btn" @click="restoreToWall(a)">恢复</button>
                                </div>
                            </div>
                        </template>
                    </VirtualGrid>
                </div>
            </main>
        </div>

        <n-drawer v-model:show="governanceOpen" placement="right" :width="920">
            <n-drawer-content title="入库治理" closable>
                <div class="gov-body">
                    <div class="gov-head-bar">
                        <FfSegment v-model="govTab" :options="govTabOptions" />
                        <button
                            v-if="govTab === 'unknown' && notInLibrary.length > 0"
                            type="button"
                            class="gov-batch-btn"
                            @click="jumpToScrapeNotInLibrary"
                        >
                            批量去抓取 ({{ notInLibrary.length }})
                        </button>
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
        <ActorProfilePanel
            v-model:show="profilePanelShow"
            :job="profileJob"
            :scan="profileScan"
            :pending-items="profilePendingItems"
            :interrupted-job="profileInterruptedJob"
            :loading="profileScanLoading"
            :acting="profileJobActing"
            @start="startActorProfileBatch"
            @resume-interrupted="resumeActorProfileInterrupted"
            @delete-interrupted="deleteActorProfileInterrupted"
            @control="onControlProfileJob"
            @pick-candidate="onPickProfileCandidate"
            @save-manual-url="onSaveProfileManualUrl"
            @research-word="onResearchProfileWord"
            @deprecate="onDeprecateProfileActor"
            @open-actor="openActorById"
            @refresh-scan="reloadActorProfileState"
        />
        <ActorEditModal v-model:show="newActorEditor" :actor="null" @saved="onActorCreated" />
        <WorkMetaEditModal
            v-model:show="unknownCreate.show"
            :work="null"
            :work-key="unknownCreate.workKey"
            :from-path="unknownCreate.fromPath"
            @saved="onUnknownMetaSaved"
        />

        <!-- 抓取工作台页内作品详情浮层（不打断盯盘上下文） -->
        <WorkDetailOverlay
            :show="scrapeDetailOpen"
            :src="scrapeDetailSrc"
            :name="scrapeDetailKey"
            :index="scrapeDetailIndex"
            :total="scrapeDetailTotal"
            :zoom="scrapeZoomScale"
            :work="scrapeDetailWork"
            :loading="scrapeDetailLoading"
            :bursting="scrapeBursting"
            :burst-chain="scrapeBurstChain"
            :burst-dir="scrapeBurstDir"
            :step-seq="scrapeStepSeq"
            :keys-paused="scrapeDetailKeysPaused"
            :show-locate="false"
            @close="closeScrapeDetail"
            @prev="(repeat) => stepScrapeDetail(-1, repeat)"
            @next="(repeat) => stepScrapeDetail(1, repeat)"
            @zoom="stepScrapeZoom"
            @open-actor="openActorFromScrapeDetail"
            @click-tag="(v) => jumpFromScrapeDetailFilter({ tags: { values: [v], mode: 'all' } })"
            @click-studio="(v) => jumpFromScrapeDetailFilter({ studios: [v] })"
            @click-series="(v) => jumpFromScrapeDetailFilter({ series: [v] })"
            @click-year="(v) => jumpFromScrapeDetailFilter({ years: [v] })"
            @click-director="(v) => jumpFromScrapeDetailFilter({ directors: [v] })"
            @locate-in-files="locateScrapeWorkInFiles"
            @refresh-work="scrapeDetailKey && loadScrapeDetailByKey(scrapeDetailKey)"
            @edit-actors="openScrapeActorEditor"
            @edit-meta="scrapeMetaEditor = true"
        />
        <WorkEditModals
            :actor-editor="scrapeActorEditor"
            :meta-editor="scrapeMetaEditor"
            :work="scrapeDetailWork"
            @update:meta-editor="scrapeMetaEditor = $event"
            @saved="reloadScrapeDetail"
        />
    </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch, type Component } from 'vue';
import { onBeforeRouteLeave, useRoute, useRouter } from 'vue-router';
import { ipcRenderer } from 'electron';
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
    MenuOutline,
    PeopleOutline,
    SparklesOutline,
    SwapVerticalOutline,
    TimeOutline,
} from '@vicons/ionicons5';
import { SortNameAsc24 } from '@/components/icons/sort';
import EmptyState from '@/components/EmptyState.vue';
import FfSegment, { type FfSegmentOption } from '@/components/FfSegment/index.vue';
import VirtualGrid from '@/components/VirtualGrid.vue';
import WorkDetailOverlay from '@/components/WorkPreview/WorkDetailOverlay.vue';
import WorkEditModals from '@/components/WorkPreview/WorkEditModals.vue';
import WorkGridCanvas from '@/components/WorkPreview/WorkGridCanvas.vue';
import WorkMetaEditModal from '@/components/WorkPreview/WorkMetaEditModal.vue';
import { locateInFiles } from '@/components/WorkPreview/locationTarget';
import { useBurstStep } from '@/components/WorkPreview/useBurstStep';
import { useImagePreload } from '@/components/WorkPreview/useImagePreload';
import { useSharpLoader } from '@/components/WorkPreview/useSharpLoader';
import { useWorkDetailSession } from '@/components/WorkPreview/useWorkDetailSession';
import { useZoomScale } from '@/components/WorkPreview/useZoomScale';
import useConfirm from '@/hooks/useConfirm';
import useNotify from '@/hooks/useNotify';
import { useAssistantJob } from '@/hooks/useAssistantJob';
import type { JobSnapshot } from '@/hooks/jobTypes';
import { ApiError, apiUrl } from '@/utils/request';
import { previewUrl, thumbUrl } from '@/utils/thumb';
import { clearThumbPrefetch, handleThumbError, handleThumbLoad, mountThumbImg, prefetchPayloadThumbs } from '@/utils/thumbPipeline';
import type { VirtualGridExpose, VirtualRangePayload } from '@/utils/virtualGrid';
import { menuIcon } from '@/utils/dropdown';
import ActorAliasModal from '@/views/Actors/ActorAliasModal.vue';
import ActorEditModal from '@/views/Actors/ActorEditModal.vue';
import ActorProfilePanel from '@/views/Actors/ActorProfilePanel.vue';
import ActorProfileView from '@/views/Actors/ActorProfileView.vue';
import AvatarFillPanel from '@/views/Actors/AvatarFillPanel.vue';
import MissingAssign from '@/views/Actors/MissingAssign.vue';
import SearchBox from '@/views/Actors/SearchBox.vue';
import { actorFaceUrl } from '@/views/Actors/actorFace';
import { openInFiles } from '@/views/FileFinder/target';
import { targetPath, useGlobalHistory, type LibraryHistoryPayload } from '@/views/Shell/useGlobalHistory';
import { RAIL_PATHS } from '@/views/Shell/nav';
import { useShellHeader, SHELL_HEADER_SLOTS } from '@/views/Shell/useShellHeader';
import {
    deleteScrapeJobs,
    fetchAssistantJobs,
    fetchPendingActorProfiles,
    fetchScrapeJobs,
    restoreScrapeJobs,
    saveActorProfileOverride,
    scanActorProfiles,
    startActorProfileJob,
} from '@/api/assistant';
import {
    controlAvatarFillJob,
    fetchActor,
    fetchAvatarFillJob,
    fetchMissingActorWorks,
    fetchWorkDetail,
    fetchWorksNotInLibrary,
    fillActorAvatars,
    queryLibraryWorks,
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
    type WorkLocationRow,
} from '@/api/library';
import type {
    ActorProfileOptions,
    ActorProfilePendingItem,
    ActorProfileRow,
    ActorProfileScanResponse,
    ScrapeJobRecord,
} from '../../../shared/contracts';
import ActiveFilterBar from './ActiveFilterBar.vue';
import LibraryFilterSidebar from './LibraryFilterSidebar.vue';
import { serializeLibraryFilter } from './filterState';
import ScrapeWorkbench from './scrape/ScrapeWorkbench.vue';
import { useScrapeWorkbench } from './scrape/useScrapeWorkbench';
import { useLibraryState } from './useLibraryState';

const notify = useNotify();
const dialog = useConfirm();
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
const actorGridRef = ref<VirtualGridExpose | null>(null);
const sidebarRef = ref<InstanceType<typeof LibraryFilterSidebar> | null>(null);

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
    worksTotal,
    worksLoading,
    worksVersion,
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
    if ((filter.value.q ?? '').trim() === val.trim()) return;
    setQuery(val);
    if (tab.value === 'works') {
        workGridRef.value?.scrollTo(0);
        lastWorksScrollY = 0;
    } else if (tab.value === 'actors') {
        actorGridRef.value?.scrollTo(0);
        lastActorsScrollY = 0;
    }
});

const tabOptions = computed<FfSegmentOption[]>(() => [
    { label: '作品', value: 'works' },
    { label: '演员', value: 'actors' },
    { label: '抓取', value: 'scrape', dot: scrapeWb.crossTabPill.value?.dot },
]);

const tabModel = computed<string>({
    get: () => tab.value,
    set: (next) => {
        const targetTab: LibraryTab = next === 'actors' ? 'actors' : next === 'scrape' ? 'scrape' : 'works';
        if (targetTab === tab.value) return;
        state.clearQueryTimer();
        clearThumbPrefetch('library-actors');
        pushHistoryEntry(targetTab, filter.value, '', targetTab === 'scrape' ? scrapeWb.activeJobId.value : undefined);
        tab.value = targetTab;
        if (targetTab === 'scrape') {
            scrapeWb.markScrapeTabViewed();
            void nextTick(() => globalHistory.markShown('library'));
            return;
        }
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
    workGridRef.value?.scrollTo(0);
    lastWorksScrollY = 0;
    void fetchWorks();
}

// ── 历史记录同步 ──────────────────────────────────────────────────────────
function currentScrollY(): number {
    if (tab.value === 'works') return workGridRef.value?.getScrollTop() ?? lastWorksScrollY;
    return actorGridRef.value?.getScrollTop() ?? lastActorsScrollY;
}

function currentSnapshot(): LibraryHistoryPayload {
    return snapshotPayload(currentScrollY(), lastCursorKey, activeId.value, scrapeWb.activeJobId.value);
}

function pushHistoryEntry(
    nextTab = tab.value,
    nextFilter = filter.value,
    nextActorId = activeId.value,
    nextScrapeJobId = nextTab === 'scrape' ? scrapeWb.activeJobId.value : undefined,
) {
    globalHistory.pushInPage('library', {
        kind: 'library',
        payload: {
            tab: nextTab,
            filterJson: serializeLibraryFilter(nextFilter),
            actorId: nextActorId || undefined,
            ...(nextTab === 'scrape' ? { scrapeJobId: nextScrapeJobId ?? '' } : {}),
            scrollY: 0,
            cursorKey: '',
        },
    });
}

globalHistory.registerTrack('library', {
    snapshot: () => currentSnapshot(),
});

function onWorkVisibleRange(payload: VirtualRangePayload) {
    state.ensureVisibleWorkRange(payload.startIndex, payload.endIndex, payload.isFastScrolling);
}

function onWorkGridScroll(y: number) {
    lastWorksScrollY = y;
}

function onActorsGridScroll(y: number) {
    if (pageActive.value) {
        lastActorsScrollY = y;
    }
}

function onActorsVisibleRange(payload: VirtualRangePayload) {
    prefetchPayloadThumbs('library-actors', payload, (idx) => {
        const a = actorGridItems.value[idx];
        return a ? faceUrlOf(a) || undefined : undefined;
    });
}

function onWorkCursorChange(key: string) {
    lastCursorKey = key;
}

function onSidebarFilterUpdate(next: LibraryFilterState) {
    setFilter(next);
    if (tab.value === 'works') {
        workGridRef.value?.scrollTo(0);
        lastWorksScrollY = 0;
    } else {
        actorGridRef.value?.scrollTo(0);
        lastActorsScrollY = 0;
    }
}

function onRemoveChip(id: string) {
    removeChip(id);
    if (tab.value === 'works') {
        workGridRef.value?.scrollTo(0);
        lastWorksScrollY = 0;
    } else {
        actorGridRef.value?.scrollTo(0);
        lastActorsScrollY = 0;
    }
}

function onClearFilter() {
    queryInput.value = '';
    clearFilter();
    if (tab.value === 'works') {
        workGridRef.value?.scrollTo(0);
        lastWorksScrollY = 0;
    } else {
        actorGridRef.value?.scrollTo(0);
        lastActorsScrollY = 0;
    }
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

const actorGridItems = computed(() =>
    actorScope.value === 'wall' ? actors.value : hiddenShown.value,
);

const faceUrlCache = new WeakMap<(typeof actorGridItems.value)[number], string>();
function faceUrlOf(a: (typeof actorGridItems.value)[number]): string {
    const hit = faceUrlCache.get(a);
    if (hit !== undefined) return hit;
    const url = actorFaceUrl(a) || '';
    faceUrlCache.set(a, url);
    return url;
}

const actorsDataSeq = ref(0);
watch(actorGridItems, () => { actorsDataSeq.value += 1; });

const actorsDataVersion = computed(() => {
    const list = actorGridItems.value;
    const first = list[0];
    return `${actorScope.value}:${hideFilter.value}:${actorsDataSeq.value}:${list.length}:${first ? first.actorId : ''}:${filter.value.q ?? ''}`;
});

const actorRowHeight = ({ colWidth }: { colWidth: number }) =>
    Math.round(colWidth + (actorScope.value === 'wall' ? 30 : 62));

function switchActorScope(scope: 'wall' | 'hidden') {
    if (actorScope.value === scope) return;
    actorScope.value = scope;
    hideFilter.value = null;
    actorGridRef.value?.scrollTo(0);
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

/**
 * `?id=` 只描述"从外部直链落到哪位演员"。用户自己一开始导航，它就不再成立 ——
 * 不清掉的话 F5 会回到最初那位，看起来像"换了个人又被拽回去"。
 */
function dropActorQuery() {
    if (route.query.id) void router.replace({ path: '/library' });
}

function openActorById(actorId: string) {
    if (!actorId || actorId === activeId.value) return;
    lastActorsScrollY = actorGridRef.value?.getScrollTop() ?? lastActorsScrollY;
    pushHistoryEntry(tab.value, filter.value, actorId);
    activeId.value = actorId;
    dropActorQuery();
    void nextTick(() => globalHistory.markShown('library'));
}

function openActorFromWork(actorId: string) {
    openActorById(actorId);
}

function switchActor(actorId: string) {
    if (!actorId || actorId === activeId.value) return;
    pushHistoryEntry(tab.value, filter.value, actorId);
    activeId.value = actorId;
    dropActorQuery();
    void nextTick(() => globalHistory.markShown('library'));
}

/**
 * 历史后退一步 —— 页内与跨页**共用这一份**。
 *
 * ⚠️ 跨页时 `step` 只改了状态机，地址栏得这里自己搬（`ShellHeader.onStep`
 * 才是那个出口，绕过它就变成"状态说已到 files、页面还停在片库"）。
 */
async function stepBack() {
    // 只在"退完仍留在本页"时清 `?id=`：跨页时地址栏马上被 push 覆盖，
    // 再发一次 `replace` 会和它同一拍竞争，白抖一次路由。
    if (globalHistory.peekBack('library')?.kind === 'library') dropActorQuery();
    const res = globalHistory.step(-1);
    if (!res) return;
    if (res.crossRoute) {
        // 落点先问节点自带的地址（有子路由的目的地靠它回到那一屏），再回落入口表
        const fallback = (RAIL_PATHS as Record<string, string>)[res.route] ?? '/';
        void router.push(targetPath(res.target) ?? fallback);
        return;
    }
    // 自己同步消费，不等 `peekPending` 的 watcher —— 那条只是补漏，
    // 主路径必须闭环，否则这一步后退可能被静默丢掉（表现：点了没反应）。
    await flushPendingRestore();
}

/** 就地把这一屏切成演员墙（不动游标）：在这里，墙不是"用户走过的一屏"，不占历史格 */
async function showWall() {
    globalHistory.replaceCurrent('library', { actorId: undefined });
    activeId.value = '';
    await nextTick();
    if (tab.value === 'works') workGridRef.value?.syncMeasure();
    actorGridRef.value?.syncMeasure();
    actorGridRef.value?.scrollTo(lastActorsScrollY);
    void loadFacets();
    void refreshCurrentTab();
}

/**
 * 演员详情的"后退" —— 判据是**历史里有没有上一步**，不是"上一步是不是本页"。
 *
 * 跨页传送进来的详情（文件页点演员 chip）前驱是一条 `files` 节点：那里也必须
 * `step`。只改屏不动游标的版本会让后退序列凭空多出一格没人访问过的演员墙
 * （用户要按两次才回得到文件页），而且清空 `actorId` 的那一帧一旦被快照合并，
 * "前进"就再也回不到这位演员了。
 */
async function closeActor() {
    if (globalHistory.canBackOf('library')) {
        await stepBack();
        return;
    }
    // 没有前驱（`?id=` 直链冷启动 / 左轨首次进来）：只能就地切墙。
    dropActorQuery();
    await showWall();
}

/**
 * 顶栏面包屑「片库」—— 去**层级父级**，不是后退。
 *
 * 两者只在"从墙点进详情"时重合（那时上一步就是墙，走 `step(-1)` 还能用"前进"
 * 回到这位演员）；跨页传送进来时上一步是文件页 —— 后退该回文件页，而点「片库」
 * 必须落在墙上。共用一个函数就是拿"撤销导航"去实现"回父级"。
 */
function openActorWall() {
    const back = globalHistory.peekBack('library');
    if (back?.kind === 'library' && !back.payload.actorId) {
        void stepBack();
        return;
    }
    dropActorQuery();
    void showWall();
}

function jumpToLibraryFilter(nextFilter: LibraryFilterState) {
    pushHistoryEntry('works', nextFilter, '');
    activeId.value = '';
    dropActorQuery();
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
        state.invalidateAllCaches();
        void loadFacets();
        await refreshCurrentTab({ force: true });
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
        state.invalidateAllCaches();
        await refreshCurrentTab({ force: true });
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
    state.invalidateAllCaches();
    await Promise.all([reloadGovernance(), loadFacets(), refreshCurrentTab({ force: true }), reloadActorProfileState()]);
    profileRefreshTick.value += 1;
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
    state.invalidateAllCaches();
    await Promise.all([loadFacets(), refreshCurrentTab({ force: true }), reloadActorProfileState()]);
    if (target) activeId.value = target.actorId;
    profileRefreshTick.value += 1;
}

function onActorCreated(actorId: string) {
    state.invalidateAllCaches();
    void loadFacets();
    void refreshCurrentTab({ force: true });
    void reloadActorProfileState();
    if (actorId) openActorById(actorId);
}

function onActorMutated() {
    state.invalidateAllCaches();
    void loadFacets();
    void refreshCurrentTab({ force: true });
    void reloadActorProfileState();
}

function onRemovedFromWall() {
    state.invalidateAllCaches();
    void loadFacets();
    void reloadActorProfileState();
    void closeActor();
}

function onWorkUpdated() {
    state.invalidateAllCaches();
    void loadFacets();
    void refreshCurrentTab({ force: true });
    void reloadMissing();
    void reloadActorProfileState();
    profileRefreshTick.value += 1;
}

const filling = ref(false);
const activeJob = ref<AvatarFillJobSnapshot | null>(null);
const taskPanelShow = ref(false);
const resultSeen = ref(true);
let jobTimer: number | undefined;
let jobPollRun = 0;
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
    // 作废在飞轮询：停止后旧响应不得再写 activeJob / 排下一拍
    jobPollRun += 1;
    window.clearTimeout(jobTimer);
    jobTimer = undefined;
}

async function pollJob(jobId: string) {
    stopJobPoll();
    const run = jobPollRun;
    try {
        const snap = await fetchAvatarFillJob(jobId);
        if (run !== jobPollRun) return;
        pollFails = 0;
        activeJob.value = snap;
        if (snap && snap.progress.hits > lastObservedHits) {
            lastObservedHits = snap.progress.hits;
            state.invalidateAllCaches();
            void refreshCurrentTab({ force: true });
            profileRefreshTick.value += 1;
        }
        if (snap && (snap.status === 'running' || snap.status === 'paused')) {
            jobTimer = window.setTimeout(() => { void pollJob(jobId); }, 800);
            return;
        }
        if (snap) {
            notify(snap.status === 'error' ? 'error' : 'success', '片库', snap.message || '头像补齐已结束');
            state.invalidateAllCaches();
            void loadFacets();
            await refreshCurrentTab({ force: true });
            if (run !== jobPollRun) return;
            profileRefreshTick.value += 1;
        }
    } catch {
        if (run !== jobPollRun) return;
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

// ── minnano 演员资料补全任务（与头像补全完全独立，互不阻塞）──────────────────
const profilePanelShow = ref(false);
const profileResultSeen = ref(true);
const profileScanLoading = ref(false);
const profileScan = ref<ActorProfileScanResponse | null>(null);
const profilePendingItems = ref<ActorProfilePendingItem[]>([]);
const profileInterruptedJob = ref<ScrapeJobRecord<ActorProfileOptions> | null>(null);
let profileObservedHits = 0;
let profileObservedProcessed = 0;

const {
    job: profileJob,
    acting: profileJobActing,
    track: trackProfileJob,
    pause: pauseProfileJob,
    resume: resumeProfileJob,
    stop: stopProfileJob,
    detach: detachProfileJob,
} = useAssistantJob<ActorProfileRow>(
    (settled) => {
        notify(
            settled.status === 'error' ? 'error' : 'success',
            '演员资料',
            settled.message || '演员资料补全已结束',
        );
        state.invalidateAllCaches();
        void loadFacets();
        void refreshCurrentTab({ force: true });
        profileRefreshTick.value += 1;
        void reloadActorProfileState();
        void syncActorProfileJobsFromServer();
    },
    (msg) => notify('error', '演员资料', msg),
);

const profileJobRunning = computed(
    () => profileJob.value?.status === 'running' || profileJob.value?.status === 'paused',
);
const showProfileJobState = computed(
    () => profileJobRunning.value || (profileJob.value != null && !profileResultSeen.value),
);
const profileJobText = computed(() => {
    const j = profileJob.value;
    if (!j) return '';
    const p = j.progress;
    if (j.status === 'running' || j.status === 'paused') {
        const head = `${j.status === 'paused' ? '补资料已暂停' : '补资料'} ${p.processed}/${p.total}`;
        return p.current ? `${head} · ${p.current}` : head;
    }
    return `补资料结果 · 命中 ${p.hits}/${p.total}`;
});
const profileBadgeCount = computed(() => {
    // 未消费 override 同时计入 pending 桶与待处理列表，按 actorId 去重避免重复计数
    const ids = new Set<string>();
    for (const c of profileScan.value?.candidates ?? []) {
        if (c.bucket === 'pending') ids.add(c.actorId);
    }
    for (const item of profilePendingItems.value) ids.add(item.actorId);
    return ids.size;
});

watch(
    () => profileJob.value?.progress.processed ?? 0,
    (processed) => {
        if (processed > profileObservedProcessed) {
            profileObservedProcessed = processed;
            void reloadActorProfileState();
        }
    },
);

watch(
    () => profileJob.value?.progress.hits ?? 0,
    (hits) => {
        if (hits > profileObservedHits) {
            profileObservedHits = hits;
            state.invalidateAllCaches();
            void loadFacets();
            void refreshCurrentTab({ force: true });
            profileRefreshTick.value += 1;
        }
    },
);

watch(
    () => profileJob.value?.status ?? '',
    (status, prev) => {
        if (status === 'paused' && prev !== 'paused') {
            void reloadActorProfileState();
            const msg = profileJob.value?.message;
            if (msg) {
                profileResultSeen.value = true;
                if (!profilePanelShow.value) profilePanelShow.value = true;
                notify('info', '演员资料', msg);
            }
        }
    },
);

async function reloadActorProfileState() {
    profileScanLoading.value = true;
    try {
        const [scanRes, pendingRes] = await Promise.all([
            scanActorProfiles(),
            fetchPendingActorProfiles(),
        ]);
        profileScan.value = scanRes;
        profilePendingItems.value = pendingRes.items ?? [];
    } catch {
        // 静默兜底
    } finally {
        profileScanLoading.value = false;
    }
}

async function syncActorProfileJobsFromServer() {
    try {
        const [liveRes, interruptedRes] = await Promise.all([
            fetchAssistantJobs<JobSnapshot<ActorProfileRow>>(),
            fetchScrapeJobs<ActorProfileOptions>(['interrupted'], 5, 'actor-profile-http'),
        ]);
        const live = (liveRes?.jobs ?? []).find(
            (j) => j.kind === 'actor-profile-http' && (j.status === 'running' || j.status === 'paused'),
        );
        if (live) {
            if (profileJob.value?.id !== live.id || !profileJobRunning.value) {
                profileObservedHits = live.progress.hits;
                profileObservedProcessed = live.progress.processed;
                trackProfileJob(live.id);
            }
        } else if (profileJobRunning.value) {
            // 服务端已无活任务（例如在后台跑完或重启转为 interrupted），主动对账释放前端状态
            detachProfileJob();
            state.invalidateAllCaches();
            void loadFacets();
            void refreshCurrentTab({ force: true });
            profileRefreshTick.value += 1;
            void reloadActorProfileState();
        }
        profileInterruptedJob.value = interruptedRes?.jobs?.[0] ?? null;
    } catch {
        // 服务端未就绪时静默
    }
}

function openActorProfilePanel() {
    profileResultSeen.value = true;
    profilePanelShow.value = true;
    void reloadActorProfileState();
    void syncActorProfileJobsFromServer();
}

function onProfileJobPillClick() {
    openActorProfilePanel();
}

async function launchActorProfileJobWithConflictAttach(opts: ActorProfileOptions) {
    profileObservedHits = 0;
    profileObservedProcessed = 0;
    profileResultSeen.value = false;
    try {
        const res = await startActorProfileJob(opts);
        if (res.jobId) {
            profileInterruptedJob.value = null;
            trackProfileJob(res.jobId);
        } else {
            notify('info', '演员资料', res.message || '没有需要补资料的演员');
            void reloadActorProfileState();
        }
    } catch (e) {
        if (e instanceof ApiError && e.status === 409 && e.jobId) {
            trackProfileJob(e.jobId);
            profilePanelShow.value = true;
            notify('info', '演员资料', '已有演员补资料任务在进行，已为你接入');
            return;
        }
        notify('error', '演员资料', String(e));
    }
}

async function startActorProfileBatch(opts: ActorProfileOptions) {
    await launchActorProfileJobWithConflictAttach(opts);
}

async function resumeActorProfileInterrupted(jobId: string) {
    await launchActorProfileJobWithConflictAttach({ resumeJobId: jobId });
}

function deleteActorProfileInterrupted(jobId: string) {
    const job = profileInterruptedJob.value;
    const progressHint = job ? `（进度 ${job.processed} / ${job.total}）` : '';
    dialog.warning({
        title: '删除这条演员抓取记录？',
        content:
            `将移除演员资料补全的中断任务记录${progressHint}。` +
            '已入库的演员资料与抓取原始档案（scrape_archives）不会被删除。',
        positiveText: '删除',
        negativeText: '取消',
        maskClosable: false,
        async onPositiveClick() {
            try {
                const res = await deleteScrapeJobs([jobId]);
                const deletedIds = res?.deletedIds ?? [];
                if (!deletedIds.length) return;
                if (profileInterruptedJob.value?.jobId === jobId) {
                    profileInterruptedJob.value = null;
                }
                notify('info', '已删除演员抓取记录', '7 秒内可点击撤销恢复', {
                    duration: 7000,
                    action: {
                        label: '撤销',
                        onClick: async () => {
                            try {
                                const r = await restoreScrapeJobs(deletedIds);
                                if (r?.restoredIds?.length) {
                                    await syncActorProfileJobsFromServer();
                                    notify('success', '已撤销删除', '已恢复演员断点任务记录');
                                }
                            } catch (e) {
                                notify('error', '撤销删除失败', String(e));
                            }
                        },
                    },
                });
            } catch (e) {
                notify('error', '删除任务记录失败', String(e));
            }
        },
    });
}

function onControlProfileJob(act: 'pause' | 'resume' | 'cancel') {
    if (act === 'pause') void pauseProfileJob();
    else if (act === 'resume') void resumeProfileJob();
    else void stopProfileJob();
}

async function fillProfileOne(actorId: string) {
    if (profileJobRunning.value) {
        openActorProfilePanel();
        return;
    }
    try {
        const detail = await fetchActor(actorId);
        const hasMinnanoRef = Boolean(detail?.siteRefs.some((r) => r.siteId === 'minnano'));
        const ov = detail?.override;
        // 有 override 人工线索时走普通模式按线索抓（优先级高于旧 ref 的 refresh）
        const hasOverrideClue = Boolean(ov && (ov.selectedMinnanoId || ov.manualUrl || ov.searchWord));
        await launchActorProfileJobWithConflictAttach({
            actorIds: [actorId],
            ...(hasMinnanoRef && !hasOverrideClue ? { refresh: true } : {}),
        });
    } catch (e) {
        notify('error', '演员资料', String(e));
    }
}

async function syncAllAfterActorMutation() {
    state.invalidateAllCaches();
    void loadFacets();
    void refreshCurrentTab({ force: true });
    profileRefreshTick.value += 1;
    await reloadActorProfileState();
}

async function onActorOverrideChanged() {
    await syncAllAfterActorMutation();
}

async function onPickProfileCandidate(payload: { actorId: string; minnanoId: string }) {
    try {
        await saveActorProfileOverride({
            actorId: payload.actorId,
            selectedMinnanoId: payload.minnanoId,
        });
        await syncAllAfterActorMutation();
        await launchActorProfileJobWithConflictAttach({ actorIds: [payload.actorId] });
    } catch (e) {
        notify('error', '演员资料', String(e));
    }
}

async function onSaveProfileManualUrl(payload: { actorId: string; manualUrl: string }) {
    try {
        await saveActorProfileOverride({
            actorId: payload.actorId,
            manualUrl: payload.manualUrl,
        });
        await syncAllAfterActorMutation();
        await launchActorProfileJobWithConflictAttach({ actorIds: [payload.actorId] });
    } catch (e) {
        notify('error', '演员资料', String(e));
    }
}

async function onResearchProfileWord(payload: { actorId: string; searchWord: string }) {
    try {
        await saveActorProfileOverride({
            actorId: payload.actorId,
            searchWord: payload.searchWord,
        });
        await syncAllAfterActorMutation();
        await launchActorProfileJobWithConflictAttach({ actorIds: [payload.actorId] });
    } catch (e) {
        notify('error', '演员资料', String(e));
    }
}

async function onDeprecateProfileActor(actorId: string) {
    try {
        await saveActorProfileOverride({ actorId, deprecated: true });
        notify('success', '演员资料', '已标记放弃，后续不再自动补');
        await syncAllAfterActorMutation();
    } catch (e) {
        notify('error', '演员资料', String(e));
    }
}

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
        state.invalidateAllCaches();
        await refreshCurrentTab({ force: true });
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
/**
 * 还原一屏片库：tab / 筛选 → 数据 → 滚动 → 光标环。
 *
 * **三条入口共用这一份**（后退/前进的 `pendingRestore`、左轨切回的 `currentOf`、
 * 页内传送都落到这里），否则就是"有时候记得、有时候不记得"——历史记录本身一直是完整的，
 * 缺的是恢复端各写各的。
 *
 * `force` 不留参数：鲜度由调用方决定 —— 先 `invalidateAllCaches()` 就是真请求，
 * 不 invalidate 就是命中查询桶。两条入口各自保留原来的语义：
 * - 后退/前进 = "回到刚才那一屏" ⇒ 不 invalidate，零请求、零骨架闪，环立刻打回去；
 * - 左轨切回 = "回来看最新" ⇒ 先 invalidate，代价是卡片重建。
 *
 * ⚠️ 顺序不能换：`restoreView` 必须排在刷新**之后** —— 刷新会重建卡片、把环冲掉，
 * 而 `restoreView` 自带轮询，能等新行挂上再把环与位置一起对回来。
 */
/**
 * 还原的**代次**：只有最新那次有资格落地。
 *
 * 连按两次 `←` 时，第一次的 `await restoreFromHistory(...)` 还没回来，第二次已经改写了
 * `tab`/`filter`/游标。第一次晚到后如果继续滚位置、再 `markShown`，就会把**上一次那屏的
 * 身份与滚动**写进**当前**节点（`markShown` 只按轨道标记，不看是哪一屏）——
 * 之后任何快照都会落到错的历史条目上。
 */
let restoreSeq = 0;

// ── 抓取工作台状态与页内作品详情 ──────────────────────────────────────────
const scrapeWb = useScrapeWorkbench({
    isTabActive: () => pageActive.value && !activeId.value && tab.value === 'scrape',
    onLibraryMutated: () => {
        state.invalidateAllCaches();
        void loadFacets();
        void reloadGovernance();
        if (tab.value !== 'scrape') {
            void refreshCurrentTab({ force: true });
        }
    },
    onNotify: (type, title, message, opts) => notify(type, title, message, opts),
    onConfirm: (opts) => dialog.warning({ ...opts, maskClosable: false }),
    onJobSelected: (jobId) => {
        if (tab.value === 'scrape' && pageActive.value && !activeId.value) {
            pushHistoryEntry('scrape', filter.value, '', jobId);
            void nextTick(() => globalHistory.markShown('library'));
        }
    },
});

interface ScrapePreviewEntry {
    key: string;
    workKey: string;
    coverThumb: string | null;
    coverPreview: string | null;
    coverUrl: string | null;
}

const scrapePreviewList = computed<ScrapePreviewEntry[]>(() => {
    if (!scrapeWb.activeJobId.value) return [];
    const out: ScrapePreviewEntry[] = [];
    for (const r of scrapeWb.filteredRows.value) {
        if (r.status !== 'ok' || !r.workKey) continue;
        out.push({
            key: r.writeRel || r.workKey,
            workKey: r.workKey,
            coverThumb: r.coverThumb,
            coverPreview: r.coverPreview,
            coverUrl: r.row?.coverUrl ?? null,
        });
    }
    return out;
});

const scrapeDetailOpen = ref(false);
const scrapeDetailKey = ref('');
const scrapeDetailCursorKey = ref('');
const scrapeSingleEntry = ref<ScrapePreviewEntry | null>(null);
const scrapeResolvedKey = ref('');
const scrapeResolvedSrc = ref('');

const scrapeCurrentEntry = computed<ScrapePreviewEntry | null>(() => {
    if (scrapeSingleEntry.value) return scrapeSingleEntry.value;
    const list = scrapePreviewList.value;
    if (!list.length) return null;
    const byCursor = scrapeDetailCursorKey.value
        ? list.find((it) => it.key === scrapeDetailCursorKey.value)
        : undefined;
    if (byCursor) return byCursor;
    return list.find((it) => it.workKey === scrapeDetailKey.value) ?? null;
});

const scrapeDetailIndex = computed(() => {
    if (scrapeSingleEntry.value) return 0;
    const cur = scrapeCurrentEntry.value;
    if (!cur) return 0;
    const idx = scrapePreviewList.value.indexOf(cur);
    return idx >= 0 ? idx : 0;
});

const scrapeDetailTotal = computed(() =>
    scrapeSingleEntry.value ? 1 : Math.max(1, scrapePreviewList.value.length),
);

const { zoomScale: scrapeZoomScale, resetZoom: resetScrapeZoom, stepZoom: stepScrapeZoom } = useZoomScale();
const {
    bursting: scrapeBursting,
    burstChain: scrapeBurstChain,
    burstDir: scrapeBurstDir,
    stepSeq: scrapeStepSeq,
    noteStep: noteScrapeStep,
    resetBurst: resetScrapeBurst,
} = useBurstStep();
let scrapeBurstWorkDirty = false;
const {
    sharpKey: scrapeSharpKey,
    sharpUrl: scrapeSharpUrl,
    sharpSrc: scrapeSharpSrc,
    schedule: scheduleScrapeSharp,
    cancel: cancelScrapeSharp,
    reset: resetScrapeSharp,
} = useSharpLoader(() => scrapeDetailKey.value);
const { warm: warmScrapePreload, clear: clearScrapePreload } = useImagePreload();

/** 当前抓取预览条目的大图地址；同一条目换封面后 URL 变了，旧 blob 必须作废 */
const scrapeDetailBigUrl = computed(() => {
    const entry = scrapeCurrentEntry.value;
    return entry?.coverPreview ? previewUrl(entry.coverPreview) : '';
});

function scrapePreviewBaseSrc(entry: ScrapePreviewEntry): string {
    if (entry.coverThumb) return thumbUrl(entry.coverThumb);
    if (entry.coverUrl) return apiUrl(`/assistant/preview?url=${encodeURIComponent(entry.coverUrl)}`);
    return '';
}

function scheduleScrapeSharpUpgrade(entry: ScrapePreviewEntry) {
    if (entry.coverPreview) {
        scheduleScrapeSharp(entry.workKey, previewUrl(entry.coverPreview));
    } else {
        resetScrapeSharp();
    }
}

const scrapeDetailSrc = computed(() => {
    const entry = scrapeCurrentEntry.value;
    if (!entry) return '';
    if (entry.coverPreview && scrapeSharpKey.value === entry.workKey
        && scrapeSharpUrl.value === scrapeDetailBigUrl.value && scrapeSharpSrc.value) {
        return scrapeSharpSrc.value;
    }
    if (scrapeResolvedKey.value === entry.workKey && scrapeResolvedSrc.value) {
        return scrapeResolvedSrc.value;
    }
    return scrapePreviewBaseSrc(entry);
});

const {
    work: scrapeDetailWork,
    loading: scrapeDetailLoading,
    actorEditor: scrapeActorEditor,
    metaEditor: scrapeMetaEditor,
    keysPaused: scrapeDetailKeysPaused,
    load: loadScrapeDetailByKey,
    clear: clearScrapeDetail,
    openActorEditor: openScrapeActorEditor,
    reloadDetail: reloadScrapeDetail,
} = useWorkDetailSession({
    fetcher: fetchWorkDetail,
    onUpdated: () => {
        onWorkUpdated();
        if (scrapeDetailKey.value) {
            void scrapeWb.loadCompareData(scrapeDetailKey.value, scrapeWb.selectedRow.value?.hitSite);
        }
    },
});

let scrapeCoverSeq = 0;
async function hydrateScrapeCoverFallback(entry: ScrapePreviewEntry) {
    if (entry.coverThumb || entry.coverPreview) return;
    const my = ++scrapeCoverSeq;
    try {
        const res = await queryLibraryWorks({ filter: { q: entry.workKey }, limit: 10 });
        if (my !== scrapeCoverSeq || !scrapeDetailOpen.value || scrapeDetailKey.value !== entry.workKey) return;
        const hit = res.items.find((it) => it.workKey === entry.workKey);
        const localSrc = hit?.coverPreview
            ? previewUrl(hit.coverPreview)
            : hit?.coverThumb
              ? thumbUrl(hit.coverThumb)
              : '';
        if (localSrc) {
            scrapeResolvedKey.value = entry.workKey;
            scrapeResolvedSrc.value = localSrc;
        }
    } catch {
        // 保持回退图
    }
}

function warmScrapeNeighbors(index: number) {
    if (scrapeSingleEntry.value) return;
    const list = scrapePreviewList.value;
    const total = list.length;
    if (total <= 1) return;
    const urls: string[] = [];
    for (const offset of [-1, 1, 2]) {
        const item = list[(index + offset + total) % total];
        if (!item) continue;
        const u = scrapePreviewBaseSrc(item);
        if (u) urls.push(u);
    }
    warmScrapePreload(urls);
}

watch(scrapeDetailBigUrl, () => {
    if (!scrapeDetailOpen.value) return;
    const entry = scrapeCurrentEntry.value;
    if (entry) scheduleScrapeSharpUpgrade(entry);
    else resetScrapeSharp();
});

watch(scrapeBursting, (b) => {
    if (b || !scrapeDetailOpen.value) return;
    const entry = scrapeCurrentEntry.value;
    if (!entry) return;
    if (scrapeBurstWorkDirty) {
        scrapeBurstWorkDirty = false;
        void loadScrapeDetailByKey(entry.workKey);
        void hydrateScrapeCoverFallback(entry);
    }
    scheduleScrapeSharpUpgrade(entry);
});

async function openScrapeWorkDetail(workKey: string, coverUrl: string | null, itemKey?: string) {
    if (!workKey) return;
    resetScrapeBurst();
    scrapeBurstWorkDirty = false;
    scrapeResolvedKey.value = '';
    scrapeResolvedSrc.value = '';

    const list = scrapePreviewList.value;
    const matched =
        (itemKey ? list.find((it) => it.key === itemKey) : undefined) ??
        list.find((it) => it.workKey === workKey);

    let activeEntry: ScrapePreviewEntry;
    if (matched) {
        scrapeSingleEntry.value = null;
        scrapeDetailCursorKey.value = matched.key;
        activeEntry = matched;
    } else {
        activeEntry = {
            key: itemKey || workKey,
            workKey,
            coverThumb: null,
            coverPreview: null,
            coverUrl,
        };
        scrapeSingleEntry.value = activeEntry;
        scrapeDetailCursorKey.value = activeEntry.key;
    }

    scrapeDetailKey.value = activeEntry.workKey;
    scrapeDetailOpen.value = true;
    resetScrapeZoom();
    scheduleScrapeSharpUpgrade(activeEntry);
    warmScrapeNeighbors(scrapeDetailIndex.value);
    void loadScrapeDetailByKey(activeEntry.workKey);
    await hydrateScrapeCoverFallback(activeEntry);
}

function stepScrapeDetail(delta: -1 | 1, holding = false) {
    if (scrapeSingleEntry.value) return;
    const list = scrapePreviewList.value;
    const total = list.length;
    if (total <= 1) return;
    noteScrapeStep(delta, holding);
    const nextIdx = (scrapeDetailIndex.value + delta + total) % total;
    const next = list[nextIdx];
    if (!next) return;
    scrapeDetailCursorKey.value = next.key;
    scrapeDetailKey.value = next.workKey;
    scrapeResolvedKey.value = '';
    scrapeResolvedSrc.value = '';
    resetScrapeZoom();
    warmScrapeNeighbors(nextIdx);
    if (scrapeBursting.value) {
        resetScrapeSharp();
        scrapeBurstWorkDirty = true;
        return;
    }
    scheduleScrapeSharpUpgrade(next);
    scrapeBurstWorkDirty = false;
    void loadScrapeDetailByKey(next.workKey);
    void hydrateScrapeCoverFallback(next);
}

function closeScrapeDetail() {
    scrapeDetailOpen.value = false;
    scrapeDetailKey.value = '';
    scrapeDetailCursorKey.value = '';
    scrapeSingleEntry.value = null;
    scrapeResolvedKey.value = '';
    scrapeResolvedSrc.value = '';
    scrapeCoverSeq += 1;
    cancelScrapeSharp();
    resetScrapeSharp();
    resetScrapeBurst();
    clearScrapePreload();
    scrapeBurstWorkDirty = false;
    clearScrapeDetail();
}

watch([tab, pageActive], ([nextTab, active]) => {
    if ((!active || nextTab !== 'scrape') && scrapeDetailOpen.value) {
        closeScrapeDetail();
    }
});

function openActorFromScrapeDetail(actorId: string) {
    closeScrapeDetail();
    openActorById(actorId);
}

function jumpFromScrapeDetailFilter(nextFilter: LibraryFilterState) {
    closeScrapeDetail();
    jumpToLibraryFilter(nextFilter);
}

function locateScrapeWorkInFiles(loc: WorkLocationRow) {
    const workKey = scrapeDetailWork.value?.workKey || scrapeDetailKey.value;
    if (!workKey) return;
    locateInFiles(loc, {
        beforeNavigate: closeScrapeDetail,
        navigate: (target) => locateWorkInFiles({ workKey, path: target.path, focusKey: target.focusKey }),
    });
}

function onScrapePillClick() {
    const targetJobId = scrapeWb.jumpFromCrossTabPill();
    pushHistoryEntry('scrape', filter.value, '', targetJobId);
    tab.value = 'scrape';
    scrapeWb.markScrapeTabViewed();
    void scrapeWb.selectJob(targetJobId, { notifyHistory: false });
    void nextTick(() => globalHistory.markShown('library'));
}

function jumpToScrapeNotInLibrary() {
    governanceOpen.value = false;
    scrapeWb.pickSource.value = 'not-in-library';
    pushHistoryEntry('scrape', filter.value, '', '');
    tab.value = 'scrape';
    scrapeWb.markScrapeTabViewed();
    void scrapeWb.selectJob('', { notifyHistory: false }).then(() => scrapeWb.scanCandidates());
    void nextTick(() => globalHistory.markShown('library'));
}

function viewScrapedWorks() {
    state.invalidateAllCaches();
    sort.value = 'created_desc';
    jumpToLibraryFilter({});
}

function goFilesForScan() {
    globalHistory.freezeSnapshot('library', currentSnapshot());
    void router.push('/');
}

async function restoreLibraryView(payload: LibraryHistoryPayload): Promise<boolean> {
    const my = ++restoreSeq;
    activeId.value = payload.actorId ?? '';
    await restoreFromHistory(payload);
    await nextTick();
    if (my !== restoreSeq) return false;
    if (activeId.value) return true;
    if (payload.tab === 'scrape') {
        scrapeWb.markScrapeTabViewed();
        await scrapeWb.selectJob(payload.scrapeJobId ?? '', { notifyHistory: false });
        return my === restoreSeq;
    }
    if (payload.tab === 'works') {
        lastWorksScrollY = payload.scrollY;
        lastCursorKey = payload.cursorKey;
        workGridRef.value?.syncMeasure();
        await workGridRef.value?.restoreView({
            scrollY: payload.scrollY,
            cursorKey: payload.cursorKey,
        });
    } else {
        lastActorsScrollY = payload.scrollY;
        actorGridRef.value?.syncMeasure();
        actorGridRef.value?.scrollTo(payload.scrollY);
    }
    return my === restoreSeq;
}

async function applyHistoryPayload(payload: LibraryHistoryPayload) {
    // 被后来的恢复顶掉的那次不许 markShown（见 `restoreSeq` 的注释）
    if (await restoreLibraryView(payload)) globalHistory.markShown('library');
}

/**
 * 本页在轨道上的当前节点必须是 `kind:'library'`。
 *
 * 左轨进来时 Shell 只知道"去哪条路由"，只能塞一个通用的 `kind:'route'` 占位节点
 * （`pushRailPortal` 的 `defaultTargetOf`）—— 它不知道片库 payload 的形状。
 * 而**恢复端只认 `kind:'library'`**：回页 `saved.kind==='route'` 会走 else 分支、
 * 后退/前进的 pending 会被 `kind!=='library'` 丢弃 ⇒ 表现为"回来不还原 + 快捷键没反应"。
 *
 * 所以这里补一条本页节点。⚠️ 占位节点的 payload 上**已经躺着上一次的快照**
 * （`snapshotTrack` 是 merge 进 `cur.target.payload`，不看 kind），能认就继承，
 * 否则第一次进入会把记住的位置丢掉。
 */
function ensureOwnTrackNode() {
    const cur = globalHistory.currentOf('library');
    if (cur?.kind === 'library') return;
    const legacy = cur?.kind === 'route'
        ? (cur.payload as Partial<LibraryHistoryPayload>)
        : undefined;
    // ⚠️ 必须是**替换当前节点**，不能新增：多一条就多吃一次后退（表现为"要点两次才生效"）。
    globalHistory.adoptCurrent('library', {
        kind: 'library',
        payload: snapshotPayload(
            typeof legacy?.scrollY === 'number' ? legacy.scrollY : 0,
            typeof legacy?.cursorKey === 'string' ? legacy.cursorKey : '',
            activeId.value,
            scrapeWb.activeJobId.value,
        ),
    });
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

/** KeepAlive 首挂时 onMounted 与 onActivated 同拍都触发：首次激活跳过（那一轮由 onMounted 负责） */
let skipFirstActivation = false;

/**
 * 插拔盘：片库在线徽标、"仅看当前在线硬盘"筛选、演员主页里的离线标记与打开能力
 * 都来自服务端按当前盘表算出的结果快照。页面在前台时重取当前屏（后台切回来另有 onActivated）。
 */
const onDisksChangedIpc = () => {
    if (!pageActive.value) return;
    if (activeId.value) {
        profileRefreshTick.value += 1;
        void reloadActorProfileState();
        if (governanceOpen.value) void reloadGovernance();
        return;
    }
    if (tab.value === 'scrape') {
        // 抓取台自己订阅并刷新盘表；这里的作品详情浮层要自己重取
        if (scrapeDetailOpen.value) void reloadScrapeDetail();
        return;
    }
    state.invalidateAllCaches();
    void loadFacets();
    void refreshCurrentTab({ force: true });
    if (governanceOpen.value) void reloadGovernance();
};

onMounted(async () => {
    skipFirstActivation = true;
    pageActive.value = true;
    ipcRenderer.on('ff-disks-changed', onDisksChangedIpc);
    void loadFacets();
    void reloadGovernance();
    void reloadActorProfileState();
    void syncActorProfileJobsFromServer();
    scrapeWb.onWorkbenchActivated();
    if (await flushPendingRestore()) return;
    openFromQuery();
    ensureOwnTrackNode();
    await refreshCurrentTab();
    globalHistory.markShown('library');
});

onBeforeRouteLeave(() => {
    if (pageActive.value) {
        globalHistory.freezeSnapshot('library', currentSnapshot());
    }
});

onActivated(async () => {
    if (skipFirstActivation) {
        skipFirstActivation = false;
        return;
    }
    pageActive.value = true;
    void loadFacets();
    void reloadGovernance();
    void reloadActorProfileState();
    void syncActorProfileJobsFromServer();
    scrapeWb.onWorkbenchActivated();
    if (await flushPendingRestore()) return;
    openFromQuery();
    ensureOwnTrackNode();
    const saved = globalHistory.currentOf('library');
    // 回页先丢缓存（原来的语义：别处可能改过数据），再按快照还原。
    // 左轨切回与后退/前进走**同一份**还原实现 —— 以前这里只 `scrollTo(scrollY)`，
    // `payload.cursorKey` 被丢掉 ⇒ 滚动回来了、焦点环却不回来。
    state.invalidateAllCaches();
    if (saved?.kind === 'library' && !activeId.value) {
        await restoreLibraryView(saved.payload);
    } else {
        await refreshCurrentTab({ force: true });
    }
    globalHistory.unfreeze('library');
    globalHistory.markShown('library');
});

onDeactivated(() => {
    pageActive.value = false;
    state.clearQueryTimer();
    clearThumbPrefetch('library-actors');
    // 页内浮层不属于"历史"：离开时必须收掉，否则回来第一下 `Alt+←` 会被 `onBackShortcut`
    // 吃成"关抽屉"，看起来就是快捷键失灵。⚠️ 只收这两个 —— 文本编辑类浮层关掉会丢用户输入。
    governanceOpen.value = false;
    profilePanelShow.value = false;
    sidebarRef.value?.closeOverlay();
    globalHistory.freezeSnapshot('library', currentSnapshot());
});

onBeforeUnmount(() => {
    ipcRenderer.off('ff-disks-changed', onDisksChangedIpc);
    stopJobPoll();
    state.clearQueryTimer();
    clearThumbPrefetch('library-actors');
});

const hasBlockingOverlay = () =>
    Boolean(
        sidebarRef.value?.isOverlayOpen()
        || workGridRef.value?.isDetailOpen()
        || scrapeDetailOpen.value
        || aliasShow.value
        || taskPanelShow.value
        || profilePanelShow.value
        || newActorEditor.value
        || unknownCreate.value.show
        || governanceOpen.value
        || (activeId.value && actorProfileRef.value?.hasOpenOverlay()),
    );

registerHeader('library', {
    title: '片库',
    onRefresh: () => {
        if (activeId.value) {
            profileRefreshTick.value += 1;
            return;
        }
        if (tab.value === 'scrape') {
            scrapeWb.onWorkbenchRefresh();
            return;
        }
        state.invalidateAllCaches();
        void loadFacets();
        void reloadGovernance();
        void refreshCurrentTab({ force: true });
    },
    refreshing: computed(() =>
        activeId.value
            ? actorLoading.value
            : tab.value === 'scrape'
              ? scrapeWb.scanning.value || scrapeWb.acting.value
              : tab.value === 'works'
                ? worksLoading.value
                : actorsLoading.value,
    ),
    onBackShortcut: () => {
        /**
         * 后退的消费顺序：**页内浮层 → 页内视图 → 历史**。
         * ⚠️ 每个 `return true` 都必须伴随一次实际动作 —— 返回值语义是"这一步我接管了"。
         * 原来多处 `return true` 什么都不做（详情浮层、编辑弹窗、演员主页内的浮层）⇒
         * 那些状态下按 `Alt+←` / 点顶栏后退会**静默无响应**，看起来就是"全局快捷键失效"。
         */
        if (sidebarRef.value?.isOverlayOpen()) {
            sidebarRef.value.closeOverlay();
            return true;
        }
        if (workGridRef.value?.isDetailOpen()) {
            workGridRef.value.closeDetail();
            return true;
        }
        if (scrapeDetailOpen.value) {
            closeScrapeDetail();
            return true;
        }
        if (aliasShow.value) {
            aliasShow.value = false;
            return true;
        }
        if (taskPanelShow.value) {
            taskPanelShow.value = false;
            return true;
        }
        if (profilePanelShow.value) {
            profilePanelShow.value = false;
            return true;
        }
        if (newActorEditor.value) {
            newActorEditor.value = false;
            return true;
        }
        if (unknownCreate.value.show) {
            unknownCreate.value = { ...unknownCreate.value, show: false };
            return true;
        }
        if (governanceOpen.value) {
            governanceOpen.value = false;
            return true;
        }
        if (activeId.value) {
            // 演员主页内部的浮层先关一层；关不掉就整屏后退。
            // 跨页传送进来时这一步会**直接回文件页** —— `closeActor` 的判据是
            // "历史里有没有上一步"，不看那一步在不在本页。
            if (actorProfileRef.value?.closeTopOverlay()) return true;
            void closeActor();
            return true;
        }
        return false;
    },
    // 浮层里不换屏、不重建数据（理由见 `useShellHeader` 的 `onForwardShortcut` 注释）
    onForwardShortcut: () => hasBlockingOverlay(),
    onRefreshShortcut: () => hasBlockingOverlay(),
});
</script>

<style lang="less" scoped src="./styles/library.less"></style>
