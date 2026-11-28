<template>
    <!-- 作品资料栏（**唯一实现**）：放大浮层的侧栏与详情浮层的主体共用这一份。
         只负责画：标题 / 八字段 / 类型 / 简介 / 演员 / 盘上位置 / 分配入口。
         翻页、缩放、开关都不在这里 —— 那是容器的职责。 -->
    <div class="mp">
        <div v-if="!work" class="mp-placeholder">
            {{ loading ? '正在读资料…' : '库里还没有这部作品的资料' }}
        </div>

        <template v-else>
            <header class="mp-head">
                <h2 class="mp-title" :title="work.title || work.workKey">{{ work.title || work.workKey }}</h2>
                <div class="mp-sub">
                    <span class="mono">{{ work.workKey }}</span>
                    <span v-if="work.releaseDate">· {{ work.releaseDate }}</span>
                    <span v-if="work.duration">· {{ work.duration }}</span>
                </div>
            </header>

            <section v-if="work.tags.length" class="mp-block">
                <div class="block-head"><h3>类型</h3></div>
                <div class="mp-tags">
                    <span v-for="t in work.tags" :key="t" class="tag">{{ t }}</span>
                </div>
            </section>

            <dl class="mp-grid">
                <template v-if="work.director"><dt>导演</dt><dd>{{ work.director }}</dd></template>
                <template v-if="work.studio"><dt>片商</dt><dd>{{ work.studio }}</dd></template>
                <template v-if="work.series"><dt>系列</dt><dd>{{ work.series }}</dd></template>
                <template v-if="work.metaSource"><dt>来源</dt><dd>{{ work.metaSource }}</dd></template>
            </dl>

            <p v-if="work.summary" class="mp-summary" :title="work.summary">{{ work.summary }}</p>

            <section class="mp-block">
                <div class="block-head">
                    <h3>演员</h3>
                    <n-button size="tiny" quaternary @click="assignShow = true">分配 / 编辑</n-button>
                </div>
                <div v-if="work.actors.length" class="actor-chips">
                    <button v-for="a in work.actors" :key="a.actorId" class="chip" :title="a.canonicalName"
                        @click="emit('open-actor', a.actorId)">
                        <img v-if="a.avatarThumb" :src="thumbUrl(a.avatarThumb)" alt="" />
                        <span class="chip-name">{{ a.canonicalName }}</span>
                    </button>
                </div>
                <div v-else class="mp-empty">这部片还没有演员 —— 补一个？</div>
            </section>

            <section class="mp-block">
                <div class="block-head"><h3>盘上位置</h3></div>
                <button v-for="loc in work.locations" :key="`${loc.serial}${loc.relPath}`" class="loc-row"
                    :class="{ off: !loc.online }" :title="loc.path" @click="openLocation(loc)">
                    <span class="loc-kind">{{ loc.kind === 'bare-file' ? '文件' : '目录' }}</span>
                    <span class="loc-path">{{ loc.online ? loc.path : `#${loc.serial}/${loc.relPath}` }}</span>
                    <span class="loc-act">{{ loc.online ? (loc.kind === 'bare-file' ? '播放' : '打开') : '离线' }}</span>
                </button>
            </section>
        </template>

        <ActorAssignModal v-model:show="assignShow" :work-key="work?.workKey ?? ''"
            :current-actors="work?.actors ?? []" @saved="emit('refresh-work')" />
    </div>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import { ipcRenderer } from 'electron';
import { NButton } from 'naive-ui';
import useNotify from '@/hooks/useNotify';
import { thumbUrl } from '@/utils/thumb';
import type { WorkDetailRow, WorkLocationRow } from '@/views/Actors/libraryApi';
import ActorAssignModal from '@/views/Actors/ActorAssignModal.vue';

const props = defineProps<{
    work: WorkDetailRow | null;
    /** 正在取资料（此时 `work` 还是 null）—— 别让用户以为"这部没资料" */
    loading?: boolean;
}>();

const emit = defineEmits<{
    'open-actor': [string];
    'refresh-work': [];
}>();

const notify = useNotify();
const assignShow = ref(false);

async function openLocation(loc: WorkLocationRow) {
    if (!loc.online) {
        notify('info', '预览', `这块盘不在线：${loc.path}`);
        return;
    }
    const err = await ipcRenderer.invoke('openFile', loc.path);
    if (err) notify('error', '预览', String(err));
}

// 换片时把分配弹窗收掉：它属于"上一部片"，留在屏幕上会写错库
watch(() => props.work?.workKey, () => { assignShow.value = false; });
</script>

<style lang="less" scoped>
.mp {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-3);
    min-width: 0;
}

.mp-placeholder {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.mp-title {
    margin: 0;
    font-size: var(--ff-fs-title);
    line-height: 1.35;
    color: var(--ff-text-1);
}

.mp-sub {
    margin-top: 2px;
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.mp-tags {
    display: flex;
    flex-wrap: wrap;
    gap: var(--ff-sp-1);
}

.tag {
    padding: 2px 8px;
    border-radius: var(--ff-radius-pill, 6px);
    background: var(--ff-raised);
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-1);
}

.mp-grid {
    margin: 0;
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 4px var(--ff-sp-2);
    font-size: var(--ff-fs-meta);

    dt { color: var(--ff-text-2); }
    dd { margin: 0; color: var(--ff-text-1); }
}

.mp-summary {
    margin: 0;
    font-size: var(--ff-fs-body);
    line-height: 1.6;
    color: var(--ff-text-2);
    /* 长简介最多占 6 行，剩下的收在 title 里 —— 资料卡不该被一段剧情梗概撑爆 */
    display: -webkit-box;
    -webkit-line-clamp: 6;
    -webkit-box-orient: vertical;
    overflow: hidden;
}

.mp-block {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-2);
}

.block-head {
    display: flex;
    align-items: center;
    justify-content: space-between;

    h3 {
        margin: 0;
        font-size: var(--ff-fs-meta);
        font-weight: 500;
        color: var(--ff-text-2);
    }
}

.actor-chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--ff-sp-1);
}

.chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 8px 3px 3px;
    border: 1px solid var(--ff-line);
    border-radius: 999px;
    background: transparent;
    color: var(--ff-text-1);
    cursor: pointer;
    font-size: var(--ff-fs-meta);

    &:hover { border-color: var(--ff-highlight-line); background: var(--ff-highlight-weak); }

    img {
        width: 20px;
        height: 20px;
        border-radius: 50%;
        object-fit: cover;
    }
}

.mp-empty {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.loc-row {
    display: flex;
    align-items: center;
    gap: var(--ff-sp-2);
    padding: 4px 0;
    border: 0;
    background: transparent;
    color: var(--ff-text-1);
    text-align: left;
    cursor: pointer;
    font-size: var(--ff-fs-meta);

    &:hover .loc-act { color: var(--ff-highlight); }
    &.off { color: var(--ff-text-2); cursor: default; }
}

.loc-kind { flex: 0 0 auto; color: var(--ff-text-2); }

.loc-path {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.loc-act { flex: 0 0 auto; color: var(--ff-text-2); }

.mono { font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace; }
</style>
