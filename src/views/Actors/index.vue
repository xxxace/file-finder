<template>
    <!-- 「演员」一级页：全库演员头像网格 + 待分配演员的影片 + 全幅演员主页。
         点击演员直接切入全幅主页（不再使用局促的窄抽屉），补头像带实时进度条。 -->
    <div class="page">
        <ActorProfileView v-if="activeId" :actor-id="activeId" :filling="jobRunning"
            :refresh-tick="profileRefreshTick" @back="closeActor" @merge="onMerge" @fill-avatar="fillOne"
            @removed-from-wall="onRemovedFromWall" />

        <!-- ⚠️ 用 v-show 不用 v-if：从演员主页返回时，墙必须**原样还在** ——
             滚动位置、已解码的缩略图都靠它保住。v-if 会整片重建（回来先闪一屏空块）。 -->
        <div v-show="!activeId" class="wall">
            <header class="page-head">
                <div class="head-left">
                    <h1>演员</h1>
                    <div class="stat-pills">
                        <button type="button" class="stat-pill" :class="{ active: tab === 'actors' }" @click="tab = 'actors'">
                            <span>全部演员</span>
                            <b>{{ actors.length }}</b>
                        </button>
                        <button type="button" class="stat-pill" :class="{ active: tab === 'missing' }" @click="tab = 'missing'">
                            <span>待分配</span>
                            <b>{{ missing.length }}</b>
                        </button>
                    </div>
                </div>

                <div class="head-acts">
                    <button v-if="activeJob" type="button" class="job-pill" v-tip="'点击查看补头像任务详情'"
                        @click="taskPanelShow = true">
                        <span v-if="jobRunning" class="job-dot" />
                        <span class="job-text">{{ jobPillText }}</span>
                    </button>

                    <div class="search-box">
                        <n-icon :component="SearchOutline" :size="14" class="search-ico" />
                        <input v-model="query" type="text" class="search-input" placeholder="搜演员名字或别名" />
                        <button v-if="query" type="button" class="search-clear" title="清空" @click="query = ''">
                            <n-icon :component="CloseOutline" :size="13" />
                        </button>
                    </div>

                    <button type="button" class="primary-btn" :disabled="filling || jobRunning" @click="fillAll">
                        <n-icon :component="SparklesOutline" :size="14" />
                        {{ jobRunning ? '补齐中…' : '补齐头像' }}
                    </button>

                    <n-dropdown trigger="click" placement="bottom-end" :options="wallMenuOptions" @select="onWallMenu">
                        <button type="button" class="icon-menu-btn" v-tip="'更多操作'" aria-label="更多操作">
                            <n-icon :component="EllipsisHorizontal" :size="16" />
                        </button>
                    </n-dropdown>
                </div>
            </header>

            <main ref="bodyRef" class="page-body">
                <template v-if="tab === 'actors'">
                    <div v-if="loading && !actors.length" class="actor-grid" aria-busy="true">
                        <div v-for="i in 12" :key="i" class="actor-card sk-card">
                            <div class="face sk" />
                            <div class="card-foot">
                                <span class="sk sk-name" />
                                <span class="sk sk-badge" />
                            </div>
                        </div>
                    </div>

                    <div v-else-if="!actors.length" class="empty-card">
                        <div class="empty-ico">
                            <n-icon :component="PeopleOutline" :size="28" />
                        </div>
                        <div class="empty-title">{{ query ? '没有匹配的演员' : '还没有入库演员' }}</div>
                        <div class="empty-desc">
                            {{ query ? '试试换个关键词，或者清空搜索查看全部演员。' : '在文件页运行「补封面」或「补全影片资料」后，演员会自动聚合到这里。' }}
                        </div>
                    </div>

                    <div v-else class="actor-grid">
                        <button v-for="a in actors" :key="a.actorId" type="button" class="actor-card" @click="openActor(a)">
                            <div class="face">
                                <img v-if="a.avatarThumb" :src="thumbUrl(a.avatarThumb)" alt="" loading="lazy" />
                                <div v-else class="face-placeholder">
                                    <span>{{ a.canonicalName.slice(0, 1) }}</span>
                                </div>
                            </div>
                            <!-- 名字 + 「多少部」都在照片**下面**：原来是叠在头像右下角的一枚角标，
                                 压在脸上既挡人、又跟名字重复（主人 2026-11-30 要求移下来）。 -->
                            <div class="card-foot">
                                <span class="name" :title="a.canonicalName">{{ a.canonicalName }}</span>
                                <span class="work-badge">{{ a.workCount }} 部</span>
                            </div>
                        </button>
                    </div>
                </template>

                <template v-else>
                    <div v-if="!missing.length" class="empty-card">
                        <div class="empty-ico">
                            <n-icon :component="CheckmarkCircleOutline" :size="28" />
                        </div>
                        <div class="empty-title">没有待分配的影片</div>
                        <div class="empty-desc">每一部已入库的作品都已经关联了至少一位演员。</div>
                    </div>

                    <div v-else class="work-list">
                        <div v-for="w in missing" :key="w.workKey" class="work-row">
                            <div class="work-main">
                                <div class="work-title-row">
                                    <span class="code-pill mono">{{ w.workKey }}</span>
                                    <span class="work-title" :title="w.title || w.workKey">{{ w.title || w.workKey }}</span>
                                </div>
                                <div class="work-sub">
                                    <span v-if="w.metaSource" class="src-pill">{{ w.metaSource }}</span>
                                    <span v-for="loc in w.locations" :key="`${loc.serial}${loc.relPath}`" class="loc-chip"
                                        :class="{ off: !loc.online }" :title="loc.path">
                                        {{ loc.online ? loc.path : `#${loc.serial}/${loc.relPath}` }}
                                    </span>
                                </div>
                            </div>
                            <button type="button" class="assign-btn" @click="openAssign(w.workKey)">分配演员</button>
                        </div>
                    </div>
                </template>
            </main>
        </div>

        <ActorMergeModal v-model:show="mergeShow" :from-id="mergeFrom?.actorId ?? ''"
            :from-name="mergeFrom?.canonicalName ?? ''" @merged="onMerged" />
        <ActorAssignModal v-model:show="assignShow" :work-key="assignKey" @saved="reloadAll" />
        <AvatarFillPanel v-model:show="taskPanelShow" :job="activeJob" @control="onControlJob"
            @retry="onRetryFailed" />

        <n-modal v-model:show="clearAllShow" preset="card" :bordered="false" style="width: 400px" title="清空全部演员头像">
            <p class="confirm-desc">
                确定要清空演员墙上所有演员的头像缓存吗？清空后可通过「补齐头像」重新匹配（本地缓存优先）。
            </p>
            <template #footer>
                <div class="confirm-foot">
                    <n-button size="small" @click="clearAllShow = false">取消</n-button>
                    <n-button size="small" type="primary" :loading="clearingAll" @click="confirmClearAllAvatars">
                        确定清空
                    </n-button>
                </div>
            </template>
        </n-modal>
    </div>
