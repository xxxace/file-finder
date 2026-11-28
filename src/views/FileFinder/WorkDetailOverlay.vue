<template>
    <!-- 详情浮层：**单击卡片 = 看详情**（2026-11-28 起）。
         封面降为左侧一项，点它仍然看大图（大图能力一点没砍，见 `WorkPreviewOverlay`）。
         ⚠️ 资料内容全在 `WorkMetaPanel` —— 与放大浮层的侧栏是同一份实现，不复制第二版。
         ⚠️ `suspended`（大图浮层开着时）必须让出键盘：两个监听都挂在 window 的 capture 阶段，
            `stopPropagation` 拦不住同伴，只能各自看门。 -->
    <teleport to="body">
        <transition name="wd">
            <div v-if="show" class="wd" role="dialog" aria-modal="true" @click.self="close">
                <div class="wd-card">
                    <button type="button" class="wd-cover" title="看大图（高分辨率）" @click="emit('open-image')">
                        <img :src="src" :alt="name" draggable="false" />
                        <span class="wd-cover-hint">看大图</span>
                    </button>

                    <div class="wd-main">
                        <WorkMetaPanel :work="work" :loading="loading"
                            @open-actor="(id) => emit('open-actor', id)" @refresh-work="emit('refresh-work')" />
                    </div>
                </div>

                <footer class="wd-bar" @click.stop>
                    <div class="bar-info">
                        <span class="bar-name" :title="name">{{ name }}</span>
                        <span v-if="total > 1" class="bar-count">{{ index + 1 }} / {{ total }}</span>
                    </div>
                    <div class="bar-tools">
                        <button class="tool" title="定位到网格（Enter）" @click="emit('locate-grid')">定位</button>
                        <button v-if="total > 1" class="tool" title="上一条（←）" @click="emit('prev')">上一条</button>
                        <button v-if="total > 1" class="tool" title="下一条（→）" @click="emit('next')">下一条</button>
                        <span class="bar-sep"></span>
                        <button class="tool" title="看大图" @click="emit('open-image')">看大图</button>
                        <button class="tool" title="关闭（Esc）" @click="close">关闭</button>
                    </div>
                </footer>
            </div>
        </transition>
    </teleport>
</template>

<script setup lang="ts">
/**
 * 键盘归属与放大浮层同一套：`Esc` 关、`←/→` 翻、`Enter` 定位。
 * ⚠️ 大图浮层盖在上面时（`suspended`）一个键都不许接 —— 那边正在缩放/翻页。
 */
import { onBeforeUnmount } from 'vue';
import type { WorkDetailRow } from '@/views/Actors/libraryApi';
import WorkMetaPanel from './WorkMetaPanel.vue';

const props = defineProps<{
    show: boolean;
    /** 大图浮层开着 ⇒ 本层让出键盘 */
    suspended: boolean;
    src: string;
    name: string;
    index: number;
    total: number;
    work: WorkDetailRow | null;
    /** 正在取资料（`work` 还是 null 时别显示"没资料"） */
    loading: boolean;
}>();

const emit = defineEmits<{
    close: [];
    prev: [];
    next: [];
    'locate-grid': [];
    'open-image': [];
    'open-actor': [string];
    'refresh-work': [];
}>();

const close = () => emit('close');

const KEY_MIN_MS = 100;
let lastKeyNav = 0;
const navByKey = (delta: -1 | 1) => {
    const now = performance.now();
    if (now - lastKeyNav < KEY_MIN_MS) return;
    lastKeyNav = now;
    if (delta < 0) emit('prev');
    else emit('next');
};

const onKeydown = (e: KeyboardEvent) => {
    if (!props.show || props.suspended) return;
    const stop = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.key === 'Escape') { stop(); close(); return; }
    if (e.key === 'Enter') { stop(); emit('locate-grid'); return; }
    if (e.key === 'ArrowLeft') { stop(); navByKey(-1); return; }
    if (e.key === 'ArrowRight') { stop(); navByKey(1); }
};

