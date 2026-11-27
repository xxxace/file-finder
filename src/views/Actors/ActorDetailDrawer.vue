<template>
    <!-- 演员详情抽屉：头像 / 别名 / 站点锚点 / 跨盘作品。
         「合并」与「补头像」都是**显式动作**，不做任何自动推断。 -->
    <n-drawer :show="show" :width="460" placement="right" @update:show="onShow">
        <n-drawer-content v-if="actor" closable :title="actor.canonicalName">
            <div class="drawer-body">
                <div class="head">
                    <div class="avatar">
                        <img v-if="actor.avatarThumb" :src="thumbUrl(actor.avatarThumb)" alt="" />
                        <span v-else class="initial">{{ actor.canonicalName.slice(0, 1) }}</span>
                    </div>
                    <div class="head-meta">
                        <div class="name">{{ actor.canonicalName }}</div>
                        <div class="sub">{{ actor.workCount }} 部入库作品</div>
                        <div class="acts">
                            <n-button size="tiny" secondary :loading="filling" @click="fillAvatar">补头像</n-button>
                            <n-button size="tiny" secondary @click="emit('merge', actor)">合并 / 设为别名</n-button>
                        </div>
                    </div>
                </div>

                <section v-if="actor.aliases.length" class="block">
                    <h3 class="block-title">别名</h3>
                    <div class="chips">
                        <span v-for="a in actor.aliases" :key="a.aliasNorm" class="chip" :title="`来源：${a.source}`">
                            {{ a.aliasRaw }}
                        </span>
                    </div>
                </section>

                <section v-if="actor.siteRefs.length" class="block">
                    <h3 class="block-title">站点锚点</h3>
                    <div class="chips">
                        <span v-for="r in actor.siteRefs" :key="`${r.siteId}${r.externalKey}`" class="chip mono">
                            {{ r.siteId }} · {{ r.externalKey }}
                        </span>
                    </div>
                </section>

                <section class="block">
                    <h3 class="block-title">作品（{{ actor.works.length }}）</h3>
                    <div v-if="!actor.works.length" class="empty">还没有入库作品</div>
                    <div v-for="w in actor.works" :key="w.workKey" class="work-row">
                        <div class="work-main">
                            <div class="work-title" :title="w.title || w.workKey">{{ w.title || w.workKey }}</div>
                            <div class="work-sub">
                                <span class="mono">{{ w.workKey }}</span>
                                <span v-if="w.releaseDate">· {{ w.releaseDate }}</span>
                            </div>
                        </div>
                        <div class="work-locs">
                            <button v-for="loc in w.locations" :key="`${loc.serial}${loc.relPath}`" class="loc"
                                :class="{ off: !loc.online }" :title="loc.online ? loc.path : `盘不在线：${loc.path}`"
                                @click="openLocation(loc)">
                                {{ loc.online ? '定位' : '离线' }}
                                <span class="loc-serial">{{ loc.serial }}</span>
                            </button>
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
import { NButton, NDrawer, NDrawerContent } from 'naive-ui';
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
    if (!props.actorId) return;
    try {
        actor.value = await fetchActor(props.actorId);
    } catch (e) {
        notify('error', '演员', String(e));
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
.drawer-body {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-4);
}

.head {
    display: flex;
    gap: var(--ff-sp-3);
    align-items: center;
}

.avatar {
    width: 72px;
    height: 72px;
    flex: 0 0 72px;
    border-radius: var(--ff-radius-card);
    overflow: hidden;
    background: var(--ff-raised);
    display: flex;
    align-items: center;
    justify-content: center;

    img { width: 100%; height: 100%; object-fit: cover; }
}

.initial {
    font-size: var(--ff-fs-title);
    color: var(--ff-text-2);
}

.head-meta {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-1);
}

.name {
    font-size: var(--ff-fs-title);
    color: var(--ff-text-1);
}

.sub {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.acts {
    display: flex;
    gap: var(--ff-sp-2);
    margin-top: var(--ff-sp-1);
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
    gap: var(--ff-sp-1);
}

.chip {
    padding: 2px 8px;
    border-radius: var(--ff-radius-pill, 6px);
    background: var(--ff-raised);
    color: var(--ff-text-1);
    font-size: var(--ff-fs-meta);
}

.mono {
    font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
}

.empty {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.work-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--ff-sp-2);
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
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.work-locs {
    display: flex;
    gap: var(--ff-sp-1);
    flex: 0 0 auto;
}

.loc {
    border: 1px solid var(--ff-line);
    background: transparent;
    color: var(--ff-text-1);
    border-radius: var(--ff-radius-ctl);
    padding: 2px 8px;
    font-size: var(--ff-fs-meta);
    cursor: pointer;

    &:hover { background: var(--ff-raised); }
    &.off { color: var(--ff-text-2); cursor: default; }
}

.loc-serial {
    margin-left: 4px;
    opacity: 0.6;
}
</style>
