<template>
    <Transition name="cpm-fade">
        <div
            v-if="item"
            ref="dialogRef"
            class="cpm-backdrop"
            tabindex="-1"
            role="dialog"
            aria-modal="true"
            :aria-label="item.title"
            @click.self="emit('close')"
        >
            <!-- 顶部磨砂标题胶囊 + 关闭 -->
            <header class="cpm-head">
                <div class="cpm-title-pill">
                    <span class="cpm-title">{{ item.title }}</span>
                    <span v-if="item.badge" class="cpm-sep" aria-hidden="true" />
                    <span v-if="item.badge" class="cpm-badge" :data-tone="tone">{{ item.badge }}</span>
                    <span v-if="item.site" class="cpm-site">{{ item.site }}</span>
                </div>
                <button
                    type="button"
                    class="cpm-icon-btn"
                    v-tip="'关闭预览 (Esc)'"
                    aria-label="关闭预览"
                    @click="emit('close')"
                >
                    <n-icon :component="CloseOutline" :size="18" />
                </button>
            </header>

            <!-- 中央大图区：换封面且新旧都有图时并排对比，否则单图居中 -->
            <div class="cpm-stage" @click.self="emit('close')">
                <div v-if="canCompare" class="cpm-compare">
                    <figure class="cpm-pane">
                        <figcaption class="cpm-pane__cap">原封面</figcaption>
                        <div class="cpm-frame">
                            <img :src="oldSrc" alt="原封面" />
                        </div>
                    </figure>
                    <figure class="cpm-pane">
                        <figcaption class="cpm-pane__cap is-new">
                            新封面
                            <span v-if="item.site" class="cpm-pane__sub">· {{ item.site }}</span>
                        </figcaption>
                        <div class="cpm-frame is-new">
                            <img :src="newSrc" alt="新封面" />
                        </div>
                    </figure>
                </div>

                <div v-else class="cpm-single">
                    <div class="cpm-frame">
                        <img :src="newSrc || oldSrc" :alt="item.title" />
                    </div>
                </div>
            </div>

            <!-- 底部磨砂控制胶囊 -->
            <footer class="cpm-bar">
                <button
                    type="button"
                    class="cpm-bar-btn"
                    :disabled="index <= 0"
                    aria-label="上一张"
                    v-tip="'上一张 (←)'"
                    @click="emit('prev')"
                >
                    <n-icon :component="ChevronBackOutline" :size="15" />
                </button>
                <span class="cpm-counter">{{ index + 1 }} / {{ total }}</span>
                <button
                    type="button"
                    class="cpm-bar-btn"
                    :disabled="index >= total - 1"
                    aria-label="下一张"
                    v-tip="'下一张 (→)'"
                    @click="emit('next')"
                >
                    <n-icon :component="ChevronForwardOutline" :size="15" />
                </button>

                <span class="cpm-bar-sep" aria-hidden="true" />

                <button
                    type="button"
                    class="cpm-bar-pill"
                    :class="{ 'is-sel': selected }"
                    :disabled="locked"
                    :aria-pressed="selected"
                    v-tip="locked ? '任务进行中，不可修改勾选' : '切换勾选状态 (Space)'"
                    @click="emit('toggle')"
                >
                    <n-icon :component="CheckmarkOutline" :size="14" />
                    <span>{{ selected ? '已选中写入' : '未选中' }}</span>
                </button>

                <button
                    v-if="canGrab && !locked && item.state !== 'written' && item.state !== 'pending'"
                    type="button"
                    class="cpm-bar-pill"
                    v-tip="'重新抓取站点封面'"
                    @click="emit('grab')"
                >
                    <n-icon :component="CloudDownloadOutline" :size="14" />
                    <span>重抓封面</span>
                </button>

                <button
                    v-if="action !== 'none'"
                    type="button"
                    class="cpm-bar-pill"
                    :disabled="actionDisabled"
                    v-tip="actionDisabled ? '已经到中段了' : (action === 'reframe' ? '换一帧' : '抽一帧当封面')"
                    @click="emit('frame')"
                >
                    <n-icon :component="action === 'reframe' ? RepeatOutline : CameraOutline" :size="14" />
                    <span>{{ action === 'reframe' ? '换一帧' : '抽一帧' }}</span>
                </button>
            </footer>
        </div>
    </Transition>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { useModalOverlay } from '@/hooks/useModalOverlay';