window.addEventListener('keydown', onKeydown, true);
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown, true));
</script>

<style lang="less" scoped>
.wd {
    position: fixed;
    inset: 0;
    z-index: 3900;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: var(--ff-sp-4);
    box-sizing: border-box;
    background: var(--ff-lightbox-scrim);
}

/* 卡片高度交给内容，但不许超过视口 —— 超出滚动的是右栏，不是整张卡 */
.wd-card {
    max-width: min(880px, 100%);
    /* 给底部工具条留位（它 absolute 在 sp-4 + 约 38px 高）—— 否则卡片会压在工具条上 */
    max-height: calc(100% - 88px);
    display: flex;
    gap: var(--ff-sp-4);
    padding: var(--ff-sp-4);
    box-sizing: border-box;
    border-radius: var(--ff-radius-card);
    background: var(--ff-panel);
    color: var(--ff-text-1);
    box-shadow: var(--ff-overlay-shadow);
}

.wd-cover {
    position: relative;
    flex: 0 0 300px;
    align-self: flex-start;
    aspect-ratio: 3 / 4;
    /* 窗口矮的时候别把整张卡顶出去：图仍是 contain，只是盒子变矮 */
    max-height: min(100%, 60vh);
    padding: 0;
    border: 0;
    border-radius: var(--ff-radius-card);
    background: var(--ff-raised);
    overflow: hidden;
    cursor: zoom-in;

    img {
        width: 100%;
        height: 100%;
        /* contain 不裁图：横版封面也不该被切掉两边 */
        object-fit: contain;
        display: block;
    }

    &:hover .wd-cover-hint { opacity: 1; }
}

.wd-cover-hint {
    position: absolute;
    right: var(--ff-sp-2);
    bottom: var(--ff-sp-2);
    padding: 2px 8px;
    border-radius: var(--ff-radius-pill, 6px);
    background: var(--ff-panel);
    color: var(--ff-text-1);
    font-size: var(--ff-fs-meta);
    opacity: 0;
    transition: opacity 160ms var(--ff-ease-move);
    pointer-events: none;
}

.wd-main {
    flex: 1 1 auto;
    min-width: 0;
    max-height: 100%;
    overflow-y: auto;
    padding-right: var(--ff-sp-1);
    box-sizing: border-box;
}

.wd-bar {
    position: absolute;
    left: 50%;
    bottom: var(--ff-sp-4);
    transform: translateX(-50%);
    max-width: min(920px, calc(100% - 32px));
    display: flex;
    align-items: center;
    gap: var(--ff-sp-3);
    padding: 6px 10px;
    box-sizing: border-box;
    border-radius: var(--ff-radius-card);
    background: var(--ff-panel);
    color: var(--ff-text-1);
    box-shadow: var(--ff-overlay-shadow);
}

.bar-info {
    display: flex;
    align-items: baseline;
    gap: var(--ff-sp-2);
    min-width: 0;
}

.bar-name {
    max-width: 260px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--ff-fs-body);
}

.bar-count {
    flex: 0 0 auto;
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.bar-tools {
    display: flex;
    align-items: center;
    gap: 2px;
}

.bar-sep {
    width: 1px;
    height: 16px;
    margin: 0 6px;
    background: var(--ff-line);
}

.tool {
    height: 26px;
    padding: 0 10px;
    border: 0;
    border-radius: var(--ff-radius-ctl);
    background: transparent;
    color: var(--ff-text-1);
    font-size: var(--ff-fs-meta);
    cursor: pointer;

    &:hover { background: var(--ff-ctl-on); }
}

/* 进出场：进入 200ms 轻微上浮，退出 140ms 只淡出 */
.wd-enter-active { transition: opacity 200ms var(--ff-ease-enter); }
.wd-leave-active { transition: opacity 140ms ease-out; }
.wd-enter-from, .wd-leave-to { opacity: 0; }
</style>