</template>

<script setup lang="ts">
/**
 * 数据只有两路（演员列表 / 待分配清单），都走 `/library/*`，**零读盘**：
 * 拔着盘也能把人物关系整理完。
 */
import { computed, nextTick, onActivated, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { NButton, NDropdown, NIcon, NModal } from 'naive-ui';
import {
    CheckmarkCircleOutline, CloseOutline, EllipsisHorizontal, PeopleOutline, SearchOutline, SparklesOutline,
} from '@vicons/ionicons5';
import useNotify from '@/hooks/useNotify';
import { thumbUrl } from '@/utils/thumb';
import ActorAssignModal from './ActorAssignModal.vue';
import ActorMergeModal from './ActorMergeModal.vue';
import ActorProfileView from './ActorProfileView.vue';
import AvatarFillPanel from './AvatarFillPanel.vue';
import {
    clearAllActorAvatarsApi, controlAvatarFillJob, fetchActors, fetchAvatarFillJob,
    fetchMissingActorWorks, fillActorAvatars,
    type ActorDetailRow, type ActorSummaryRow, type AvatarFillJobSnapshot, type MissingActorWorkRow,
} from './libraryApi';

const notify = useNotify();
const route = useRoute();
const router = useRouter();
const tab = ref<'actors' | 'missing'>('actors');
const query = ref('');
const loading = ref(true);
const actors = ref<ActorSummaryRow[]>([]);
const missing = ref<MissingActorWorkRow[]>([]);
const filling = ref(false);

const activeId = ref('');
/** 唯一滚动容器（页头不在里面，滚动条才不会被顶到 header 那一行去） */
const bodyRef = ref<HTMLElement | null>(null);
/** 打开演员主页那一刻的墙滚动位置，返回时回填 */
let wallScrollTop = 0;
const profileRefreshTick = ref(0);
const mergeShow = ref(false);
const mergeFrom = ref<ActorDetailRow | null>(null);
const assignShow = ref(false);
const assignKey = ref('');

// ── 补头像任务实时进度轮询 ────────────────────────────────────────────────
const activeJob = ref<AvatarFillJobSnapshot | null>(null);
const taskPanelShow = ref(false);
let jobTimer: number | undefined;
let lastObservedHits = 0;

const jobRunning = computed(() => activeJob.value?.status === 'running' || activeJob.value?.status === 'paused');
const jobPillText = computed(() => {
    const j = activeJob.value;
    if (!j) return '';
    const p = j.progress;
    if (j.status === 'running' || j.status === 'paused') {
        const head = `${j.status === 'paused' ? '已暂停' : '补头像'} ${p.processed}/${p.total}`;
        return p.current ? `${head} · ${p.current}` : head;
    }
    return `补头像结果 · 命中 ${p.hits}/${p.total}`;
});

function stopJobPoll() {
    window.clearTimeout(jobTimer);
    jobTimer = undefined;
}

/**
 * 连续轮询失败次数。800ms 一次的本地请求，偶发一次抽风不该让进度条**永久停在旧值**
 * （旧写法 catch 里什么都不做 ⇒ 轮询链断掉，界面再也不会更新，只能刷新页面）。
 * 连续 5 次才放弃。
 */
let pollFails = 0;

async function pollJob(jobId: string) {
    stopJobPoll();
    try {
        const snap = await fetchAvatarFillJob(jobId);
        pollFails = 0;
        activeJob.value = snap;
        if (snap && snap.progress.hits > lastObservedHits) {
            lastObservedHits = snap.progress.hits;
            void reloadActors();
            profileRefreshTick.value += 1;
        }
        if (snap && (snap.status === 'running' || snap.status === 'paused')) {
            jobTimer = window.setTimeout(() => { void pollJob(jobId); }, 800);
            return;
        }
        if (snap) {
            notify(snap.status === 'error' ? 'error' : 'success', '演员', snap.message || '头像补齐已结束');
            await reloadAll();
            profileRefreshTick.value += 1;
        }
    } catch {
        if (pollFails >= 5) return;
        pollFails += 1;
        jobTimer = window.setTimeout(() => { void pollJob(jobId); }, 800);
    }
}

async function onControlJob(act: 'pause' | 'resume' | 'cancel') {
    if (!activeJob.value) return;
    try {
        await controlAvatarFillJob(activeJob.value.id, act);
        void pollJob(activeJob.value.id);
    } catch (e) {
        notify('error', '演员', String(e));
    }
}

/**
 * 只重试没拿到的那些：把 actorId 清单直接交给后端，**不重跑整批**。
 * 顺带收起抽屉 —— 用户要看的是"列表又开始动了"，不是一张停住的结果表。
 */
async function onRetryFailed(ids: string[]) {
    if (!ids.length) return;
    taskPanelShow.value = false;
    await startFill(ids);
}

function onRemovedFromWall() {
    // closeActor 自己会重拉列表，这里不要再补一次
    void closeActor();
}

const wallMenuOptions = [
    { label: '重新匹配全部头像与别名', key: 'refill-all' },
    { label: '清空全部演员头像', key: 'clear-all' },
];
const clearAllShow = ref(false);
const clearingAll = ref(false);

function onWallMenu(key: string) {
    if (key === 'refill-all') void startFill(undefined, true);
    else if (key === 'clear-all') clearAllShow.value = true;
}

async function confirmClearAllAvatars() {
    clearingAll.value = true;
    try {
        const res = await clearAllActorAvatarsApi();
        clearAllShow.value = false;
        notify('success', '演员', `已清空 ${res.cleared} 位演员头像`);
        await reloadAll();
    } catch (e) {
        notify('error', '演员', String(e));
    } finally {
        clearingAll.value = false;
    }
}

onBeforeUnmount(() => {
    stopJobPoll();
    window.clearTimeout(searchTimer); // 防抖搜索的尾巴：卸载后不该再发请求、再改 ref
});

async function reloadActors() {
    try {
        actors.value = await fetchActors(query.value.trim(), true);
    } catch (e) {
        notify('error', '演员', String(e));
    }
}

async function reloadMissing() {
    try {
        missing.value = await fetchMissingActorWorks();
    } catch (e) {
        notify('error', '演员', String(e));
    }
}

async function reloadAll() {
    loading.value = true;
    try {
        await Promise.all([reloadActors(), reloadMissing()]);
    } finally {
        loading.value = false;
    }
}

/** 防抖搜索：180ms 后向服务端按名字/别名过滤 */
let searchTimer = 0;
watch(query, () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => { void reloadActors(); }, 180);
});

