<template>
    <!-- 「演员」一级页：全库演员头像网格 + 待分配演员的影片 + 全幅演员主页。
         点击演员直接切入全幅主页（不再使用局促的窄抽屉），补头像带实时进度条。 -->
    <div class="page">
        <ActorProfileView v-if="activeId" :actor-id="activeId" :filling="jobRunning"
            :refresh-tick="profileRefreshTick" @back="closeActor" @merge="onMerge" @fill-avatar="fillOne"
            @removed-from-wall="onRemovedFromWall" @renamed="refreshAll" @open-actor="switchActor" />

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
                        <input v-model="query" type="text" class="search-input" placeholder="搜名字、别名或拼音" />
                        <button v-if="query" type="button" class="search-clear" title="清空" @click="query = ''">
                            <n-icon :component="CloseOutline" :size="13" />
                        </button>
                    </div>

                    <!-- 新建演员：手建的人（素人 / 站点没有的）也上墙（2026-12-02） -->
                    <button v-if="tab === 'actors'" type="button" class="icon-menu-btn"
                        v-tip="'新建演员'" aria-label="新建演员" @click="newActorEditor = true">
                        <n-icon :component="AddOutline" :size="16" />
                    </button>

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
                        <div v-if="wallLoading && !actors.length" class="actor-grid" aria-busy="true">
                            <div v-for="i in 12" :key="i" class="actor-card sk-card">
                                <div class="face sk" />
                                <div class="card-foot">
                                    <span class="sk sk-name" />
                                    <span class="sk sk-badge" />
                                </div>
                            </div>
                        </div>

                        <div v-else-if="!shownActors.length" class="empty-card">
                            <div class="empty-ico">
                                <n-icon :component="PeopleOutline" :size="28" />
                            </div>
                            <div class="empty-title">{{ query ? '没有匹配的演员' : '还没有入库演员' }}</div>
                            <div class="empty-desc">
                                {{ query ? '试试换个关键词，或者清空搜索查看全部演员。' : '在文件页运行「补封面」或「补全影片资料」后，演员会自动聚合到这里。' }}
                            </div>
                        </div>

                        <div v-else class="actor-grid">
                            <button v-for="a in shownActors.slice(0, actorLimit)" :key="a.actorId" type="button" class="actor-card" @click="openActor(a)">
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
                        <div v-if="shownActors.length > actorLimit" ref="wallSentinel" class="grid-sentinel" aria-hidden="true" />
                    </div>

                    <!-- 「已移出」= 抓来的男演员 + 主人手动移出的。
                         卡片三行：脸 / 名字 + 「N 部」（前两行是点开区，进演员主页）/ 动作行（性别 · 恢复）。
                         脸**保持原亮度**（认人靠脸，压暗就看不清了 · 主人 2026-12-02 裁决）。 -->
                    <div v-else-if="tab === 'hidden'" key="hidden">
                        <!-- 这份**不随墙一起加载**：不在墙上的人是低频名单，第一次切过来才拉。
                             没回来之前不画空态 —— 否则会先闪一行「没有移出的演员」再变出人。 -->
                        <div v-if="!hiddenLoaded" class="hide-none">正在读取…</div>

                        <div v-else-if="!hidden.length" class="empty-card">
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
                                 只在「已移出」里出现 —— 墙上全是女的，筛了也没意义。
                                 数字取**搜索之后**那份：写着「女 12」却只列出 2 位，比没有数字更糊涂。 -->
                            <div v-if="matchedHidden.length" class="hide-filter" role="group" aria-label="按性别筛选已移出的演员">
                                <button v-for="f in hideFilterOptions" :key="f.value" type="button" class="hide-chip"
                                    :class="{ on: hideFilter === f.value }" :aria-pressed="hideFilter === f.value"
                                    @click="toggleHideFilter(f.value)">
                                    <n-icon :component="f.value === 'female' ? FemaleOutline : MaleOutline" :size="12"
                                        :class="f.value === 'female' ? 'gender-female' : 'gender-male'" />
                                    <span>{{ f.label }}</span>
                                    <span class="hide-chip-n">{{ f.count }}</span>
                                </button>
                            </div>

                            <div v-if="!hiddenShown.length" class="hide-none">
                                {{ matchedHidden.length ? `没有${hideFilter === 'female' ? '女' : '男'}演员` : '没有匹配的演员' }}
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

                    <div v-else-if="tab === 'missing' && !missing.length" key="missing-empty" class="empty-card">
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
                    <MissingAssign v-else-if="tab === 'missing'" key="missing" :works="missing" @bound="refreshAll" />
                    <!-- ⚠️ 必须用 v-else-if 接住上面那条链：Transition 只认"单条 v-if 链"，
                         中间再起一个 v-if 就会拆成多个子节点（vite:vue 直接报错）。 -->
                    <!-- 未入库（2026-12-02）：从零补的候选清单。封面卡版式 —— 光给番号没法认出是哪部片
                         （2026-12-02 主人反馈），封面走 /thumb 出口与作品页同一套。每条锚着缓存里的真实
                         目录 ⇒ 位置不用写，建完资料派生索引自动接上。 -->
                    <div v-else-if="tab === 'unknown'" key="unknown" class="unknown-list">
                        <div v-if="!unknownLoaded" class="hide-none">正在读取…</div>
                        <div v-else-if="!notInLibrary.length" class="unknown-empty">
                            缓存里没有"认得出番号但未入库"的目录 —— 都已经入库了
                        </div>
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
                                        <button type="button" class="uk-btn" @click="openCreateMeta(r)">
                                            填写资料
                                        </button>
                                    </div>
                                    <span class="uk-loc" :title="r.locations[0]?.path">
                                        {{ locLine(r) }}
                                    </span>
                                </div>
                            </div>
                        </div>
                    </div>
                </Transition>
            </main>
        </div>

        <ActorAliasModal v-model:show="aliasShow" :actor-id="aliasFor?.actorId ?? ''"
            :actor-name="aliasFor?.canonicalName ?? ''" @merged="onAliasChanged" />
        <AvatarFillPanel v-model:show="taskPanelShow" :job="activeJob" @control="onControlJob"
            @retry="onRetryFailed" @skip="onSkipActors" @open-actor="openActorById" />
        <!-- 新建演员（编辑走演员主页的 ⋯，同一张表单） -->
        <ActorEditModal v-model:show="newActorEditor" :actor="null" @saved="onActorCreated" />
        <!-- 作品资料从零补：直接传 workKey（位置只做兜底展示） -->
        <WorkMetaEditModal v-model:show="unknownCreate.show" :work="null"
            :work-key="unknownCreate.workKey" :from-path="unknownCreate.fromPath" @saved="reloadNotInLibrary" />
    </div>
