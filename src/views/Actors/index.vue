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
                    <!-- 按钮合一（2026-12-01）：主按钮自己表达任务状态，不再另立一枚胶囊。
                         运行中/有未读结果时点击是「开抽屉」，平时才是「起任务」。 -->
                    <button type="button" class="primary-btn" :disabled="filling"
                        :class="{ 'is-job': showJobState }" @click="onPrimaryClick">
                        <span v-if="jobRunning" class="job-dot" />
                        <n-icon v-else :component="SparklesOutline" :size="14" />
                        {{ primaryLabel }}
                    </button>

                    <div class="search-box">
                        <n-icon :component="SearchOutline" :size="14" class="search-ico" />
                        <input v-model="query" type="text" class="search-input" placeholder="搜演员名字或别名" />
                        <button v-if="query" type="button" class="search-clear" title="清空" @click="query = ''">
                            <n-icon :component="CloseOutline" :size="13" />
                        </button>
                    </div>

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
                        <button v-for="a in actors.slice(0, actorLimit)" :key="a.actorId" type="button" class="actor-card" @click="openActor(a)">
                            <div class="face">
                                <img v-if="actorFaceUrl(a)" :src="actorFaceUrl(a)" alt="" loading="lazy" decoding="async" />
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
                    <!-- 渐进渲染哨兵：接近视口再追加下一批（useProgressiveList） -->
                    <div v-if="actors.length > actorLimit" ref="wallSentinel" class="grid-sentinel" aria-hidden="true" />
                </template>

                <template v-else>
                    <div v-if="!missing.length" class="empty-card">
                        <div class="empty-ico">
                            <n-icon :component="CheckmarkCircleOutline" :size="28" />
                        </div>
                        <div class="empty-title">没有待分配的影片</div>
                        <div class="empty-desc">每一部已入库的作品都已经关联了至少一位演员。</div>
                    </div>

                    <!-- 待分配 = 队列 + 侧栏连续分配（B'，DESIGN-ACTOR-ASSIGN-2026-12-01.md）：
                         弹窗一来一回的摩擦换掉 —— 勾选 n 部 → 输演员 → 一次绑定。 -->
                    <MissingAssign v-else :works="missing" @bound="reloadAll" />
                </template>
            </main>
        </div>

        <ActorMergeModal v-model:show="mergeShow" :from-id="mergeFrom?.actorId ?? ''"
            :from-name="mergeFrom?.canonicalName ?? ''" @merged="onMerged" />
        <AvatarFillPanel v-model:show="taskPanelShow" :job="activeJob" @control="onControlJob"
            @retry="onRetryFailed" @skip="onSkipActors" @open-actor="openActorById" />

        <!-- 全库长任务都走这一道确认：refill 是唯一的全量重刷入口，「清空」已删（无独立价值、
             不可逆、恢复按站点节奏要几小时 —— 2026-12-01 主人裁决：核弹按钮不配挂菜单） -->
        <n-modal v-model:show="refillConfirmShow" preset="card" :bordered="false" style="width: 440px"
            title="重新匹配全部头像与别名">
            <p class="confirm-desc">
                将对全部演员（不含已标记跳过的）重新检索并覆盖头像与别名，走站点节奏，几百人可能要跑几个小时。
                过程中可以随时暂停或终止。
            </p>
            <template #footer>
                <div class="confirm-foot">
                    <n-button size="small" @click="refillConfirmShow = false">取消</n-button>
                    <n-button size="small" type="primary" @click="confirmRefillAll">确定开始</n-button>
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
import useProgressiveList from '@/hooks/useProgressiveList';
import ActorMergeModal from './ActorMergeModal.vue';
import ActorProfileView from './ActorProfileView.vue';
import AvatarFillPanel from './AvatarFillPanel.vue';
import MissingAssign from './MissingAssign.vue';
import { actorFaceUrl } from './actorFace';
import {
    controlAvatarFillJob, fetchActors, fetchAvatarFillJob,
    fetchMissingActorWorks, fillActorAvatars, setActorAvatarSkipApi,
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

/** 演员墙渐进渲染：滚近底部再追加（DOM 总量 = 滚到过的位置） */
const { limit: actorLimit, sentinel: wallSentinel } = useProgressiveList(computed(() => actors.value.length));

const activeId = ref('');
/** 唯一滚动容器（页头不在里面，滚动条才不会被顶到 header 那一行去） */
const bodyRef = ref<HTMLElement | null>(null);
/** 打开演员主页那一刻的墙滚动位置，返回时回填 */
let wallScrollTop = 0;
const profileRefreshTick = ref(0);
const mergeShow = ref(false);
const mergeFrom = ref<ActorDetailRow | null>(null);

// ── 补头像任务实时进度轮询 ────────────────────────────────────────────────
const activeJob = ref<AvatarFillJobSnapshot | null>(null);
const taskPanelShow = ref(false);
/** 结束后的结果点过一次按钮（开过抽屉）就算「已读」，按钮回到「补齐头像」 */
const resultSeen = ref(true);
let jobTimer: number | undefined;
let lastObservedHits = 0;

const jobRunning = computed(() => activeJob.value?.status === 'running' || activeJob.value?.status === 'paused');
const showJobState = computed(() => jobRunning.value || (activeJob.value != null && !resultSeen.value));

const primaryLabel = computed(() => {
    const j = activeJob.value;
    if (!j) return '补齐头像';
    const p = j.progress;
    if (j.status === 'running' || j.status === 'paused') {
        return `${j.status === 'paused' ? '已暂停' : '补头像'} ${p.processed}/${p.total}`;
    }
    if (!resultSeen.value) {
        return `命中 ${p.hits} · 未命中 ${p.misses ?? 0}${p.blocked ? ` · 拦 ${p.blocked}` : ''}`;
    }
    return '补齐头像';
});

function onPrimaryClick() {
    if (showJobState.value && activeJob.value) {
        resultSeen.value = true;
        taskPanelShow.value = true;
        return;
    }
    void fillAll();
}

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

/** 抽屉里标记「抓不到」：全量补从此不再带上她们，墙上是内置占位图 */
async function onSkipActors(ids: string[]) {
    if (!ids.length) return;
    try {
        await Promise.all(ids.map((id) => setActorAvatarSkipApi(id, true)));
        notify('success', '演员', `已标记 ${ids.length} 位不再自动补，墙上显示默认占位图`);
        await reloadActors();
    } catch (e) {
        notify('error', '演员', String(e));
    }
}

/** 抽屉行点击 → 直接进这位演员的主页（手动给图 / 看资料都在那边） */
function openActorById(actorId: string) {
    if (!actorId) return;
    wallScrollTop = bodyRef.value?.scrollTop ?? 0;
    activeId.value = actorId;
}

function onRemovedFromWall() {
    // closeActor 自己会重拉列表，这里不要再补一次
    void closeActor();
}

const wallMenuOptions = [
    { label: '重新匹配全部头像与别名', key: 'refill-all' },
];
const refillConfirmShow = ref(false);

function onWallMenu(key: string) {
    if (key === 'refill-all') refillConfirmShow.value = true;
}

function confirmRefillAll() {
    refillConfirmShow.value = false;
    void startFill(undefined, true);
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

async function startFill(actorIds?: string[], includeExisting = false) {
    filling.value = true;
    lastObservedHits = 0;
    pollFails = 0;
    resultSeen.value = false;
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

.job-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex: 0 0 6px;
    background: var(--ff-on-action);
    animation: actor-pulse 1.2s ease-in-out infinite;
}

/* 按钮合一后的「任务态」：与普通主按钮区分开 —— 中性玻璃面，不抢「起任务」的戏 */
.primary-btn.is-job {
    background: var(--ff-raised);
    color: var(--ff-text-1);
    box-shadow: inset 0 0 0 1px var(--ff-line);

    &:hover:not(:disabled) { background: var(--ff-ctl-hover); }
    &:active:not(:disabled) { background: var(--ff-ctl-hover); }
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

/* 一行**最多 8 个**（主人 2026-12-01 从 6 改 8；2026-11-30 的 6 档作废）。
   做法：最小轨道宽 = `max(108px, (100% - 7 个 gap) / 8)` ——
   容器宽到能塞 9 个时，轨道已被撑到 1/8，第 9 个就放不下；窗口窄了自动退回 108px。
   （84px = 7 × 12px 的 gap，改 gap 记得同步；接密度菜单时换成 `--ff-grid-cols`。） */
.actor-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(max(108px, calc((100% - 84px) / 8)), 1fr));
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
    /* 大量卡片的渲染成本只花在可视区附近：视口外跳过布局/绘制。
       contain-intrinsic-size 给"还没画过"的卡一个高度估计，滚动条不惊跳；
       `auto` = 画过一次后记住真实高度，估计值只在首屏前生效。 */
    content-visibility: auto;
    contain-intrinsic-size: auto 240px;

    &:hover {
        transform: translateY(-2px);
        box-shadow: var(--ff-shadow-1), inset 0 0 0 1px var(--ff-highlight-line);
    }

    &:focus-visible {
        outline: 2px solid var(--ff-highlight);
        outline-offset: 2px;
    }
}

/* 渐进渲染哨兵：1px 占位，进视口即触发追加 */
.grid-sentinel { height: 1px; }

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