function openActor(a: ActorSummaryRow) {
    // 进主页前记下墙滚到哪了 —— v-show 隐藏时滚动容器被销毁，scrollTop 会归零。
    wallScrollTop = bodyRef.value?.scrollTop ?? 0;
    activeId.value = a.actorId;
}

async function closeActor() {
    activeId.value = '';
    if (route.query.id) {
        void router.replace({ path: '/actors' });
    }
    // 等墙重新显示、布局生效后再落回原位；放在 reloadAll 前面，因为列表长度不变时它不改变高度。
    await nextTick();
    if (bodyRef.value) bodyRef.value.scrollTop = wallScrollTop;
    void reloadAll();
}

function onMerge(actor: ActorDetailRow) {
    mergeFrom.value = actor;
    mergeShow.value = true;
}

async function onMerged(target: ActorDetailRow | null) {
    await reloadAll();
    if (target) {
        activeId.value = target.actorId;
        profileRefreshTick.value += 1;
    } else {
        closeActor();
    }
}

function openAssign(workKey: string) {
    assignKey.value = workKey;
    assignShow.value = true;
}

async function startFill(actorIds?: string[], includeExisting = false) {
    filling.value = true;
    lastObservedHits = 0;
    pollFails = 0;
    try {
        const res = await fillActorAvatars(actorIds, includeExisting);
        if (res.jobId) {
            void pollJob(res.jobId);
        } else {
            notify('info', '演员', res.message || '没有需要补头像的演员');
        }
    } catch (e) {
        notify('error', '演员', String(e));
    } finally {
        filling.value = false;
    }
}