</template>

<script setup lang="ts">
/**
 * 演员墙 / 已移出 / 待分配 / 未入库 统一走 `/library/*`，**零读盘**：
 * 拔着盘也能把人物关系与资料整理完。
 */
import { computed, nextTick, onActivated, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { NDropdown, NIcon } from 'naive-ui';
import {
    AddOutline, CheckmarkCircleOutline, CloseOutline, EllipsisHorizontal, EyeOffOutline, FemaleOutline, FilmOutline,
    MaleOutline, PeopleOutline, SearchOutline, SparklesOutline,
} from '@vicons/ionicons5';
import useNotify from '@/hooks/useNotify';
import useProgressiveList from '@/hooks/useProgressiveList';
import { thumbUrl } from '@/utils/thumb';
import FfSegment from '@/components/FfSegment/index.vue';
import ActorAliasModal from './ActorAliasModal.vue';
import ActorProfileView from './ActorProfileView.vue';
import AvatarFillPanel from './AvatarFillPanel.vue';
import MissingAssign from './MissingAssign.vue';
import ActorEditModal from './ActorEditModal.vue';
import WorkMetaEditModal from '@/components/WorkPreview/WorkMetaEditModal.vue';
import { actorFaceUrl } from './actorFace';
import { buildIndex, matchIndex } from './actorSearch';
import {
    controlAvatarFillJob, fetchActors, fetchAvatarFillJob, fetchHiddenActors,
    fetchMissingActorWorks, fetchWorksNotInLibrary, fillActorAvatars, setActorAvatarSkipApi,
    setActorWallHiddenApi, type ActorDetailRow, type ActorSummaryRow, type AvatarFillJobSnapshot,
    type MissingActorWorkRow, type NotInLibraryRow,
} from './libraryApi';

const notify = useNotify();
const route = useRoute();
const router = useRouter();
const tab = ref<'actors' | 'missing' | 'hidden' | 'unknown'>('actors');
/** 分段控件三枚（FfSegment 徽标数字实时跟随）。
 *  「已移出」没加载过就不给数字 —— 显示一个假的 0 比不显示更糟。 */
const segOptions = computed(() => [
    { label: '全部演员', value: 'actors', badge: actors.value.length },
    { label: '待分配', value: 'missing', badge: missing.value.length },
    { label: '已移出', value: 'hidden', badge: hiddenLoaded.value ? hidden.value.length : undefined },
    { label: '未入库', value: 'unknown', badge: unknownLoaded.value ? notInLibrary.value.length : undefined },
]);
const query = ref('');
/** 只在**第一次**取墙时用：之后切页签/刷新都保留旧列表静默替换，不闪骨架 */
const wallLoading = ref(true);
const actors = ref<ActorSummaryRow[]>([]);
const missing = ref<MissingActorWorkRow[]>([]);
/** 未入库：缓存里认得出番号、但 works 表还没有的目录 —— 从零补的候选清单 */
const notInLibrary = ref<NotInLibraryRow[]>([]);
const unknownLoaded = ref(false);
/** 已移出：抓来的男演员 + 主人手动移出的（含女演员）。判据在服务端，这里只管画 */
const hidden = ref<ActorSummaryRow[]>([]);
/** 已移出**第一次**读完之前不画空态（否则先闪一行「没有移出的演员」再变出人） */
const hiddenLoaded = ref(false);

/**
 * 搜索全在本地（`actorSearch.ts`）：主名 / 别名 / 拼音首字母一条判据，零请求。
 * 索引按列表建一次，`query` 变化只是内存过滤 —— 所以也不再需要防抖。
 */
const wallIndex = computed(() => buildIndex(actors.value));
const hiddenIndex = computed(() => buildIndex(hidden.value));
/** 墙上真正要画的那份（已过搜索） */
const shownActors = computed(() => matchIndex(wallIndex.value, query.value));
/** 已移出里命中搜索的那份（性别过滤在它之上再叠一层） */
const matchedHidden = computed(() => matchIndex(hiddenIndex.value, query.value));

/** 「已移出」里的性别过滤：null = 不看性别；再点当前这枚就清掉 */
const hideFilter = ref<'female' | 'male' | null>(null);

const hideFilterOptions = computed(() => [
    {
        label: '女', value: 'female' as const,
        count: matchedHidden.value.filter(a => a.gender === 'female').length,
    },
    {
        label: '男', value: 'male' as const,
        count: matchedHidden.value.filter(a => a.gender === 'male').length,
    },
]);
const hiddenShown = computed(() =>
    (hideFilter.value ? matchedHidden.value.filter(a => a.gender === hideFilter.value) : matchedHidden.value));

function toggleHideFilter(g: 'female' | 'male') {
    hideFilter.value = hideFilter.value === g ? null : g;
}

/**
 * 过滤的那一侧清零了就自动取消过滤。
 * 不加这条会出现：恢复完最后一位男演员 → 过滤停在「男」→ 之后新移出的女演员
 * 明明在清单里却不显示（只有两种性别，`女` 上还写着 3）。
 * ⚠️ 看的是 `hidden`（数据本身）而不是 `matchedHidden`：搜索也该能被这条悄悄清掉过滤。
 */
watch(hidden, (rows) => {
    const f = hideFilter.value;
    if (f && !rows.some(a => a.gender === f)) hideFilter.value = null;
});

const filling = ref(false);

/** 演员墙渐进渲染：滚近底部再追加（DOM 总量 = 滚到过的位置）。总数取**过滤后**那份，
 *  否则从搜索里清空关键词时 limit 还停在上一轮的大数字上。 */
const { limit: actorLimit, sentinel: wallSentinel } = useProgressiveList(computed(() => shownActors.value.length));

const activeId = ref('');
/** 唯一滚动容器（页头不在里面，滚动条才不会被顶到 header 那一行去） */
const bodyRef = ref<HTMLElement | null>(null);
/** 打开演员主页那一刻的墙滚动位置，返回时回填 */
let wallScrollTop = 0;
const profileRefreshTick = ref(0);
const aliasShow = ref(false);
/** 新建演员弹窗（编辑走演员主页的 ⋯，同一张表单） */
const newActorEditor = ref(false);

/** 建完直接进她的主页 —— 立刻能看到"她在墙上了"，不用再去墙里找 */
function onActorCreated(actorId: string) {
    void refreshAll();
    if (actorId) openActorById(actorId);
}

/** 从零补：直接带已知番号（位置仅作兜底） */
const unknownCreate = ref({ show: false, workKey: '', fromPath: '' });

function openCreateMeta(row: NotInLibraryRow) {
    unknownCreate.value = { show: true, workKey: row.workKey, fromPath: row.locations[0]?.path ?? '' };
}

/** 位置行显示：`#别名/路径`（与演员主页同一种写法），同一部片还有别处再标 `+N`。
 *  `path` 仍是真锚点（title 上），显示层永远不拿它当数据。 */
function locLine(row: NotInLibraryRow): string {
    const loc = row.locations[0];
    if (!loc) return '位置未知';
    const base = `#${loc.label || loc.serial}/${loc.relPath}`;
    return row.locations.length > 1 ? `${base} +${row.locations.length - 1} 处` : base;
}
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
            void reloadWall();
            // 「已移出」也能单人补头像 ⇒ 已经加载过就一起刷，否则那边一直显示首字
            if (hiddenLoaded.value) void reloadHidden();
            profileRefreshTick.value += 1;
        }
        if (snap && (snap.status === 'running' || snap.status === 'paused')) {
            jobTimer = window.setTimeout(() => { void pollJob(jobId); }, 800);
            return;
        }
        if (snap) {
            notify(snap.status === 'error' ? 'error' : 'success', '演员', snap.message || '头像补齐已结束');
            await refreshAll();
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
        await reloadWall();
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
    if (tab.value === 'missing' || tab.value === 'unknown') return [];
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
});

