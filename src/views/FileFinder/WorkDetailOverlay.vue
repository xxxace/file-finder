<template>
    <!-- 详情浮层：**单击卡片 = 看详情**（2026-11-28 起）。
         封面作为左侧视觉锚点自适应比例展示，点击可进入高分辨率大图（`WorkPreviewOverlay`）。
         ⚠️ `suspended`（大图浮层开着时）必须让出键盘：两个监听都挂在 window 的 capture 阶段，
            `stopPropagation` 拦不住同伴，只能各自看门。 -->
    <teleport to="body">
        <transition name="wd">
            <div v-if="show" class="wd" role="dialog" aria-modal="true" @click.self="close">
                <div class="wd-card">
                    <button type="button" class="wd-close" title="关闭（Esc）" aria-label="关闭" @click="close">
                        <n-icon :component="CloseOutline" :size="16" />
                    </button>

                    <div class="wd-media">
                        <button type="button" class="wd-cover" title="点击查看大图" @click="emit('open-image')">
                            <img :src="src" :alt="name" draggable="false" />
                            <span class="wd-cover-hint">
                                <n-icon :component="ExpandOutline" :size="13" />
                                看大图
                            </span>
                        </button>
                    </div>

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
                        <button type="button" class="tool" title="定位到网格（Enter）" @click="emit('locate-grid')">定位</button>
                        <button v-if="total > 1" type="button" class="tool" title="上一条（←）" @click="emit('prev')">上一条</button>
                        <button v-if="total > 1" type="button" class="tool" title="下一条（→）" @click="emit('next')">下一条</button>
                        <span class="bar-sep"></span>
                        <button type="button" class="tool" title="查看高分辨率大图" @click="emit('open-image')">看大图</button>
                        <button type="button" class="tool" title="关闭（Esc）" @click="close">关闭</button>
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
import { NIcon } from 'naive-ui';
import { CloseOutline, ExpandOutline } from '@vicons/ionicons5';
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
    padding: var(--ff-sp-6) var(--ff-sp-6) 84px;
    box-sizing: border-box;
    background: var(--ff-lightbox-scrim);
    backdrop-filter: blur(6px);
}

.wd-card {
    position: relative;
    width: min(980px, 100%);
    max-height: 100%;
    display: flex;
    align-items: stretch;
    gap: var(--ff-sp-6);
    padding: var(--ff-sp-6);
    box-sizing: border-box;
    border-radius: var(--ff-radius-card);
    background: var(--ff-panel);
    color: var(--ff-text-1);
    box-shadow: var(--ff-overlay-shadow), inset 0 0 0 1px var(--ff-overlay-outline);
}

.wd-close {
    position: absolute;
    top: var(--ff-sp-3);
    right: var(--ff-sp-3);
    z-index: 2;
    width: 30px;
    height: 30px;
    padding: 0;
    border: 0;
    border-radius: var(--ff-radius-ctl);
    background: transparent;
    color: var(--ff-text-2);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background-color 140ms var(--ff-ease-move), color 140ms var(--ff-ease-move);

    &:hover {
        background: var(--ff-ctl-hover);
        color: var(--ff-text-1);
    }
}

.wd-media {
    flex: 0 0 42%;
    max-width: 420px;
    min-width: 240px;
    display: flex;
    align-items: center;
    justify-content: center;
}

.wd-cover {
    position: relative;
    width: 100%;
    padding: 0;
    border: 1px solid var(--ff-line);
    border-radius: var(--ff-radius-card);
    background: var(--ff-raised);
    overflow: hidden;
    cursor: zoom-in;
    display: flex;
    align-items: center;
    justify-content: center;
    transition: border-color 160ms var(--ff-ease-move), transform 180ms var(--ff-ease-move);

    img {
        width: 100%;
        height: auto;
        max-height: 68vh;
        object-fit: contain;
        display: block;
    }

    &:hover {
        border-color: var(--ff-highlight-line);
    }

    &:hover .wd-cover-hint {
        opacity: 1;
        transform: translateY(0);
    }
}

.wd-cover-hint {
    position: absolute;
    right: var(--ff-sp-2);
    bottom: var(--ff-sp-2);
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 4px 10px;
    border-radius: var(--ff-radius-pill, 6px);
    background: var(--ff-badge-bg);
    backdrop-filter: var(--ff-badge-blur);
    box-shadow: var(--ff-badge-shadow);
    color: var(--ff-on-highlight);
    font-size: var(--ff-fs-meta);
    opacity: 0;
    transform: translateY(3px);
    transition: opacity 160ms var(--ff-ease-move), transform 160ms var(--ff-ease-move);
    pointer-events: none;
}

.wd-main {
    flex: 1 1 auto;
    min-width: 0;
    max-height: 68vh;
    overflow-y: auto;
    padding-right: var(--ff-sp-3);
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
    padding: 6px 12px;
    box-sizing: border-box;
    border-radius: var(--ff-radius-card);
    background: var(--ff-media-bar-bg);
    backdrop-filter: var(--ff-tip-backdrop);
    color: var(--ff-media-icon);
    box-shadow: var(--ff-media-bar-shadow);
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
    font-weight: 500;
}

.bar-count {
    flex: 0 0 auto;
    font-size: var(--ff-fs-meta);
    opacity: 0.72;
}

.bar-tools {
    display: flex;
    align-items: center;
    gap: 2px;
}

.bar-sep {
    width: 1px;
    height: 14px;
    margin: 0 6px;
    background: var(--ff-media-bar-line);
}

.tool {
    height: 26px;
    padding: 0 10px;
    border: 0;
    border-radius: var(--ff-radius-ctl);
    background: transparent;
    color: var(--ff-media-icon);
    font-size: var(--ff-fs-meta);
    cursor: pointer;
    transition: background-color 140ms var(--ff-ease-move), color 140ms var(--ff-ease-move);

    &:hover {
        background: var(--ff-media-bar-sel);
        color: var(--ff-media-icon-hover);
    }
}

.wd-enter-active { transition: opacity 200ms var(--ff-ease-enter); }
.wd-leave-active { transition: opacity 140ms ease-out; }
.wd-enter-from, .wd-leave-to { opacity: 0; }
</style>
