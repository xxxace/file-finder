<template>
    <!-- 演员详情抽屉：头像 / 别名 / 站点锚点 / 跨盘作品。
         「合并」与「补头像」都是**显式动作**，不做任何自动推断。 -->
    <n-drawer :show="show" :width="480" placement="right" @update:show="onShow">
        <n-drawer-content closable :title="actor?.canonicalName ?? '演员详情'">
            <div v-if="!actor" class="drawer-skeleton" aria-busy="true">
                <div class="sk-head">
                    <div class="sk sk-avatar" />
                    <div class="sk-meta">
                        <div class="sk sk-title" />
                        <div class="sk sk-sub" />
                    </div>
                </div>
                <div class="sk sk-block" />
                <div class="sk sk-block" />
            </div>

            <div v-else class="drawer-body">
                <section class="hero-card">
                    <div class="avatar">
                        <img v-if="actor.avatarThumb" :src="thumbUrl(actor.avatarThumb)" alt="" />
                        <span v-else class="initial">{{ actor.canonicalName.slice(0, 1) }}</span>
                    </div>
                    <div class="head-meta">
                        <div class="name">{{ actor.canonicalName }}</div>
                        <div class="sub">
                            <span>{{ actor.workCount }} 部入库作品</span>
                            <span v-if="actor.avatarSource">· {{ actor.avatarSource }}</span>
                        </div>
                        <div class="acts">
                            <button type="button" class="act-btn" :disabled="filling" @click="fillAvatar">
                                {{ filling ? '补齐中…' : '补头像' }}
                            </button>
                            <button type="button" class="act-btn" @click="emit('merge', actor)">合并 / 设为别名</button>
                        </div>
                    </div>
                </section>

                <section v-if="actor.aliases.length" class="section-card">
                    <h3 class="block-title">别名（{{ actor.aliases.length }}）</h3>
                    <div class="chips">
                        <span v-for="a in actor.aliases" :key="a.aliasNorm" class="chip" :title="`来源：${a.source}`">
                            {{ a.aliasRaw }}
                        </span>
                    </div>
                </section>

                <section v-if="actor.siteRefs.length" class="section-card">
                    <h3 class="block-title">站点锚点</h3>
                    <div class="chips">
                        <span v-for="r in actor.siteRefs" :key="`${r.siteId}${r.externalKey}`" class="chip mono">
                            {{ r.siteId }} · {{ r.externalKey }}
                        </span>
                    </div>
                </section>

                <section class="section-card">
                    <h3 class="block-title">关联作品（{{ actor.works.length }}）</h3>
                    <div v-if="!actor.works.length" class="empty">还没有入库作品</div>
                    <div v-else class="works-list">
                        <div v-for="w in actor.works" :key="w.workKey" class="work-row">
                            <div class="work-main">
                                <div class="work-title" :title="w.title || w.workKey">{{ w.title || w.workKey }}</div>
                                <div class="work-sub">
                                    <span class="code-pill mono">{{ w.workKey }}</span>
                                    <span v-if="w.releaseDate">{{ w.releaseDate }}</span>
                                </div>
                            </div>
                            <div class="work-locs">
                                <button v-for="loc in w.locations" :key="`${loc.serial}${loc.relPath}`" type="button"
                                    class="loc" :class="{ off: !loc.online }"
                                    :title="loc.online ? loc.path : `盘不在线：${loc.path}`" @click="openLocation(loc)">
                                    <span>{{ loc.online ? '定位' : '离线' }}</span>
                                    <span class="loc-serial mono">{{ loc.serial }}</span>
                                </button>
                            </div>
                        </div>
                    </div>
                </section>
            </div>
        </n-drawer-content>
    </n-drawer>
</template>

<script setup lang="ts">
/**
 * ⚠️ 打开抽屉时按 id **重新拉一遍**（不吃列表里的旧快照）：别名/作品可能刚被改过，
 * 用旧对象显示"合并后仍然有两条"是最容易被当成 bug 的形态。
 */
import { ref, watch } from 'vue';
import { ipcRenderer } from 'electron';
import { NDrawer, NDrawerContent } from 'naive-ui';
import useNotify from '@/hooks/useNotify';
import { thumbUrl } from '@/utils/thumb';
import { fetchActor, fillActorAvatars, type ActorDetailRow, type WorkLocationRow } from './libraryApi';

const props = defineProps<{ show: boolean; actorId: string }>();
const emit = defineEmits<{
    'update:show': [boolean];
    merge: [ActorDetailRow];
    refresh: [];
}>();

const notify = useNotify();
const actor = ref<ActorDetailRow | null>(null);
const filling = ref(false);

async function reload() {
    const id = props.actorId;
    if (!id) return;
    if (actor.value?.actorId !== id) actor.value = null;
    try {
        const res = await fetchActor(id);
        if (props.actorId === id) actor.value = res;
    } catch (e) {
        if (props.actorId === id) notify('error', '演员', String(e));
    }
}

watch(() => [props.show, props.actorId] as const, ([show]) => {
    if (show) void reload();
}, { immediate: true });

function onShow(v: boolean) {
    if (!v) emit('update:show', false);
}

async function fillAvatar() {
    if (!actor.value) return;
    filling.value = true;
    try {
        const res = await fillActorAvatars([actor.value.actorId]);
        notify('success', '演员', res.total ? '已开始补头像，稍后回来看看' : (res.message || '没有可补的'));
        emit('refresh');
    } catch (e) {
        notify('error', '演员', String(e));
    } finally {
        filling.value = false;
    }
}

