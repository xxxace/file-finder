<template>
    <!-- 还原 2026-11-09 居中磨砂大胶囊工具条：48px 高、999px 全圆角、纯图标格子 + 滑动选框。
         `WorkPreviewOverlay` 与 `WorkDetailOverlay` 共用同一份实现。 -->
    <footer class="ptb-bar" @click.stop>
        <div class="ptb-info">
            <span class="ptb-name" :title="name">{{ name }}</span>
            <span v-if="total > 1" class="ptb-count">{{ index + 1 }} / {{ total }}</span>
        </div>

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
                    v-tip="infoVisible ? { text: '隐藏影片资料', keys: 'I' } : { text: '显示影片资料', keys: 'I' }" aria-label="切换影片资料"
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
    left: `${sel.left}px`,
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
    max-width: min(92vw, 980px);
    height: 48px;
    padding: 0 10px;
    border-radius: 999px;
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: flex-end;
    background: var(--ff-media-bar-bg);
    backdrop-filter: blur(20px) saturate(140%);
    box-shadow: var(--ff-media-bar-shadow);
    color: var(--ff-media-icon);
}

.ptb-info {
    position: relative;
    display: flex;
    align-items: center;
    min-width: 0;
    padding: 0 12px 0 8px;
}

.ptb-name {
    max-width: min(36vw, 480px);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--ff-fs-body);
    font-weight: 500;
    color: var(--ff-media-icon);
}

.ptb-count {
    margin-left: 10px;
    font-size: var(--ff-fs-meta);
    color: var(--ff-media-icon);
    opacity: 0.55;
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
        left 0.35s cubic-bezier(0.2, 0.8, 0.2, 1),
        width 0.35s cubic-bezier(0.2, 0.8, 0.2, 1),
        opacity 0.18s ease-out;

    &.is-on { opacity: 1; }
    &:not(.is-on) { transition: opacity 0.18s ease-out; }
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
    width: 1px;
    height: 22px;
    margin: 0 8px;
    background: var(--ff-media-bar-line);
}

.ptb-sep-wide {
    margin: 0 8px 0 18px;
}
</style>
