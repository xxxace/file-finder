<template>
    <!-- 作品资料栏（**唯一实现**）：放大浮层的侧栏与详情浮层的主体共用这一份。
         只负责画：番号与片名 / 核心字段 / 类型 / 演员 / 简介 / 盘上位置 / 分配入口。
         翻页、缩放、开关都不在这里 —— 那是容器的职责。 -->
    <div class="mp">
        <div v-if="!work && loading" class="mp-skeleton" aria-busy="true">
            <div class="sk sk-eyebrow" />
            <div class="sk sk-title" />
            <div class="sk sk-title sk-short" />
            <div class="sk-grid">
                <div class="sk sk-box" />
                <div class="sk sk-box" />
                <div class="sk sk-box" />
                <div class="sk sk-box" />
            </div>
            <div class="sk sk-line" />
            <div class="sk sk-line sk-short" />
        </div>

        <div v-else-if="!work" class="mp-empty-state">
            <div class="mp-empty-title">暂无入库资料</div>
            <div class="mp-empty-desc">这部作品尚未写入资料库，可通过「补全影片资料」抓取详细信息。</div>
        </div>

        <template v-else>
            <header class="mp-head">
                <div class="mp-eyebrow">
                    <span class="code-badge mono">{{ work.workKey }}</span>
                    <span v-if="work.releaseDate" class="meta-pill">{{ work.releaseDate }}</span>
                    <span v-if="work.duration" class="meta-pill">{{ work.duration }}</span>
                    <span v-if="work.metaSource" class="meta-pill meta-source">{{ work.metaSource }}</span>
                </div>
                <h2 class="mp-title" :title="work.title || work.workKey">{{ work.title || work.workKey }}</h2>
            </header>

            <dl v-if="hasSpecs" class="mp-specs">
                <div v-if="work.director" class="spec-item">
                    <dt>导演</dt>
                    <dd :title="work.director">{{ work.director }}</dd>
                </div>
                <div v-if="work.studio" class="spec-item">
                    <dt>片商</dt>
                    <dd :title="work.studio">{{ work.studio }}</dd>
                </div>
                <div v-if="work.series" class="spec-item spec-wide">
                    <dt>系列</dt>
                    <dd :title="work.series">{{ work.series }}</dd>
                </div>
            </dl>

            <section v-if="work.tags.length" class="mp-block">
                <div class="block-head"><h3>类型标签</h3></div>
                <div class="mp-tags">
                    <span v-for="t in work.tags" :key="t" class="tag">{{ t }}</span>
                </div>
            </section>

            <section class="mp-block">
                <div class="block-head">
                    <h3>出演演员 <span v-if="work.actors.length" class="head-count">{{ work.actors.length }}</span></h3>
                    <button type="button" class="link-btn" @click="assignShow = true">分配 / 编辑</button>
                </div>
                <div v-if="work.actors.length" class="actor-chips">
                    <button v-for="a in work.actors" :key="a.actorId" type="button" class="chip"
                        :title="`查看 ${a.canonicalName}`" @click="emit('open-actor', a.actorId)">
                        <img v-if="a.avatarThumb" :src="thumbUrl(a.avatarThumb)" alt="" />
                        <span v-else class="chip-avatar-fallback">{{ a.canonicalName.slice(0, 1) }}</span>
                        <span class="chip-name">{{ a.canonicalName }}</span>
                    </button>
                </div>
                <div v-else class="mp-empty">这部作品还没有关联演员，点击右上角「分配 / 编辑」添加</div>
            </section>

            <section v-if="work.summary" class="mp-block">
                <div class="block-head"><h3>剧情简介</h3></div>
                <p class="mp-summary" :title="work.summary">{{ work.summary }}</p>
            </section>

            <section v-if="work.locations.length" class="mp-block">
                <div class="block-head"><h3>盘上位置</h3></div>
                <div class="loc-list">
                    <button v-for="loc in work.locations" :key="`${loc.serial}${loc.relPath}`" type="button"
                        class="loc-row" :class="{ off: !loc.online }" :title="loc.path" @click="openLocation(loc)">
                        <span class="loc-kind">{{ loc.kind === 'bare-file' ? '文件' : '目录' }}</span>
                        <span class="loc-path mono">{{ loc.online ? loc.path : `#${loc.serial}/${loc.relPath}` }}</span>
                        <span class="loc-act">{{ loc.online ? (loc.kind === 'bare-file' ? '播放' : '打开') : '离线' }}</span>
                    </button>
                </div>
            </section>
        </template>

        <ActorAssignModal v-model:show="assignShow" :work-key="work?.workKey ?? ''"
            :current-actors="work?.actors ?? []" @saved="emit('refresh-work')" />
    </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { ipcRenderer } from 'electron';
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

const hasSpecs = computed(() => Boolean(props.work?.director || props.work?.studio || props.work?.series));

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
    gap: var(--ff-sp-4);
    min-width: 0;
}

.mp-skeleton {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-3);
    padding: var(--ff-sp-1) 0;
}

.sk {
    border-radius: var(--ff-radius-pill, 6px);
    background: var(--ff-raised);
    animation: mp-pulse 1.4s ease-in-out infinite;
}

.sk-eyebrow { width: 140px; height: 20px; }
.sk-title { width: 92%; height: 22px; }
.sk-line { width: 100%; height: 14px; }
.sk-short { width: 62%; }

.sk-grid {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: var(--ff-sp-2);
}

.sk-box { height: 48px; border-radius: var(--ff-radius-ctl); }

@keyframes mp-pulse {
    0%, 100% { opacity: 0.55; }
    50% { opacity: 0.95; }
}