import { NIcon } from 'naive-ui';
import {
    CameraOutline,
    CheckmarkOutline,
    ChevronBackOutline,
    ChevronForwardOutline,
    CloseOutline,
    CloudDownloadOutline,
    RepeatOutline,
} from '@vicons/ionicons5';
import type { CoverAction, CoverItem } from './coverModel';

const props = defineProps<{
    item: CoverItem | null;
    newSrc: string;
    oldSrc: string;
    index: number;
    total: number;
    selected: boolean;
    locked: boolean;
    action: CoverAction;
    actionDisabled?: boolean;
    canGrab?: boolean;
}>();

const emit = defineEmits<{
    close: [];
    prev: [];
    next: [];
    toggle: [];
    grab: [];
    frame: [];
}>();

const canCompare = computed(() => Boolean(props.oldSrc && props.newSrc));
const dialogRef = ref<HTMLElement | null>(null);

// 与其它预览/筛选浮层共用同一份焦点陷阱、关后归还与 Backspace 隔离。
useModalOverlay({
    open: () => Boolean(props.item),
    containerRef: dialogRef,
});

const tone = computed<'ok' | 'warn' | 'err' | 'mute' | ''>(() => {
    switch (props.item?.state) {
        case 'written': return 'ok';
        case 'writefail':
        case 'error': return 'err';
        case 'blocked':
        case 'miss':
        case 'noid': return 'warn';
        case 'idle': return props.item.badge ? 'mute' : '';
        default: return '';
    }
});

function onKeydown(e: KeyboardEvent) {
    if (!props.item) return;
    if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        emit('close');
        return;
    }
    if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (props.index > 0) emit('prev');
        return;
    }
    if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (props.index < props.total - 1) emit('next');
        return;
    }
    if (e.key === ' ') {
        e.preventDefault();
        if (!props.locked) emit('toggle');
    }
}

watch(
    () => Boolean(props.item),
    (open) => {
        if (open) window.addEventListener('keydown', onKeydown, true);
        else window.removeEventListener('keydown', onKeydown, true);
    },
    { immediate: true },
);

onBeforeUnmount(() => {
    window.removeEventListener('keydown', onKeydown, true);
});
</script>

<style lang="less" scoped>
.cpm-backdrop {
    position: fixed;
    inset: 0;
    z-index: 20;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: space-between;
    padding: 18px 24px 22px;
    background: var(--ff-lightbox-scrim);
    backdrop-filter: var(--ff-lightbox-backdrop);
}

.cpm-head {
    width: 100%;
    max-width: 1120px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
}

.cpm-title-pill {
    min-width: 0;
    height: 34px;
    padding: 0 14px;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    background: var(--ff-media-bar-bg);
    backdrop-filter: var(--ff-media-bar-backdrop);
    box-shadow: var(--ff-media-bar-shadow);
    color: var(--ff-media-icon);
    font-size: var(--ff-fs-meta);
}