const fillAll = () => startFill();
const fillOne = (actorId: string) => startFill([actorId]);

/**
 * `?id=<actorId>` = 从预览层的演员 chip 跳过来：直接打开这位演员的全幅主页。
 * ⚠️ 本页被 KeepAlive 缓存 ⇒ 第二次带 id 进来不会重新 mount，`onActivated` 必须也查一次。
 */
function openFromQuery() {
    const id = String(route.query.id ?? '');
    if (!id) return;
    activeId.value = id;
}

onMounted(() => { void reloadAll(); openFromQuery(); });
onActivated(() => { void reloadAll(); openFromQuery(); });
</script>

<style lang="less" scoped>
/* 骨架：页头在上、滚动区在下，**各占各的位置**。
   2026-11-30 最终定：页头**纯色 chrome 底、不透明、不叠在列表上**（主人裁决）。
   理由：左侧菜单和窗口原生 bar 都是 chrome 底 —— 页头一旦半透，它压出来的颜色
   （0.88 玻璃叠画布 ≈ #212121）就和左边 #1f1f1f 差一档，顶栏那一条会显出接缝；
   而"叠在列表上"又会让滚动条从页头背后穿过去。毛玻璃留给浮层（详情/预览）用。
   ⚠️ 别再退回 `sticky`：那会让页头被滚动条切掉右缘。 */
.page {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: var(--ff-canvas);
}

.wall {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
}

/* 高度对齐文件视图顶栏：`--ff-header-h`(44) + border-box，和 `.header-bar` 同一个算式。
   后续要把两处整改成一套时，改的是"里面装什么"，骨架不用再动。
   ⚠️ 不画底边线（跟着文件视图 2026-11-08 的裁决）：chrome 底比画布亮一档，明度差已经把
   页头和列表分开了，再补一条线只是多一个要同步维护的值。 */