.mp-empty-state {
    padding: var(--ff-sp-6) var(--ff-sp-4);
    border-radius: var(--ff-radius-ctl);
    background: var(--ff-raised);
    text-align: center;
}

.mp-empty-title {
    font-size: var(--ff-fs-body);
    font-weight: 500;
    color: var(--ff-text-1);
    margin-bottom: var(--ff-sp-1);
}

.mp-empty-desc {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
    line-height: 1.5;
}

.mp-head {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-2);
}

.mp-eyebrow {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
}

.code-badge {
    padding: 2px 8px;
    border-radius: var(--ff-radius-pill, 6px);
    background: var(--ff-raised);
    border: 1px solid var(--ff-line);
    color: var(--ff-text-1);
    font-size: var(--ff-fs-meta);
    font-weight: 500;
    letter-spacing: 0.02em;
}

.meta-pill {
    padding: 2px 8px;
    border-radius: var(--ff-radius-pill, 6px);
    background: var(--ff-raised);
    color: var(--ff-text-2);
    font-size: var(--ff-fs-meta);
}

.meta-source {
    margin-left: auto;
    text-transform: uppercase;
    font-size: var(--ff-fs-eyebrow);
    letter-spacing: 0.04em;
}

.mp-title {
    margin: 0;
    font-size: 17px;
    font-weight: 600;
    line-height: 1.4;
    color: var(--ff-text-1);
    word-break: break-word;
}

.mp-specs {
    margin: 0;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: var(--ff-sp-2);
}

.spec-item {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: var(--ff-sp-2) var(--ff-sp-3);
    border-radius: var(--ff-radius-ctl);
    background: var(--ff-raised);
    min-width: 0;

    dt {
        font-size: var(--ff-fs-eyebrow);
        color: var(--ff-text-2);
    }

    dd {
        margin: 0;
        font-size: var(--ff-fs-body);
        font-weight: 500;
        color: var(--ff-text-1);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
}

.spec-wide {
    grid-column: 1 / -1;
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
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: var(--ff-fs-meta);
        font-weight: 500;
        color: var(--ff-text-2);
    }
}

.head-count {
    padding: 0 6px;
    border-radius: 999px;
    background: var(--ff-raised);
    color: var(--ff-text-2);
    font-size: var(--ff-fs-eyebrow);
}

.link-btn {
    border: 0;
    padding: 2px 8px;
    border-radius: var(--ff-radius-ctl);
    background: transparent;
    color: var(--ff-text-2);
    font-size: var(--ff-fs-meta);
    cursor: pointer;
    transition: background-color 140ms var(--ff-ease-move), color 140ms var(--ff-ease-move);

    &:hover {
        background: var(--ff-ctl-hover);
        color: var(--ff-text-1);
    }
}

.mp-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}

.tag {
    padding: 3px 10px;
    border-radius: var(--ff-radius-pill, 6px);
    background: var(--ff-raised);
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-1);
}

.actor-chips {
    display: flex;
    flex-wrap: wrap;
    gap: var(--ff-sp-2);
}

.chip {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 4px 12px 4px 4px;
    border: 1px solid var(--ff-line);
    border-radius: 999px;
    background: var(--ff-panel);
    color: var(--ff-text-1);
    cursor: pointer;
    font-size: var(--ff-fs-meta);
    transition: border-color 140ms var(--ff-ease-move), background-color 140ms var(--ff-ease-move);

    &:hover {
        border-color: var(--ff-highlight-line);
        background: var(--ff-highlight-weak);
    }

    img, .chip-avatar-fallback {
        width: 24px;
        height: 24px;
        border-radius: 50%;
        flex: 0 0 24px;
    }

    img { object-fit: cover; }
}

.chip-avatar-fallback {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    background: var(--ff-raised);
    color: var(--ff-text-2);
    font-size: var(--ff-fs-eyebrow);
    font-weight: 500;
}

.mp-summary {
    margin: 0;
    padding: var(--ff-sp-3);
    border-radius: var(--ff-radius-ctl);
    background: var(--ff-raised);
    font-size: var(--ff-fs-body);
    line-height: 1.65;
    color: var(--ff-text-2);
    display: -webkit-box;
    -webkit-line-clamp: 5;
    -webkit-box-orient: vertical;
    overflow: hidden;
}

.mp-empty {
    padding: var(--ff-sp-2) var(--ff-sp-3);
    border-radius: var(--ff-radius-ctl);
    background: var(--ff-raised);
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.loc-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.loc-row {
    display: flex;
    align-items: center;
    gap: var(--ff-sp-2);
    padding: var(--ff-sp-2) var(--ff-sp-3);
    border: 1px solid var(--ff-line);
    border-radius: var(--ff-radius-ctl);
    background: var(--ff-panel);
    color: var(--ff-text-1);
    text-align: left;
    cursor: pointer;
    font-size: var(--ff-fs-meta);
    transition: border-color 140ms var(--ff-ease-move), background-color 140ms var(--ff-ease-move);

    &:hover:not(.off) {
        border-color: var(--ff-highlight-line);
        background: var(--ff-highlight-weak);

        .loc-act { color: var(--ff-highlight); }
    }

    &.off {
        opacity: 0.72;
        background: var(--ff-raised);
        color: var(--ff-text-2);
        cursor: default;
    }
}

.loc-kind {
    flex: 0 0 auto;
    padding: 1px 6px;
    border-radius: var(--ff-radius-pill, 6px);
    background: var(--ff-raised);
    color: var(--ff-text-2);
    font-size: var(--ff-fs-eyebrow);
}

.loc-path {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.loc-act {
    flex: 0 0 auto;
    font-weight: 500;
    color: var(--ff-text-2);
}

.mono { font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace; }
</style>
