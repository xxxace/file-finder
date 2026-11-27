<template>
    <!-- 「演员」一级页：全库演员头像网格 + 待分配演员的影片。
         设计判决（§5.4）：**不单开影片库页** —— 影片资料活在放大预览里，
         这一页只承接"以片推人"之后的人物聚合与别名治理。 -->
    <div class="page">
        <header class="page-head">
            <div class="page-head-left">
                <h1>演员</h1>
                <span class="page-sub">{{ subtitle }}</span>
            </div>
            <div class="head-acts">
                <n-input v-model:value="query" size="small" clearable placeholder="搜名字或别名" class="search" />
                <n-button size="small" secondary :loading="filling" @click="fillAll">补齐头像</n-button>
            </div>
        </header>

        <n-tabs v-model:value="tab" type="segment" size="small" class="tabs">
            <n-tab-pane name="actors" :tab="`全部演员（${actors.length}）`">
                <div v-if="!actors.length" class="empty">
                    还没有入库演员。补封面 / 补资料命中后，演员会按「以片推人」自动进来。
                </div>
                <div v-else class="actor-grid">
                    <button v-for="a in actors" :key="a.actorId" class="actor-card" @click="openActor(a)">
                        <div class="face">
                            <img v-if="a.avatarThumb" :src="thumbUrl(a.avatarThumb)" alt="" loading="lazy" />
                            <span v-else class="initial">{{ a.canonicalName.slice(0, 1) }}</span>
                        </div>
                        <div class="name" :title="a.canonicalName">{{ a.canonicalName }}</div>
                        <div class="count">{{ a.workCount }} 部</div>
                    </button>
                </div>
            </n-tab-pane>

            <n-tab-pane name="missing" :tab="`待分配演员影片（${missing.length}）`">
                <div v-if="!missing.length" class="empty">没有待分配的影片 —— 每部入库作品都有人了。</div>
                <div v-else class="work-list">
                    <div v-for="w in missing" :key="w.workKey" class="work-row">
                        <div class="work-main">
                            <div class="work-title" :title="w.title || w.workKey">{{ w.title || w.workKey }}</div>
                            <div class="work-sub">
                                <span class="mono">{{ w.workKey }}</span>
                                <span v-if="w.metaSource">· {{ w.metaSource }}</span>
                                <span v-for="loc in w.locations" :key="`${loc.serial}${loc.relPath}`" class="loc-chip">
                                    {{ loc.online ? loc.path : `#${loc.serial}` }}
                                </span>
                            </div>
                        </div>
                        <n-button size="tiny" secondary @click="openAssign(w.workKey)">分配演员</n-button>
                    </div>
                </div>
            </n-tab-pane>
        </n-tabs>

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
import { computed, onActivated, onMounted, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { NButton, NInput, NTabPane, NTabs } from 'naive-ui';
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
const actors = ref<ActorSummaryRow[]>([]);
const missing = ref<MissingActorWorkRow[]>([]);
const filling = ref(false);

const drawerShow = ref(false);
const activeId = ref('');
const mergeShow = ref(false);
const mergeFrom = ref<ActorDetailRow | null>(null);
const assignShow = ref(false);
const assignKey = ref('');

const subtitle = computed(() => `${actors.value.length} 位演员 · ${missing.value.length} 部待分配`);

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
    await Promise.all([reloadActors(), reloadMissing()]);
}

/** 输入即筛：本地已经是全量（服务端按 q 过滤也没问题，但按键不该打请求） */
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
    padding: 20px 24px 24px;
    box-sizing: border-box;
}

.page-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--ff-sp-3);
    margin-bottom: var(--ff-sp-3);
}

.page-head-left {
    display: flex;
    align-items: baseline;
    gap: var(--ff-sp-2);

    h1 {
        margin: 0;
        font-size: var(--ff-fs-title);
        color: var(--ff-text-1);
    }
}

.page-sub {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.head-acts {
    display: flex;
    align-items: center;
    gap: var(--ff-sp-2);
}

.search { width: 200px; }

.tabs { margin-top: var(--ff-sp-1); }

.empty {
    padding: var(--ff-sp-6) 0;
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.actor-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
    gap: var(--ff-sp-3);
}

.actor-card {
    border: 0;
    padding: 0;
    background: transparent;
    cursor: pointer;
    text-align: left;
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-1);
    border-radius: var(--ff-radius-card);

    &:hover .face { outline-color: var(--ff-highlight-line); }
}

.face {
    aspect-ratio: 1 / 1;
    border-radius: var(--ff-radius-card);
    overflow: hidden;
    background: var(--ff-raised);
    display: flex;
    align-items: center;
    justify-content: center;
    outline: 1px solid transparent;
    transition: outline-color 160ms var(--ff-ease-move);

    img { width: 100%; height: 100%; object-fit: cover; }
}

.initial {
    font-size: var(--ff-fs-title);
    color: var(--ff-text-2);
}

.name {
    font-size: var(--ff-fs-body);
    color: var(--ff-text-1);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.count {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.work-list {
    display: flex;
    flex-direction: column;
}

.work-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--ff-sp-3);
    padding: var(--ff-sp-2) 0;
    border-bottom: 1px solid var(--ff-line);
}

.work-main { min-width: 0; }

.work-title {
    font-size: var(--ff-fs-body);
    color: var(--ff-text-1);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.work-sub {
    display: flex;
    flex-wrap: wrap;
    gap: var(--ff-sp-1);
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.mono { font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace; }

.loc-chip {
    padding: 0 6px;
    border-radius: var(--ff-radius-pill, 6px);
    background: var(--ff-raised);
}
</style>
