<template>
    <!-- 「演员」一级页：全库演员头像网格 + 待分配演员的影片。
         设计判决（§5.4）：**不单开影片库页** —— 影片资料活在放大预览里，
         这一页只承接"以片推人"之后的人物聚合与别名治理。 -->
    <div class="page">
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
                <div class="search-box">
                    <n-icon :component="SearchOutline" :size="14" class="search-ico" />
                    <input v-model="query" type="text" class="search-input" placeholder="搜演员名字或别名" />
                    <button v-if="query" type="button" class="search-clear" title="清空" @click="query = ''">
                        <n-icon :component="CloseOutline" :size="13" />
                    </button>
                </div>

                <button type="button" class="primary-btn" :disabled="filling" @click="fillAll">
                    <n-icon :component="SparklesOutline" :size="14" />
                    {{ filling ? '启动中…' : '补齐头像' }}
                </button>
            </div>
        </header>

        <main class="page-body">
            <template v-if="tab === 'actors'">
                <div v-if="loading && !actors.length" class="actor-grid" aria-busy="true">
                    <div v-for="i in 12" :key="i" class="actor-card sk-card">
                        <div class="face sk" />
                        <div class="sk sk-name" />
                        <div class="sk sk-count" />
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
                            <span class="work-badge">{{ a.workCount }} 部</span>
                        </div>
                        <div class="card-foot">
                            <div class="name" :title="a.canonicalName">{{ a.canonicalName }}</div>
                            <div class="sub-line">
                                <span>{{ a.avatarThumb ? (a.avatarSource || '已缓存头像') : '待补头像' }}</span>
                            </div>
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

        <ActorDetailDrawer v-model:show="drawerShow" :actor-id="activeId" @merge="onMerge" @refresh="reloadAll" />
        <ActorMergeModal v-model:show="mergeShow" :from-id="mergeFrom?.actorId ?? ''"
            :from-name="mergeFrom?.canonicalName ?? ''" @merged="onMerged" />
        <ActorAssignModal v-model:show="assignShow" :work-key="assignKey" @saved="reloadAll" />
    </div>
</template>

<script setup lang="ts">
/**
 * 数据只有两路（演员列表 / 待分配清单），都走 `/library/*`，**零读盘**：
 * 拔着盘也能把人物关系整理完。
 */
