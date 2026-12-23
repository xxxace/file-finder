<template>
    <!-- 还原 2026-11-09 居中磨砂大胶囊工具条：48px 高、999px 全圆角、纯图标格子 + 滑动选框。
         `WorkPreviewOverlay` 与 `WorkDetailOverlay` 共用同一份实现。 -->
    <footer class="ptb-bar" @click.stop>
        <div class="ptb-info">
            <span class="ptb-name" :title="name">{{ name }}</span>
            <span v-if="total > 1" class="ptb-count">{{ index + 1 }} / {{ total }}</span>
        </div>

        <span class="ptb-sep ptb-sep-info" aria-hidden="true" />

        <div ref="toolsRef" class="ptb-tools" @pointerleave="onToolsLeave">
            <div class="ptb-sel" :class="{ 'is-on': sel.on }" :style="selStyle" aria-hidden="true" />

            <!-- ⚠️ 键帽必须用对象写法 `{ text, keys }`：字符串糖整串当 text，
                 `·` 不会被拆、键帽不渲染（11-30 dc8f406 曾写错成字符串，键帽样式丢失）。
                 keys 全部真实绑定于 WorkDetailOverlay 的 window keydown。 -->
            <button v-if="showLocate" type="button" class="ptb-cell"
                v-tip="{ text: locateTip, keys: 'Enter' }" :aria-label="locateTip"
                @pointerenter="onCellEnter" @click="emit('locate-grid')">
                <n-icon :component="LocateOutline" />
            </button>

            <template v-if="total > 1">
                <button type="button" class="ptb-cell" v-tip="{ text: '上一条', keys: '←' }" aria-label="上一条"
                    @pointerenter="onCellEnter" @click="emit('prev')">
                    <n-icon :component="ChevronBackOutline" />
                </button>
                <button type="button" class="ptb-cell" v-tip="{ text: '下一条', keys: '→' }" aria-label="下一条"
                    @pointerenter="onCellEnter" @click="emit('next')">
                    <n-icon :component="ChevronForwardOutline" />
                </button>
            </template>

            <span class="ptb-sep" />

            <button type="button" class="ptb-cell" v-tip="{ text: '缩小', keys: '↓' }" aria-label="缩小"
                @pointerenter="onCellEnter" @click="emit('zoom', -1)">
                <n-icon :component="RemoveOutline" />
            </button>
            <button type="button" class="ptb-cell" v-tip="`原始尺寸（当前 ${Math.round(zoom * 100)}%）`" aria-label="原始尺寸"
                @pointerenter="onCellEnter" @click="emit('zoom', 0)">
                <n-icon :component="ContractOutline" />
            </button>
            <button type="button" class="ptb-cell" v-tip="{ text: '放大', keys: '↑' }" aria-label="放大"
                @pointerenter="onCellEnter" @click="emit('zoom', 1)">
                <n-icon :component="AddOutline" />
            </button>

            <template v-if="showInfoToggle">
                <span class="ptb-sep" />
                <button type="button" class="ptb-cell" :class="{ 'is-active': infoVisible }"
                    :aria-pressed="Boolean(infoVisible)"
                    v-tip="infoVisible ? { text: '隐藏影片资料', keys: 'I' } : { text: '显示影片资料', keys: 'I' }"
                    aria-label="影片资料"
                    @pointerenter="onCellEnter" @click="emit('toggle-info')">
                    <n-icon :component="InformationCircleOutline" />
                </button>
            </template>

            <span class="ptb-sep ptb-sep-wide" />

            <button type="button" class="ptb-cell" v-tip="{ text: '关闭', keys: 'Esc' }" aria-label="关闭"
                @pointerenter="onCellEnter" @click="emit('close')">
                <n-icon :component="CloseOutline" />
            </button>
        </div>
    </footer>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import { NIcon } from 'naive-ui';
import {
    AddOutline, ChevronBackOutline, ChevronForwardOutline, CloseOutline,
    ContractOutline, InformationCircleOutline, LocateOutline, RemoveOutline,
} from '@vicons/ionicons5';