/**
 * 「定位」= 交系统资源管理器打开这个位置（目录就是打开目录）。
 * 离线盘不给按钮行为，只把只读锚点放进 title —— 拔着盘点一下只会弹一句看不懂的系统错。
 */
async function openLocation(loc: WorkLocationRow) {
    if (!loc.online) {
        notify('info', '演员', `这块盘不在线：${loc.path}`);
        return;
    }
    const err = await ipcRenderer.invoke('openFile', loc.path);
    if (err) notify('error', '演员', String(err));
}
</script>

<style lang="less" scoped>
.drawer-skeleton {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-4);
}

.sk-head { display: flex; gap: var(--ff-sp-3); align-items: center; }
.sk { border-radius: var(--ff-radius-ctl); background: var(--ff-raised); animation: dr-pulse 1.4s ease-in-out infinite; }
.sk-avatar { width: 84px; height: 84px; border-radius: var(--ff-radius-card); flex: 0 0 84px; }
.sk-meta { flex: 1; display: flex; flex-direction: column; gap: var(--ff-sp-2); }
.sk-title { width: 60%; height: 20px; }
.sk-sub { width: 40%; height: 14px; }
.sk-block { height: 96px; border-radius: var(--ff-radius-card); }

@keyframes dr-pulse {
    0%, 100% { opacity: 0.55; }
    50% { opacity: 0.95; }
}

.drawer-body {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-3);
}

.hero-card {
    display: flex;
    gap: var(--ff-sp-3);
    align-items: center;
    padding: var(--ff-sp-3);
    border-radius: var(--ff-radius-card);
    background: var(--ff-raised);
}

.avatar {
    width: 84px;
    height: 84px;
    flex: 0 0 84px;
    border-radius: var(--ff-radius-card);
    overflow: hidden;
    background: var(--ff-panel);
    box-shadow: inset 0 0 0 1px var(--ff-card-outline);
    display: flex;
    align-items: center;
    justify-content: center;

    img { width: 100%; height: 100%; object-fit: cover; display: block; }
}

.initial {
    font-size: 24px;
    font-weight: 500;
    color: var(--ff-text-2);
}

.head-meta {
    min-width: 0;
    flex: 1 1 auto;
    display: flex;
    flex-direction: column;
    gap: 4px;
}

.name {
    font-size: 17px;
    font-weight: 600;
    color: var(--ff-text-1);
    word-break: break-word;
}

.sub {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.acts {
    display: flex;
    flex-wrap: wrap;
    gap: var(--ff-sp-2);
    margin-top: var(--ff-sp-1);
}

.act-btn {
    height: 26px;
    padding: 0 10px;
    border: 1px solid var(--ff-line);
    border-radius: var(--ff-radius-ctl);
    background: var(--ff-panel);
    color: var(--ff-text-1);
    font-size: var(--ff-fs-meta);
    cursor: pointer;
    transition: border-color 140ms var(--ff-ease-move), background-color 140ms var(--ff-ease-move);

    &:hover:not(:disabled) {
        border-color: var(--ff-highlight-line);
        background: var(--ff-highlight-weak);
    }

    &:disabled { opacity: 0.55; cursor: not-allowed; }
}

.section-card {
    padding: var(--ff-sp-3);
    border-radius: var(--ff-radius-card);
    background: var(--ff-raised);
}

.block-title {
    margin: 0 0 var(--ff-sp-2);
    font-size: var(--ff-fs-meta);
    font-weight: 500;
    color: var(--ff-text-2);
}

.chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}

.chip {
    padding: 3px 9px;
    border-radius: var(--ff-radius-pill, 6px);
    background: var(--ff-panel);
    box-shadow: inset 0 0 0 1px var(--ff-card-outline);
    color: var(--ff-text-1);
    font-size: var(--ff-fs-meta);
}

.mono { font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace; }

.empty {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.works-list {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-2);
}

.work-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--ff-sp-2);
    padding: var(--ff-sp-2) var(--ff-sp-3);
    border-radius: var(--ff-radius-ctl);
    background: var(--ff-panel);
    box-shadow: inset 0 0 0 1px var(--ff-card-outline);
}

.work-main {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 4px;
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
    align-items: center;
    gap: 6px;
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
}

.code-pill {
    padding: 1px 5px;
    border-radius: 4px;
    background: var(--ff-raised);
    color: var(--ff-text-1);
}

.work-locs {
    display: flex;
    flex-wrap: wrap;
    gap: var(--ff-sp-1);
    flex: 0 0 auto;
}

.loc {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border: 1px solid var(--ff-line);
    background: transparent;
    color: var(--ff-text-1);
    border-radius: var(--ff-radius-ctl);
    padding: 3px 8px;
    font-size: var(--ff-fs-eyebrow);
    cursor: pointer;
    transition: border-color 140ms var(--ff-ease-move), background-color 140ms var(--ff-ease-move);

    &:hover:not(.off) {
        border-color: var(--ff-highlight-line);
        background: var(--ff-highlight-weak);
    }

    &.off {
        opacity: 0.65;
        color: var(--ff-text-2);
        cursor: default;
    }
}

.loc-serial { opacity: 0.7; }
</style>