async function reloadWall() {
    try {
        // 0 部作品的也上墙（主人 2026-12-02 裁决：这个条件不要了）。
        // 必须一起去掉：墙上曾是 `minWorks=1`，而「已移出」没有这个门槛 ⇒
        // 恢复一位 0 部演员，她会从两个清单里同时消失。
        actors.value = await fetchActors();
    } catch (e) {
        notify('error', '演员', String(e));
    } finally {
        wallLoading.value = false;
    }
}

async function reloadMissing() {
    try {
        missing.value = await fetchMissingActorWorks();
    } catch (e) {
        notify('error', '演员', String(e));
    }
}


/** 未入库清单：派生索引 − works 表。不缓存"没加载过"以外的状态，每次切进来都拉最新的 */
async function reloadNotInLibrary() {
    try {
        notInLibrary.value = await fetchWorksNotInLibrary();
    } catch (e) {
        notify('error', '未入库', String(e));
    } finally {
        unknownLoaded.value = true;
    }
}
/**
 * 已移出：**只在真的要看它时拉**（首次切过去 / 之后每次切回）。
 * 它和墙是两份互斥名单，墙上的人再多也不该拖着这份一起等。
 */
async function reloadHidden() {
    try {
        hidden.value = await fetchHiddenActors();
    } catch (e) {
        notify('error', '演员', String(e));
    } finally {
        // 失败也让空态出来：卡在「正在读取…」比"没人 + 一条报错提示"更让人以为程序死了
        hiddenLoaded.value = true;
    }
}