.cpm-title {
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.cpm-sep {
    width: 1px;
    height: 12px;
    background: var(--ff-media-bar-line);
    flex: none;
}

.cpm-badge {
    flex: none;
    font-weight: 500;

    &[data-tone='ok'] { color: var(--ff-status-ok); }
    &[data-tone='warn'] { color: var(--ff-status-warn); }
    &[data-tone='err'] { color: var(--ff-status-err); }
}

.cpm-site {
    flex: none;
    opacity: 0.78;
}

.cpm-icon-btn {
    flex: none;
    width: 34px;
    height: 34px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: var(--ff-media-bar-bg);
    backdrop-filter: var(--ff-media-bar-backdrop);
    box-shadow: var(--ff-media-bar-shadow);
    color: var(--ff-media-icon);
    cursor: pointer;
    transition: background-color var(--ff-dur-hover) ease, color var(--ff-dur-hover) ease;

    &:hover {
        background: var(--ff-media-bar-sel);
        color: var(--ff-media-icon-hover);
    }
}

.cpm-stage {
    flex: 1;
    width: 100%;
    max-width: 1180px;
    min-height: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 16px 0;
}

.cpm-compare {
    width: 100%;
    height: 100%;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 20px;
    align-items: center;
}

.cpm-pane {
    margin: 0;
    height: 100%;
    min-height: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
}

.cpm-pane__cap {
    height: 24px;
    padding: 0 11px;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--ff-fs-eyebrow);
    font-weight: 500;
    background: var(--ff-media-bar-bg);
    backdrop-filter: var(--ff-media-bar-backdrop);
    box-shadow: var(--ff-media-bar-shadow);
    color: var(--ff-media-icon);

    &.is-new {
        box-shadow: inset 0 0 0 1px var(--ff-highlight-line), var(--ff-media-bar-shadow);
    }
}

.cpm-pane__sub {
    opacity: 0.78;
}

.cpm-single {
    width: 100%;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
}

.cpm-frame {
    max-width: 100%;
    max-height: calc(100vh - 180px);
    border-radius: var(--ff-r-card);
    overflow: hidden;
    background: var(--ff-panel);
    box-shadow: var(--ff-glass-cover-shadow);
    display: flex;
    align-items: center;
    justify-content: center;

    &.is-new {
        box-shadow: 0 0 0 1.5px var(--ff-highlight-line), var(--ff-glass-cover-shadow);
    }

    img {
        display: block;
        max-width: 100%;
        max-height: calc(100vh - 180px);
        object-fit: contain;
    }
}

.cpm-bar {
    height: 40px;
    padding: 0 8px;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    background: var(--ff-media-bar-bg);
    backdrop-filter: var(--ff-media-bar-backdrop);
    box-shadow: var(--ff-media-bar-shadow);
    color: var(--ff-media-icon);
}

.cpm-bar-btn {
    width: 28px;
    height: 28px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    display: grid;
    place-items: center;
    background: transparent;
    color: var(--ff-media-icon);
    cursor: pointer;
    transition: background-color var(--ff-dur-hover) ease, opacity var(--ff-dur-hover) ease;

    &:hover:not(:disabled) {
        background: var(--ff-media-bar-sel);
    }

    &:disabled {
        opacity: 0.35;
        cursor: default;
    }
}

.cpm-counter {
    padding: 0 6px;
    font-size: var(--ff-fs-meta);
    font-variant-numeric: tabular-nums;
    opacity: 0.88;
}

.cpm-bar-sep {
    width: 1px;
    height: 14px;
    margin: 0 4px;
    background: var(--ff-media-bar-line);
}

.cpm-bar-pill {
    height: 28px;
    padding: 0 11px;
    border: 0;
    border-radius: 999px;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    background: transparent;
    color: var(--ff-media-icon);
    font-family: inherit;
    font-size: var(--ff-fs-meta);
    font-weight: 500;
    cursor: pointer;
    transition: background-color var(--ff-dur-hover) ease, color var(--ff-dur-hover) ease;

    &:hover:not(:disabled) {
        background: var(--ff-media-bar-sel);
    }

    &:disabled {
        opacity: 0.38;
        cursor: default;
    }

    &.is-sel {
        background: var(--ff-highlight);
        color: var(--ff-on-highlight);
    }
}

.cpm-fade-enter-active,
.cpm-fade-leave-active {
    transition: opacity var(--ff-dur-enter) ease;
}

.cpm-fade-enter-from,
.cpm-fade-leave-to {
    opacity: 0;
}
</style>