.page-head {
    flex: 0 0 auto;
    height: var(--ff-header-h);
    box-sizing: border-box;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--ff-sp-4);
    padding: 0 var(--ff-sp-6);
    background: var(--ff-chrome-bg);
}

.head-left {
    display: flex;
    align-items: center;
    gap: var(--ff-sp-4);

    h1 {
        margin: 0;
        font-size: 16px;
        font-weight: 600;
        color: var(--ff-text-1);
    }
}

/* 形态是主人定的：**槽 + 选中段**（segmented control）。这里只解决颜色与材质，不碰形态。
   ⚠️ 当天走过的弯路，别绕回去：
      ① 选中段写 `--ff-panel` → 深色下面板 #1f1f1f 比槽 #242424 还暗，读作"凹进去的洞"；
      ② 给悬停加了底色（#313131）→ 离选中段只差 9 级，一指就像选中；
      ③ 把形态换成了下划线 tab → 越权，被打回。
      ④ 槽是"凸"的（比页面亮），选中段只能比它更亮 ⇒ 只剩一档灰，永远拉不开（"底色不够明显"）。
   ⇒ 定稿：**槽凹 + 段凸**。槽压暗（内阴影），选中段是玻璃片（半透渐变 + 顶高光 + 软落影）。 */
.stat-pills {
    display: inline-flex;
    align-items: center;
    padding: 3px;
    border-radius: var(--ff-radius-ctl);
    background: var(--ff-seg-track-bg);
    box-shadow: var(--ff-seg-track-inset);
    gap: 2px;
}

.stat-pill {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 26px;
    padding: 0 10px;
    border: 0;
    border-radius: var(--ff-radius-pill, 6px);
    background: transparent;
    color: var(--ff-text-2);
    font-size: var(--ff-fs-meta);
    cursor: pointer;
    transition: color 140ms var(--ff-ease-move);

    b {
        font-weight: 500;
        font-variant-numeric: tabular-nums;
        /* 数字跟名字同色：一枚里出现两种颜色才叫"花"（缓存页同一条裁决） */
        color: inherit;
    }

    /* 悬停只提字色：底面一给色，它就离选中段只差几级，主次立刻糊掉 */
    &:hover { color: var(--ff-text-1); }

    /* 主次全在这一组：玻璃片浮在凹槽上（渐变 + 顶高光 + 落影），字色提到 text-1 */
    &.active {
        background: var(--ff-seg-thumb-bg);
        color: var(--ff-text-1);
        box-shadow: var(--ff-seg-thumb-shadow);
    }
}

.head-acts {
    display: flex;
    align-items: center;
    gap: var(--ff-sp-2);
}

.job-pill {
    border: 0;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 240px;
    height: 28px;
    padding: 0 10px;
    border-radius: 999px;
    background: var(--ff-highlight-weak);
    color: var(--ff-text-1);
    font-size: var(--ff-fs-eyebrow);
    cursor: pointer;
    transition: background-color 140ms var(--ff-ease-move);

    &:hover { background: var(--ff-ctl-hover); }
}

.job-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex: 0 0 6px;
    background: var(--ff-highlight);
    animation: actor-pulse 1.2s ease-in-out infinite;
}

.job-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.search-box {
    position: relative;
    display: flex;
    align-items: center;
    width: 220px;
    height: 30px;
    padding: 0 10px;
    box-sizing: border-box;
    border-radius: var(--ff-radius-ctl);
    background: var(--ff-field);
    border: 1px solid transparent;
    transition: border-color 140ms var(--ff-ease-move);

    &:focus-within { border-color: var(--ff-highlight-line); }
}

.search-ico {
    flex: 0 0 auto;
    color: var(--ff-text-2);
    margin-right: 6px;
}

.search-input {
    flex: 1 1 auto;
    min-width: 0;
    border: 0;
    outline: 0;
    background: transparent;
    color: var(--ff-text-1);
    font-family: var(--ff-font);
    font-size: var(--ff-fs-meta);

    &::placeholder { color: var(--ff-text-2); }
}