/**
 * 切页签就重取这一路 —— 别处（演员主页、合并、补头像）改完库，
 * 切回来必须是最新的，而不是进页面那一刻的快照。
 */
function loadTab(t: 'actors' | 'missing' | 'hidden' | 'unknown'): Promise<void> {
    if (t === 'hidden') return reloadHidden();
    if (t === 'missing') return reloadMissing();
    if (t === 'unknown') return reloadNotInLibrary();
    return reloadWall();
}

/** 全刷：只刷**已经加载过**的那几路 —— 一次合并不该顺手把没看过的名单也拉下来 */
async function refreshAll(): Promise<void> {
    await Promise.all([
        reloadWall(),
        reloadMissing(),
        hiddenLoaded.value ? reloadHidden() : undefined,
        unknownLoaded.value ? reloadNotInLibrary() : undefined,
    ]);
}

/** 从「已移出」恢复一位：回到墙上（当初按男演员移出的，服务端顺带撤掉标记） */
async function restoreToWall(a: ActorSummaryRow) {
    try {
        await setActorWallHiddenApi(a.actorId, false);
        notify('success', '演员', `已将「${a.canonicalName}」恢复到演员墙`);
        await refreshAll();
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

/** 过滤是即时的（内存 indexOf）：但列表一变，原来的滚动位置就失去意义 ——
 *  人在深处输入会看到一片空白，以为没搜到。所以每次改关键词都回到顶部。 */
watch(query, () => {
    if (bodyRef.value) bodyRef.value.scrollTop = 0;
});

/** 切页签：重取这一路（拿最新的），已移出因此是懒加载 —— 第一次切过去才拉 */
watch(tab, (t) => { void loadTab(t); });

function openActor(a: ActorSummaryRow) {
    // 进主页前记下墙滚到哪了 —— v-show 隐藏时滚动容器被销毁，scrollTop 会归零。
    wallScrollTop = bodyRef.value?.scrollTop ?? 0;
    activeId.value = a.actorId;
}

function switchActor(actorId: string) {
    activeId.value = actorId;
    if (route.query.id) void router.replace({ path: '/actors' });
}

async function closeActor() {
    activeId.value = '';
    if (route.query.id) {
        void router.replace({ path: '/actors' });
    }
    // 等墙重新显示、布局生效后再落回原位；放在 refreshAll 前面，因为列表长度不变时它不改变高度。
    await nextTick();
    if (bodyRef.value) bodyRef.value.scrollTop = wallScrollTop;
    void refreshAll();
}

function onMerge(actor: ActorDetailRow) {
    aliasFor.value = actor;
    aliasShow.value = true;
}

/** 弹窗关闭后统一刷新：合并要给到目标演员，只加别名则留在原地 */
async function onAliasChanged(target: ActorDetailRow | null) {
    await refreshAll();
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

/** 进页面 / 从演员主页回来：刷**已加载过**的那几路（已移出没看过就不拉） */
function enterPage() {
    void refreshAll();
    openFromQuery();
}

onMounted(enterPage);
onActivated(enterPage);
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

.gender-female { color: var(--ff-gender-female); }
.gender-male { color: var(--ff-gender-male); }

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

/* ── 未入库（从零补候选清单） ─────────────────────────────────────────
   与 .actor-grid.off-grid / .actor-card 完全同一套玻璃卡 DNA：
   6 列网格（5 个 gap × 12px = 60px），内边距 var(--ff-sp-2) 包住圆角封面，
   16:10 横版封面 + 两行紧凑卡脚（番号 + 填写资料 | 所在路径）。 */
.unknown-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(max(140px, calc((100% - 60px) / 6)), 1fr));
    gap: var(--ff-sp-3);
}

.unknown-card {
    position: relative;
    padding: var(--ff-sp-2);
    border-radius: var(--ff-radius-card);
    background: var(--ff-glass-bg);
    box-shadow: var(--ff-glass-shadow);
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-2);
    transition: transform 160ms var(--ff-ease-move), box-shadow 160ms var(--ff-ease-move);
    content-visibility: auto;
    contain-intrinsic-size: auto 190px;

    &:hover {
        transform: translateY(-2px);
        box-shadow: var(--ff-shadow-1), inset 0 0 0 1px var(--ff-highlight-line);
    }
}

