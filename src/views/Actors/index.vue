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
                    <FfSegment v-model="tab" :options="segOptions" />
                </div>

                <div class="head-acts">
                    <!-- 2026-12-01 主人裁决：补头像入口收进 ⋯ 菜单（见 wallMenuOptions），
                         头部只留「任务进行中/有未读结果」的胶囊；「重新匹配全部」不再暴露。 -->
                    <button v-if="showJobState" type="button" class="job-pill"
                        v-tip="'点击查看补头像任务详情'" @click="onJobPillClick">
                        <span v-if="jobRunning" class="job-dot" />
                        <span class="job-text">{{ jobText }}</span>
                    </button>

                    <div class="search-box">
                        <n-icon :component="SearchOutline" :size="14" class="search-ico" />
                        <input v-model="query" type="text" class="search-input" placeholder="搜演员名字或别名" />
                        <button v-if="query" type="button" class="search-clear" title="清空" @click="query = ''">
                            <n-icon :component="CloseOutline" :size="13" />
                        </button>
                    </div>

                    <!-- 「待分配」页签下菜单是空的（那页没有演员名单）⇒ 整个按钮不出现 -->
                    <n-dropdown v-if="wallMenuOptions.length" trigger="click" placement="bottom-end"
                        :options="wallMenuOptions" @select="onWallMenu">
                        <button type="button" class="icon-menu-btn" v-tip="'更多操作'" aria-label="更多操作">
                            <n-icon :component="EllipsisHorizontal" :size="16" />
                        </button>
                    </n-dropdown>
                </div>
            </header>

            <main ref="bodyRef" class="page-body">
                <!-- Segment 换页过渡（主人 2026-12-01 裁决：不上整页过渡）：进侧 30ms 极短淡入
                     （--ff-dur-enter 现有档位，零新增），出侧无 leave 样式 = 0ms 即删——
                     只抹硬切锐边，不添等待。四个互斥分支（全部演员 / 已移出 / 待分配空态 / 待分配）
                     共用一个 Transition（同一时刻只有一个在渲染）。 -->
                <Transition name="seg-pane">
                    <div v-if="tab === 'actors'" key="actors">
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
                    </div>

                    <!-- 「已移出」= 抓来的男演员 + 主人手动移出的。
                         卡片三行：脸 / 名字 + 「N 部」（前两行是点开区，进演员主页）/ 动作行（性别 · 恢复）。
                         脸**保持原亮度**（认人靠脸，压暗就看不清了 · 主人 2026-12-02 裁决）。 -->
                    <div v-else-if="tab === 'hidden'" key="hidden">
                        <div v-if="!hidden.length" class="empty-card">
                            <div class="empty-ico">
                                <n-icon :component="EyeOffOutline" :size="28" />
                            </div>
                            <div class="empty-title">{{ query ? '没有匹配的演员' : '没有移出的演员' }}</div>
                            <div class="empty-desc">
                                {{ query
                                    ? '试试换个关键词，或者清空搜索查看全部已移出的演员。'
                                    : '在演员主页的 ⋯ 菜单里可以把人「移出墙外」，之后都会出现在这里，随时能恢复。' }}
                            </div>
                        </div>

                        <template v-else>
                            <!-- 性别过滤：两枚等价开关，再点当前这枚 = 取消（回到全部）。
                                 只在「已移出」里出现 —— 墙上全是女的，筛了也没意义。 -->
                            <div class="hide-filter" role="group" aria-label="按性别筛选已移出的演员">
                                <button v-for="f in hideFilterOptions" :key="f.value" type="button" class="hide-chip"
                                    :class="{ on: hideFilter === f.value }" :aria-pressed="hideFilter === f.value"
                                    @click="toggleHideFilter(f.value)">
                                    {{ f.label }}<span class="hide-chip-n">{{ f.count }}</span>
                                </button>
                            </div>

                            <div v-if="!hiddenShown.length" class="hide-none">
                                没有{{ hideFilter === 'female' ? '女' : '男' }}演员
                            </div>
                            <div v-else class="actor-grid off-grid">
                                <div v-for="a in hiddenShown" :key="a.actorId" class="actor-card">
                                    <!-- 点开区 = 脸 + 名字 + 作品数，整块是一个 button（焦点/键盘白拿） -->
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

                                    <!-- 补头像只挂在"没有脸"的卡上。
                                         ⚠️ 必须是 .off-open 的**兄弟节点**：button 不能套 button，
                                            所以它靠绝对定位压在脸的右上角，而不是塞进点开区里。 -->
                                    <button v-if="!actorFaceUrl(a)" type="button" class="face-fill"
                                        v-tip="'补这位的头像'" aria-label="补这位的头像" @click="fillHiddenAvatar(a)">
                                        <n-icon :component="SparklesOutline" :size="12" />
                                    </button>

                                    <!-- 动作行：性别片（点一下翻面，人留在墙外） | 恢复（回墙上） -->
                                    <div class="off-acts">
                                        <button type="button" class="sex-tag sex-btn" :title="sexTip(a)"
                                            @click="flipHiddenGender(a)">
                                            {{ sexLabel(a) }}
                                        </button>
                                        <button type="button" class="restore-btn" @click="restoreToWall(a)">恢复</button>
                                    </div>
                                </div>
                            </div>
                        </template>
                    </div>

                    <div v-else-if="!missing.length" key="missing-empty" class="empty-card">
                        <div class="empty-ico">
                            <n-icon :component="CheckmarkCircleOutline" :size="28" />
                        </div>
                        <div class="empty-title">没有待分配的影片</div>
                        <div class="empty-desc">每一部已入库的作品都已经关联了至少一位演员。</div>
                    </div>

                    <!-- 待分配 = 队列 + 侧栏连续分配（B'，DESIGN-ACTOR-ASSIGN-2026-12-01.md）：
                         弹窗一来一回的摩擦换掉 —— 勾选 n 部 → 输演员 → 一次绑定。
                         ⚠️ 必须是 Transition 的直接子节点：外面包一层 div 会断掉 .mq 的
                         height:100%（父级变成 auto 高度，分栏被压塌）。 -->
                    <MissingAssign v-else key="missing" :works="missing" @bound="reloadAll" />
                </Transition>
            </main>
        </div>

        <ActorAliasModal v-model:show="aliasShow" :actor-id="aliasFor?.actorId ?? ''"
            :actor-name="aliasFor?.canonicalName ?? ''" @merged="onAliasChanged" />
        <AvatarFillPanel v-model:show="taskPanelShow" :job="activeJob" @control="onControlJob"
            @retry="onRetryFailed" @skip="onSkipActors" @open-actor="openActorById" />
    </div>