withDefaults(defineProps<{
    name: string;
    index: number;
    total: number;
    zoom: number;
    showInfoToggle?: boolean;
    infoVisible?: boolean;
    showLocate?: boolean;
    locateTip?: string;
}>(), {
    showLocate: true,
    locateTip: '定位到网格',
});

const emit = defineEmits<{
    close: [];
    prev: [];
    next: [];
    'locate-grid': [];
    zoom: [number];
    'toggle-info': [];
}>();

const toolsRef = ref<HTMLElement | null>(null);
const sel = reactive({ on: false, left: 0, width: 0 });
const selStyle = computed(() => ({
    transform: `translateX(${sel.left}px)`,
    width: `${sel.width}px`,
}));

function onCellEnter(e: PointerEvent) {
    const cell = e.currentTarget as HTMLElement | null;
    const box = toolsRef.value;
    if (!cell || !box) return;
    const br = box.getBoundingClientRect();
    const cr = cell.getBoundingClientRect();
    sel.left = cr.left - br.left;
    sel.width = cr.width;
    sel.on = true;
}

function onToolsLeave() {
    sel.on = false;
}
</script>

<style lang="less" scoped>
.ptb-bar {
    position: absolute;
    left: 50%;
    bottom: 12px;
    /* 必须高于氛围层 `.ps-aura`（30）：否则连翻时折射光会盖在按钮上 */
    z-index: 32;
    transform: translateX(-50%);
    box-sizing: border-box;
    /* 视口底部居中定宽：既防切图时短/长文件名伸缩造成按钮横跳，也避开过宽留空 */
    width: min(92vw, 620px);
    height: 48px;
    padding: 0 8px 0 16px;
    border-radius: 999px;
    overflow: hidden;
    display: flex;
    align-items: center;
    background: var(--ff-media-bar-bg);
    backdrop-filter: var(--ff-media-bar-backdrop);
    box-shadow: var(--ff-media-bar-shadow);
    color: var(--ff-media-icon);
}

.ptb-info {
    position: relative;
    flex: 1 1 auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    min-width: 0;
    padding-right: 4px;
}

.ptb-name {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--ff-fs-body);
    font-weight: 500;
    color: var(--ff-media-icon);
}

.ptb-count {
    flex: 0 0 auto;
    font-size: var(--ff-fs-meta);
    color: var(--ff-media-icon);
    opacity: 0.6;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
}

.ptb-tools {
    position: relative;
    display: flex;
    align-items: center;
    flex: 0 0 auto;
}

.ptb-sel {
    position: absolute;
    top: 0;
    height: 36px;
    left: 0;
    width: 0;
    border-radius: var(--ff-r-ctl);
    background: var(--ff-media-bar-sel);
    opacity: 0;
    pointer-events: none;
    transition:
        transform var(--ff-dur-slide) var(--ff-ease-move),
        opacity var(--ff-dur-hover) ease-out;

    &.is-on { opacity: 1; }
    &:not(.is-on) { transition: opacity var(--ff-dur-hover) ease-out; }
}

.ptb-cell {
    position: relative;
    z-index: 1;
    width: 36px;
    height: 36px;
    padding: 0;
    border: 0;
    background: transparent;
    color: var(--ff-media-icon);
    display: grid;
    place-items: center;
    border-radius: var(--ff-r-ctl);
    cursor: pointer;
    font-size: 20px;
    line-height: 1;
    transition: transform 0.18s var(--ff-ease-enter), color 0.14s ease;

    &:hover { color: var(--ff-media-icon-hover); }
    &:active { transform: scale(0.94); }
    &.is-active { background: var(--ff-media-bar-sel); }

    &:focus-visible {
        outline: 2px solid var(--ff-focus-ring);
        outline-offset: -2px;
    }
}

.ptb-sep {
    flex: 0 0 1px;
    width: 1px;
    height: 22px;
    margin: 0 8px;
    background: var(--ff-media-bar-line);
}

.ptb-sep-info {
    height: 20px;
    margin: 0 8px;
}

.ptb-sep-wide {
    margin: 0 8px 0 18px;
}
</style>