.search-clear {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--ff-text-2);
    cursor: pointer;

    &:hover {
        background: var(--ff-ctl-hover);
        color: var(--ff-text-1);
    }
}

.primary-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 30px;
    padding: 0 12px;
    border: 0;
    border-radius: var(--ff-radius-ctl);
    background: var(--ff-action);
    color: var(--ff-on-action);
    font-size: var(--ff-fs-meta);
    font-weight: 500;
    cursor: pointer;
    transition: background-color 140ms var(--ff-ease-move), opacity 140ms var(--ff-ease-move);

    &:hover:not(:disabled) { background: var(--ff-action-hover); }
    &:active:not(:disabled) { background: var(--ff-action-pressed); }
    &:disabled { opacity: 0.55; cursor: not-allowed; }
}

/* 唯一滚动容器（页头不在里面 ⇒ 滚动条只在内容区，不会顶到页头那一行） */
.page-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: var(--ff-sp-4) var(--ff-sp-6) var(--ff-sp-6);
}

.empty-card {
    max-width: 440px;
    margin: 48px auto;
    padding: var(--ff-sp-6);
    border-radius: var(--ff-radius-card);
    background: var(--ff-panel);
    box-shadow: inset 0 0 0 1px var(--ff-card-outline);
    text-align: center;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--ff-sp-2);
}

.empty-ico {
    width: 48px;
    height: 48px;
    border-radius: 50%;
    background: var(--ff-raised);
    color: var(--ff-text-2);
    display: flex;
    align-items: center;
    justify-content: center;
    margin-bottom: var(--ff-sp-1);
}

.empty-title {
    font-size: var(--ff-fs-title);
    font-weight: 500;
    color: var(--ff-text-1);
}

.empty-desc {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
    line-height: 1.6;
}

/* 一行**最多 6 个**（主人 2026-11-30 先定死，后续再按文件视图那套密度切换）。
   做法：最小轨道宽 = `max(144px, (100% - 5 个 gap) / 6)` ——
   容器宽到能塞 7 个时，轨道已被撑到 1/6，第 7 个就放不下；窗口窄了自动退回 144px。
   （60px = 5 × 12px 的 gap，改 gap 记得同步；接密度菜单时换成 `--ff-grid-cols`。） */
.actor-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(max(144px, calc((100% - 60px) / 6)), 1fr));
    gap: var(--ff-sp-3);
}

/* 卡片：照片在上、名字与「多少部」在下 —— 结构**不许动**（主人 2026-11-30 明确：
   只把压在头像上的角标挪下来，不要把卡"收起来"）。
   变的只有材质：卡面走玻璃（渐变 + 发丝 + 落影），不再是实心 `--ff-panel`。 */
.actor-card {
    position: relative;
    border: 0;
    padding: var(--ff-sp-2);
    border-radius: var(--ff-radius-card);
    background: var(--ff-glass-bg);
    box-shadow: var(--ff-glass-shadow);
    cursor: pointer;
    text-align: left;
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-2);
    transition: transform 160ms var(--ff-ease-move), box-shadow 160ms var(--ff-ease-move);

    &:hover {
        transform: translateY(-2px);
        box-shadow: var(--ff-shadow-1), inset 0 0 0 1px var(--ff-highlight-line);
    }

    &:focus-visible {
        outline: 2px solid var(--ff-highlight);
        outline-offset: 2px;
    }
}

.face {
    position: relative;
    aspect-ratio: 1 / 1;
    border-radius: var(--ff-radius-ctl);
    overflow: hidden;
    background: var(--ff-raised);
    display: flex;
    align-items: center;
    justify-content: center;

    img { width: 100%; height: 100%; object-fit: cover; display: block; }
}

.face-placeholder {
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    background: var(--ff-raised);
    color: var(--ff-text-2);

    span {
        width: 46px;
        height: 46px;
        border-radius: 50%;
        background: var(--ff-panel);
        box-shadow: inset 0 0 0 1px var(--ff-line);
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 18px;
        font-weight: 500;
    }
}

/* 照片下面那一行：名字（可裁）+ 「N 部」小片。角标从头像上搬下来就落在这里 ——
   原来那枚叠在人脸上，挡五官、又和名字各说各话（2026-11-30）。 */
.card-foot {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 0 2px 2px;
    min-width: 0;
}