</template>

<script setup lang="ts">
/**
 * 数据只有两路（演员列表 / 待分配清单），都走 `/library/*`，**零读盘**：
 * 拔着盘也能把人物关系整理完。
 */
import { computed, nextTick, onActivated, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { NDropdown, NIcon } from 'naive-ui';
import {
    CheckmarkCircleOutline, CloseOutline, EllipsisHorizontal, EyeOffOutline, PeopleOutline, SearchOutline,
    SparklesOutline,
} from '@vicons/ionicons5';
import useNotify from '@/hooks/useNotify';
import useProgressiveList from '@/hooks/useProgressiveList';
import FfSegment from '@/components/FfSegment/index.vue';
import ActorAliasModal from './ActorAliasModal.vue';
import ActorProfileView from './ActorProfileView.vue';
import AvatarFillPanel from './AvatarFillPanel.vue';
import MissingAssign from './MissingAssign.vue';
import { actorFaceUrl } from './actorFace';
import {
    controlAvatarFillJob, fetchActors, fetchAvatarFillJob, fetchHiddenActors,
    fetchMissingActorWorks, fillActorAvatars, setActorAvatarSkipApi, setActorWallHiddenApi,
    type ActorDetailRow, type ActorSummaryRow, type AvatarFillJobSnapshot, type MissingActorWorkRow,
} from './libraryApi';

const notify = useNotify();
const route = useRoute();
const router = useRouter();
const tab = ref<'actors' | 'missing' | 'hidden'>('actors');
/** 分段控件三枚（FfSegment 徽标数字实时跟随） */
const segOptions = computed(() => [
    { label: '全部演员', value: 'actors', badge: actors.value.length },
    { label: '待分配', value: 'missing', badge: missing.value.length },
    { label: '已移出', value: 'hidden', badge: hidden.value.length },
]);
const query = ref('');
const loading = ref(true);
const actors = ref<ActorSummaryRow[]>([]);
const missing = ref<MissingActorWorkRow[]>([]);
/** 已移出：抓来的男演员 + 主人手动移出的（含女演员）。判据在服务端，这里只管画 */
const hidden = ref<ActorSummaryRow[]>([]);
/** 「已移出」里的性别过滤：null = 不看性别；再点当前这枚就清掉 */
const hideFilter = ref<'female' | 'male' | null>(null);

const hideFilterOptions = computed(() => [
    { label: '女', value: 'female' as const, count: hidden.value.filter(a => a.gender === 'female').length },
    { label: '男', value: 'male' as const, count: hidden.value.filter(a => a.gender === 'male').length },
]);
const hiddenShown = computed(() =>
    (hideFilter.value ? hidden.value.filter(a => a.gender === hideFilter.value) : hidden.value));

function toggleHideFilter(g: 'female' | 'male') {
    hideFilter.value = hideFilter.value === g ? null : g;
}

/**
 * 过滤的那一侧清零了就自动取消过滤。
 * 不加这条会出现：恢复完最后一位男演员 → 过滤停在「男」→ 之后新移出的女演员
 * 明明在清单里却不显示（只有两种性别，`女` 上还写着 3）。
 */
watch(hidden, (rows) => {
    const f = hideFilter.value;
    if (f && !rows.some(a => a.gender === f)) hideFilter.value = null;
});

const filling = ref(false);

/** 演员墙渐进渲染：滚近底部再追加（DOM 总量 = 滚到过的位置） */
const { limit: actorLimit, sentinel: wallSentinel } = useProgressiveList(computed(() => actors.value.length));

const activeId = ref('');
/** 唯一滚动容器（页头不在里面，滚动条才不会被顶到 header 那一行去） */
const bodyRef = ref<HTMLElement | null>(null);
/** 打开演员主页那一刻的墙滚动位置，返回时回填 */
let wallScrollTop = 0;
const profileRefreshTick = ref(0);
const aliasShow = ref(false);
const aliasFor = ref<ActorDetailRow | null>(null);

// ── 补头像任务实时进度轮询 ────────────────────────────────────────────────
const activeJob = ref<AvatarFillJobSnapshot | null>(null);
const taskPanelShow = ref(false);
/** 结束后的结果点过一次按钮（开过抽屉）就算「已读」，按钮回到「补齐头像」 */
const resultSeen = ref(true);
let jobTimer: number | undefined;
let lastObservedHits = 0;

const jobRunning = computed(() => activeJob.value?.status === 'running' || activeJob.value?.status === 'paused');
const showJobState = computed(() => jobRunning.value || (activeJob.value != null && !resultSeen.value));

/** 任务胶囊文案：进行中报进度，结束未读报结果（点开抽屉即算已读） */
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
            // 「已移出」也能单人补头像 ⇒ 每拿到一张也要刷这一路，否则那边一直显示首字
            void reloadHidden();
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
    await startFill({ ids });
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

/** 补头像入口收进 ⋯ 菜单（2026-12-01 主人裁决：头部不放常驻大按钮）；
    「重新匹配全部头像与别名」不再暴露给用户——它是几小时级的全量重刷核弹。
    ⚠️ libraryApi 的 includeExisting 能力保留（服务端接口不动），只是 UI 无入口。

    2026-12-02：**补的就是当前页签看见的人**，所以文案带上页签名；
    「待分配」这一页没有演员名单 ⇒ 整个 ⋯ 不出现（菜单里本来也只有这一项）。 */
const wallMenuOptions = computed(() => {
    if (tab.value === 'missing') return [];
    const scopeName = tab.value === 'hidden' ? '已移出' : '全部演员';
    return [
        {
            label: jobRunning.value ? '补头像进行中…' : `补齐头像 · ${scopeName}`,
            key: 'fill-all',
            disabled: Boolean(filling.value || jobRunning.value),
        },
    ];
});

function onWallMenu(key: string) {
    if (key === 'fill-all') void fillAll();
}

onBeforeUnmount(() => {
    stopJobPoll();
    window.clearTimeout(searchTimer); // 防抖搜索的尾巴：卸载后不该再发请求、再改 ref
});

async function reloadActors() {
    try {
        // 0 部作品的也上墙（主人 2026-12-02 裁决：这个条件不要了）。
        // 必须一起去掉：墙上曾是 `minWorks=1`，而「已移出」没有这个门槛 ⇒
        // 恢复一位 0 部演员，她会从两个清单里同时消失。
        actors.value = await fetchActors(query.value.trim());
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

async function reloadHidden() {
    try {
        hidden.value = await fetchHiddenActors(query.value.trim());
    } catch (e) {
        notify('error', '演员', String(e));
    }
}

async function reloadAll() {
    loading.value = true;
    try {
        await Promise.all([reloadActors(), reloadMissing(), reloadHidden()]);
    } finally {
        loading.value = false;
    }
}

/** 从「已移出」恢复一位：回到墙上（当初按男演员移出的，服务端顺带撤掉标记） */
async function restoreToWall(a: ActorSummaryRow) {
    try {
        await setActorWallHiddenApi(a.actorId, false);
        notify('success', '演员', `已将「${a.canonicalName}」恢复到演员墙`);
        await reloadAll();
    } catch (e) {
        notify('error', '演员', String(e));
    }
}

function sexLabel(a: ActorSummaryRow): string {
    return a.gender === 'female' ? '女' : a.gender === 'male' ? '男' : '未定';
}

function sexTip(a: ActorSummaryRow): string {
    return `当前按「${sexLabel(a)}」记着，点一下改成「${a.gender === 'female' ? '男' : '女'}」`;
}

/**
 * 就地改性别（标错了的那位）。
 *
 * **只改性别，不把人挪出这一屏** ⇒ 带 `hidden=true`：当初按男演员移出的那条一转成女，
 * 本来会自己跑回墙上；可主人此刻只是要纠正一个错标记，不是要恢复她。
 * 要不要上墙，是旁边「恢复」那个按钮的事。
 */
async function flipHiddenGender(a: ActorSummaryRow) {
    const next = a.gender === 'female' ? 'male' : 'female';
    try {
        await setActorWallHiddenApi(a.actorId, true, next);
        await reloadHidden(); // 人还在墙外 ⇒ 墙上那份不用重取
    } catch (e) {
        notify('error', '演员', String(e));
    }
}

/** 单人补头像：复用墙上同一套任务（进度胶囊 / 暂停 / 结果面板），不另开一条路 */
function fillHiddenAvatar(a: ActorSummaryRow) {
    void startFill({ ids: [a.actorId] });
}

/** 防抖搜索：180ms 后向服务端按名字/别名过滤（墙上与已移出共用同一个搜索框） */
let searchTimer = 0;
watch(query, () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => {
        void reloadActors();
        void reloadHidden();
    }, 180);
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
    aliasFor.value = actor;
    aliasShow.value = true;
}

/** 弹窗关闭后统一刷新：合并要给到目标演员，只加别名则留在原地 */
async function onAliasChanged(target: ActorDetailRow | null) {
    await reloadAll();
    if (target) {
        activeId.value = target.actorId;
    }
    profileRefreshTick.value += 1;
}

/**
 * 起一次补头像任务。三条入口共用这一份（菜单的按页签、主页的单人、结果面板的重试）——
 * 传 `ids` 就只补这几位，不传就补 `scope` 这页里没头像的（名单由服务端生成）。
 */
async function startFill(opts: { ids?: string[]; scope?: 'wall' | 'hidden'; includeExisting?: boolean } = {}) {
    filling.value = true;
    lastObservedHits = 0;
    pollFails = 0;
    resultSeen.value = false;
    try {
        const res = await fillActorAvatars(opts.ids, opts.includeExisting ?? false, opts.scope);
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

/** 当前页签对应的名单范围（「待分配」没有名单，回落到墙上那份） */
const fillScope = computed<'wall' | 'hidden'>(() => (tab.value === 'hidden' ? 'hidden' : 'wall'));

const fillAll = () => startFill({ scope: fillScope.value });
const fillOne = (actorId: string) => startFill({ ids: [actorId] });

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
/* 右侧补滚动条宽：page-body 的滚动条吃掉内容区 8px，页头不补就对不齐网格右缘；
   page-body 同时 scrollbar-gutter: stable（不滚动时也预留）⇒ 两态边缘都稳定 */
.page-head {
    flex: 0 0 auto;
    height: var(--ff-header-h);
    box-sizing: border-box;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--ff-sp-4);
    padding: 0 calc(var(--ff-sp-6) + var(--ff-scrollbar-w)) 0 var(--ff-sp-6);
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
    background: var(--ff-highlight);
    animation: actor-pulse 1.2s ease-in-out infinite;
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

/* 任务胶囊：进行中/有未读结果才出现（补头像入口已收进 ⋯ 菜单）。
   底用 --ff-highlight-weak（高亮弱底是"有活动任务"的既有语义），hover 抬一档。 */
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

.job-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

/* 唯一滚动容器（页头不在里面 ⇒ 滚动条只在内容区，不会顶到页头那一行）。
   scrollbar-gutter: stable：不滚动也预留滚动条位 ⇒ 网格右缘在两态间不横跳，
   页头的 +scrollbar-w 补偿才恒成立 */
.page-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    scrollbar-gutter: stable;
    padding: var(--ff-sp-4) var(--ff-sp-6) var(--ff-sp-6);
}

/* Segment 换页：只给进侧 30ms 淡入（--ff-dur-enter 现有档位），出侧不写 leave
   样式 ⇒ Vue 检测不到过渡 = 0ms 即删，两树从不同屏（主人裁决不上整页过渡） */
.seg-pane-enter-active { transition: opacity var(--ff-dur-enter) linear; }
.seg-pane-enter-from { opacity: 0; }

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

/* 卡脚上的小片（「N 部」与「男/女」共用一份材质：玻璃底 + 发丝边） */
.work-badge,
.sex-tag {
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

/* ── 「已移出」页签 ────────────────────────────────────────────────────────
   卡片材料与墙上同一套（同一个 .actor-card），但内容多一行：
   脸 + 名字/作品数（点开区）→ 动作行（性别 | 恢复）。
   多两个可点控件 ⇒ 6 列（墙上 8 列），否则名字只剩 4 个字、动作行挤成一条缝。
   （5 个 gap × 12px = 60px，改 gap 记得同步这个数。） */
.actor-grid.off-grid {
    grid-template-columns: repeat(auto-fill, minmax(max(140px, calc((100% - 60px) / 6)), 1fr));
}

/* 点开区：整块是一个 <button>（不是 div + role），键盘与焦点环都白拿 */
.off-open {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-2);
    width: 100%;
    padding: 0;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;

    &:focus-visible {
        outline: 2px solid var(--ff-highlight);
        outline-offset: 2px;
        border-radius: var(--ff-radius-ctl);
    }
}

/* 动作行：性别片按内容宽、恢复占满剩下的；两个命中区都 24px 高 */
.off-acts {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 6px;
    align-items: center;
}

/* 性别片在「已移出」里是**可点**的：改性别，不改变移出状态 */
.sex-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    height: 24px;
    padding: 0 8px;
    border: 0;
    font-family: var(--ff-font);
    cursor: pointer;
    transition: background-color 140ms var(--ff-ease-move);

    &:hover { background: var(--ff-ctl-hover); }
}

/* 单人补头像：只出现在"没有脸"的卡上（有人脸时不在脸上叠任何东西 · 2026-11-30 裁决）。
   定位贴着卡内边距（8px）+ 4px = 12px，正好落在脸的右上角里。 */
.face-fill {
    position: absolute;
    top: 12px;
    right: 12px;
    width: 22px;
    height: 22px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: var(--ff-panel);
    box-shadow: inset 0 0 0 1px var(--ff-line);
    color: var(--ff-text-1);
    cursor: pointer;
    transition: background-color 140ms var(--ff-ease-move);

    &:hover { background: var(--ff-ctl-hover); }
}

.restore-btn {
    height: 24px;
    border: 1px solid var(--ff-line);
    border-radius: var(--ff-radius-ctl);
    background: var(--ff-field);
    color: var(--ff-text-1);
    font-family: var(--ff-font);
    font-size: var(--ff-fs-eyebrow);
    cursor: pointer;
    transition: background-color 140ms var(--ff-ease-move), border-color 140ms var(--ff-ease-move);

    &:hover {
        background: var(--ff-ctl-on);
        border-color: var(--ff-highlight-line);
    }
}

/* 性别过滤：两枚等价开关（再点当前这枚 = 取消）。
   选中只提字色 + 高亮弱底，彩色不当装饰用。 */
.hide-filter {
    display: flex;
    align-items: center;
    gap: var(--ff-sp-2);
    margin-bottom: var(--ff-sp-3);
}

.hide-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    height: 26px;
    padding: 0 10px;
    border: 1px solid var(--ff-line);
    border-radius: 999px;
    background: var(--ff-panel);
    color: var(--ff-text-2);
    font-family: var(--ff-font);
    font-size: var(--ff-fs-eyebrow);
    cursor: pointer;
    transition: background-color 140ms var(--ff-ease-move), color 140ms var(--ff-ease-move);

    &:hover { color: var(--ff-text-1); }

    &.on {
        background: var(--ff-highlight-weak);
        box-shadow: inset 0 0 0 1px var(--ff-highlight-line);
        color: var(--ff-text-1);
    }
}

.hide-chip-n {
    color: inherit;
    font-variant-numeric: tabular-nums;
    opacity: 0.75;
}

/* 过滤没命中：一行字，不撑一张大空卡（那不是"没有演员"，只是"这半边没有"） */
.hide-none {
    padding: var(--ff-sp-6) 0;
    text-align: center;
    color: var(--ff-text-2);
    font-size: var(--ff-fs-meta);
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
</style>