/* 横版封面：16:10 与演员主页作品卡同比例，圆角与 .face 一致 */
.uk-cover {
    position: relative;
    aspect-ratio: 16 / 10;
    border-radius: var(--ff-radius-ctl);
    overflow: hidden;
    background: var(--ff-raised);
    display: flex;
    align-items: center;
    justify-content: center;

    img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
    }
}

.uk-cover-none {
    width: 100%;
    height: 100%;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 6px;
    color: var(--ff-text-2);
    font-size: var(--ff-fs-meta);
}

.uk-body {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 0 2px 2px;
    min-width: 0;
}

.uk-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    min-width: 0;
}

.uk-key {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--ff-fs-body);
    font-weight: 500;
    color: var(--ff-text-1);
}

.uk-loc {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
}

/* 动作键与 .work-badge / .sex-tag 同源：玻璃底 + 发丝边 */
.uk-btn {
    flex: 0 0 auto;
    padding: 1px 7px;
    border: 0;
    border-radius: var(--ff-radius-pill, 6px);
    background: var(--ff-tag-glass-bg);
    box-shadow: inset 0 0 0 1px var(--ff-tag-glass-line);
    color: var(--ff-text-1);
    font-size: var(--ff-fs-eyebrow);
    font-family: var(--ff-font);
    cursor: pointer;
    transition: background-color 140ms var(--ff-ease-move), box-shadow 140ms var(--ff-ease-move);

    &:hover {
        background: var(--ff-ctl-hover);
        box-shadow: inset 0 0 0 1px var(--ff-highlight-line);
    }
}

.unknown-empty {
    padding: var(--ff-sp-6) 0;
    text-align: center;
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}
</style>