.work-badge {
    flex: 0 0 auto;
    padding: 1px 6px;
    border-radius: var(--ff-radius-pill, 6px);
    /* 卡片是玻璃面 ⇒ 小信息块走相对值 + 发丝边（`--ff-tag-bg` 那套绝对灰只配实心面板） */
    background: var(--ff-tag-glass-bg);
    box-shadow: inset 0 0 0 1px var(--ff-tag-glass-line);
    color: var(--ff-text-1);
    font-size: var(--ff-fs-eyebrow);
    font-variant-numeric: tabular-nums;
}

.name {
    flex: 1 1 auto;
    min-width: 0;
    font-size: var(--ff-fs-body);
    font-weight: 500;
    color: var(--ff-text-1);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.sk-card {
    cursor: default;
    &:hover {
        transform: none;
        box-shadow: var(--ff-glass-shadow);
    }
}
.sk { background: var(--ff-raised); animation: actor-pulse 1.4s ease-in-out infinite; }
.sk-name { height: 12px; flex: 1 1 auto; border-radius: 4px; }
.sk-badge { height: 12px; flex: 0 0 28px; border-radius: 4px; }

@keyframes actor-pulse {
    0%, 100% { opacity: 0.55; }
    50% { opacity: 0.95; }
}

.work-list {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-2);
}

.work-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--ff-sp-3);
    padding: var(--ff-sp-3) var(--ff-sp-4);
    border-radius: var(--ff-radius-card);
    background: var(--ff-panel);
    box-shadow: inset 0 0 0 1px var(--ff-card-outline);
}

.work-main {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.work-title-row {
    display: flex;
    align-items: center;
    gap: var(--ff-sp-2);
    min-width: 0;
}

/* 待分配行的三枚小片：都是"小面积块压在实心面板上" ⇒ 用 `--ff-tag-bg`
   （`--ff-raised` 在深色下只比面板亮 5 级，片子和行底糊成一片 —— 主人 2026-11-30 报过同一类）。 */
.code-pill {
    flex: 0 0 auto;
    padding: 2px 7px;
    border-radius: var(--ff-radius-pill, 6px);
    background: var(--ff-tag-bg);
    border: 1px solid var(--ff-line);
    color: var(--ff-text-1);
    font-size: var(--ff-fs-eyebrow);
    font-weight: 500;
}

.work-title {
    font-size: var(--ff-fs-body);
    font-weight: 500;
    color: var(--ff-text-1);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.work-sub {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.src-pill {
    padding: 1px 6px;
    border-radius: var(--ff-radius-pill, 6px);
    background: var(--ff-tag-bg);
    font-size: var(--ff-fs-eyebrow);
    text-transform: uppercase;
}

.loc-chip {
    max-width: 380px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: 1px 7px;
    border-radius: var(--ff-radius-pill, 6px);
    background: var(--ff-tag-bg);
    font-size: var(--ff-fs-eyebrow);

    &.off { opacity: 0.7; }
}

.assign-btn {
    flex: 0 0 auto;
    height: 28px;
    padding: 0 12px;
    border: 1px solid var(--ff-line);
    border-radius: var(--ff-radius-ctl);
    background: var(--ff-panel);
    color: var(--ff-text-1);
    font-size: var(--ff-fs-meta);
    font-weight: 500;
    cursor: pointer;
    transition: border-color 140ms var(--ff-ease-move), background-color 140ms var(--ff-ease-move);

    &:hover {
        border-color: var(--ff-highlight-line);
        background: var(--ff-highlight-weak);
    }
}

.mono { font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace; }

.icon-menu-btn {
    width: 30px;
    height: 30px;
    padding: 0;
    border: 1px solid var(--ff-line);
    border-radius: var(--ff-radius-ctl);
    background: var(--ff-panel);
    color: var(--ff-text-1);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background-color 140ms var(--ff-ease-move);

    &:hover { background: var(--ff-ctl-hover); }
}

.confirm-desc {
    margin: 0;
    font-size: var(--ff-fs-body);
    line-height: 1.6;
    color: var(--ff-text-2);
}

.confirm-foot {
    display: flex;
    justify-content: flex-end;
    gap: var(--ff-sp-2);
}
</style>