import { onActivated, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { NIcon } from 'naive-ui';
import { CheckmarkCircleOutline, CloseOutline, PeopleOutline, SearchOutline, SparklesOutline } from '@vicons/ionicons5';
import useNotify from '@/hooks/useNotify';
import { thumbUrl } from '@/utils/thumb';
import ActorAssignModal from './ActorAssignModal.vue';
import ActorDetailDrawer from './ActorDetailDrawer.vue';
import ActorMergeModal from './ActorMergeModal.vue';
import {
    fetchActors, fetchMissingActorWorks, fillActorAvatars,
    type ActorDetailRow, type ActorSummaryRow, type MissingActorWorkRow,
} from './libraryApi';

const notify = useNotify();
const route = useRoute();
const tab = ref<'actors' | 'missing'>('actors');
const query = ref('');
const loading = ref(true);
const actors = ref<ActorSummaryRow[]>([]);
const missing = ref<MissingActorWorkRow[]>([]);
const filling = ref(false);

const drawerShow = ref(false);
const activeId = ref('');
const mergeShow = ref(false);
const mergeFrom = ref<ActorDetailRow | null>(null);
const assignShow = ref(false);
const assignKey = ref('');

async function reloadActors() {
    try {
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
    activeId.value = a.actorId;
    drawerShow.value = true;
}

function onMerge(actor: ActorDetailRow) {
    mergeFrom.value = actor;
    mergeShow.value = true;
}

async function onMerged(target: ActorDetailRow | null) {
    await reloadAll();
    if (target) {
        activeId.value = target.actorId;
        drawerShow.value = true;
    }
}

function openAssign(workKey: string) {
    assignKey.value = workKey;
    assignShow.value = true;
}

async function fillAll() {
    filling.value = true;
    try {
        const res = await fillActorAvatars();
        notify('success', '演员', res.total ? `已开始补 ${res.total} 位，稍后回来看` : (res.message || '都齐了'));
    } catch (e) {
        notify('error', '演员', String(e));
    } finally {
        filling.value = false;
    }
}

/**
 * `?id=<actorId>` = 从预览层的演员 chip 跳过来：直接把那位演员的抽屉打开。
 * ⚠️ 本页被 KeepAlive 缓存 ⇒ 第二次带 id 进来不会重新 mount，`onActivated` 必须也查一次。
 */
function openFromQuery() {
    const id = String(route.query.id ?? '');
    if (!id) return;
    activeId.value = id;
    drawerShow.value = true;
}

onMounted(() => { void reloadAll(); openFromQuery(); });
onActivated(() => { void reloadAll(); openFromQuery(); });
</script>

<style lang="less" scoped>
.page {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    background: var(--ff-canvas);
}

.page-head {
    position: sticky;
    top: 0;
    z-index: 10;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--ff-sp-4);
    padding: var(--ff-sp-3) var(--ff-sp-6);
    background: var(--ff-glass-cover-bg);
    backdrop-filter: var(--ff-glass-cover-backdrop);
    box-shadow: var(--ff-glass-cover-shadow);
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

.stat-pills {
    display: inline-flex;
    align-items: center;
    padding: 3px;
    border-radius: var(--ff-radius-ctl);
    background: var(--ff-raised);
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
    transition: background-color 140ms var(--ff-ease-move), color 140ms var(--ff-ease-move);

    b {
        font-weight: 600;
        font-variant-numeric: tabular-nums;
    }

    &:hover { color: var(--ff-text-1); }

    &.active {
        background: var(--ff-panel);
        color: var(--ff-text-1);
        box-shadow: var(--ff-shadow-1);
    }
}

.head-acts {
    display: flex;
    align-items: center;
    gap: var(--ff-sp-2);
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

    &:focus-within {
        border-color: var(--ff-highlight-line);
    }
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

.page-body {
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

.actor-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(136px, 1fr));
    gap: var(--ff-sp-3);
}

.actor-card {
    border: 0;
    padding: var(--ff-sp-2);
    border-radius: var(--ff-radius-card);
    background: var(--ff-panel);
    box-shadow: inset 0 0 0 1px var(--ff-card-outline);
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
        width: 44px;
        height: 44px;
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

.work-badge {
    position: absolute;
    right: 6px;
    bottom: 6px;
    padding: 2px 7px;
    border-radius: var(--ff-radius-pill, 6px);
    background: var(--ff-badge-bg);
    backdrop-filter: var(--ff-badge-blur);
    box-shadow: var(--ff-badge-shadow);
    color: var(--ff-on-highlight);
    font-size: var(--ff-fs-eyebrow);
    font-variant-numeric: tabular-nums;
}

.card-foot {
    padding: 0 2px 2px;
    min-width: 0;
}

.name {
    font-size: var(--ff-fs-body);
    font-weight: 500;
    color: var(--ff-text-1);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.sub-line {
    margin-top: 2px;
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.sk-card { cursor: default; &:hover { transform: none; box-shadow: inset 0 0 0 1px var(--ff-card-outline); } }
.sk { background: var(--ff-raised); animation: actor-pulse 1.4s ease-in-out infinite; }
.sk-name { height: 14px; width: 70%; border-radius: 4px; }
.sk-count { height: 11px; width: 42%; border-radius: 4px; }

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

.code-pill {
    flex: 0 0 auto;
    padding: 2px 7px;
    border-radius: var(--ff-radius-pill, 6px);
    background: var(--ff-raised);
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
    background: var(--ff-raised);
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
    background: var(--ff-raised);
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
</style>
