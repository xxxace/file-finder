<template>
    <!-- 场地恒为暗房（`engine.ts` 写死暗色），HUD 用 `--ff-tunnel-hud-*`：
         浅色取"暗色磨砂的反向配方"（亮瓷白磨砂），不随界面浅色翻成白页媒体条。
         空态/加载态在页面层，仍随界面主题。 -->
    <div
        ref="containerRef"
        class="tunnel-container"
        :class="{ 'is-fullscreen': isFullscreen, 'hide-cursor': isCursorHidden }"
        @mousemove="onCanvasActivity"
        @wheel="onCanvasActivity"
        @pointerdown="onCanvasActivity"
        @mouseleave="onContainerMouseLeave"
    >
        <!-- 3D WebGL 画布宿主容器 -->
        <div ref="stageRef" class="tunnel-stage"></div>
        <div class="tunnel-sr-only" role="status" aria-live="polite" aria-atomic="true">
            {{ activeCover ? `当前封面：${activeCover.title}` : '' }}
        </div>

        <!-- 顶部 HUD 工具栏 -->
        <div class="hud-top">
            <div class="hud-left">
                <button v-if="showBack" type="button" class="hud-btn" @click="$emit('back')">
                    <svg viewBox="0 0 24 24" class="hud-icon">
                        <path fill="currentColor" d="M20 11H7.83l5.59-5.59L12 4l-8 8l8 8l1.41-1.41L7.83 13H20v-2z" />
                    </svg>
                    <span>返回</span>
                </button>
                <div class="hud-badge">
                    <span class="hud-dot"></span>
                    <span class="hud-title">3D 封面漫游</span>
                    <span class="hud-count">{{ items.length }} 张封面</span>
                </div>

                <span v-if="disks && disks.length > 1" class="hud-select-wrap">
                    <select class="hud-select" aria-label="切换磁盘" :value="selectedSerial" @change="$emit('change-serial', ($event.target as HTMLSelectElement).value)">
                        <option value="">全部磁盘</option>
                        <option v-for="d in disks" :key="d.serial" :value="d.serial">{{ d.name }}</option>
                    </select>
                    <!-- 箭头画在外面：`select` 里塞不进伪元素，而写死 stroke 色的 data-URI 在浅色主题下会白上白 -->
                    <svg class="hud-select-arrow" viewBox="0 0 24 24" aria-hidden="true">
                        <path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M6 9l6 6 6-6" />
                    </svg>
                </span>
            </div>

            <div class="hud-right">
                <button type="button" class="hud-btn" :class="{ 'is-active': isPaused }" @click="togglePause"
                    v-tip="isPaused ? { text: '继续自动穿行', keys: 'Space' } : { text: '暂停漫游', keys: 'Space' }">
                    <svg viewBox="0 0 24 24" class="hud-icon">
                        <path v-if="isPaused" fill="currentColor" d="M8 5v14l11-7z" />
                        <path v-else fill="currentColor" d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
                    </svg>
                    <span>{{ isPaused ? '已暂停' : '自动漫游' }}</span>
                </button>

                <button
                    type="button"
                    class="hud-btn"
                    :aria-label="isFullscreen ? '退出全屏' : '全屏体验'"
                    v-tip="isFullscreen ? '退出全屏' : '全屏体验'"
                    @click="toggleFullscreen"
                >
                    <svg viewBox="0 0 24 24" class="hud-icon">
                        <path v-if="isFullscreen" fill="currentColor" d="M5 16h3v3h2v-5H5v2zm3-8H5v2h5V5H8v3zm6 11h2v-3h3v-2h-5v5zm2-11V5h-2v5h5V8h-3z" />
                        <path v-else fill="currentColor" d="M7 14H5v5h5v-2H7v-3zm-2-4h2V7h3V5H5v5zm12 7h-3v2h5v-5h-2v3zM14 5v2h3v3h2V5h-5z" />
                    </svg>
                </button>

                <div class="hud-fps" v-tip="{ text: '实时渲染帧率' }">
                    {{ fps }} FPS
                </div>
            </div>
        </div>

        <!-- 居中操作指引气泡（入场后渐隐） -->
        <Transition name="fade">
            <div v-if="showHint" class="hud-hint">
                <span class="hint-tag">滚轮 / 拖拽</span> 穿梭隧道 · 
                <span class="hint-tag">鼠标悬停</span> 磁吸抬起 · 
                <span class="hint-tag">点击封面</span> 沿弧线居中对焦 · 
                <span class="hint-tag">方向键</span> 切换邻近 · 
                <span class="hint-tag">空格</span> 暂停
            </div>
        </Transition>

        <!-- 底部焦点封面详情操作面板（统一设计规范，按活动状态显隐） -->
        <Transition name="slide-up">
            <div
                v-if="activeCover && isHudActive"
                class="hud-bottom-card"
                @mouseenter="onCardMouseEnter"
                @mouseleave="onCardMouseLeave"
            >
                <div class="card-thumb-wrap">
                    <img v-if="activeCover.previewSrc || activeCover.src" :src="activeCover.previewSrc || activeCover.src" class="card-thumb-img" alt="" />
                    <div v-else class="card-thumb-fallback"></div>
                </div>
                <div class="card-info">
                    <div class="card-title" :title="activeCover.title">{{ activeCover.title }}</div>
                    <div class="card-meta">
                        <span v-if="activeCover.raw?.serial" class="meta-chip">{{ activeCover.raw.serial }}</span>
                        <span v-if="activeCover.raw?.dir" class="meta-dir" :title="activeCover.raw.dir">
                            {{ activeCover.raw.dir }}
                        </span>
                        <span v-if="activeCover.raw?.size" class="meta-chip">{{ formatSize(activeCover.raw.size) }}</span>
                    </div>
                </div>
                <div class="card-actions">
                    <button type="button" class="hud-action hud-action--primary" @click="handleSelect">
                        <n-icon :component="PlayOutline" :size="14" />
                        播放
                    </button>
                    <button
                        v-if="activeCover.raw?.dir"
                        type="button"
                        class="hud-action hud-action--ghost"
                        v-tip="{ text: '在文件列表中定位' }"
                        @click="handleNavigateDir"
                    >
                        <n-icon :component="FolderOpenOutline" :size="14" />
                        定位目录
                    </button>
                </div>
            </div>
        </Transition>
    </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, onActivated, onDeactivated, watch } from 'vue';
import { NIcon } from 'naive-ui';
import { PlayOutline, FolderOpenOutline } from '@vicons/ionicons5';
import { createAlbumCoverTunnel } from './engine';
import { dedupeCovers } from './types';
import type { TunnelCover, TunnelController } from './types';
import { formatBytes } from '@/utils';
import { playSfx } from '@/utils/sfx';

const props = withDefaults(
    defineProps<{
        items: TunnelCover[];
        showBack?: boolean;
        disks?: Array<{ serial: string; name: string }>;
        selectedSerial?: string;
    }>(),
    {
        showBack: true,
        disks: () => [],
        selectedSerial: '',
    },
);

const emit = defineEmits<{
    (e: 'select', item: TunnelCover): void;
    (e: 'navigate-dir', item: TunnelCover): void;
    (e: 'change-serial', serial: string): void;
    (e: 'back'): void;
}>();

const containerRef = ref<HTMLDivElement | null>(null);
const stageRef = ref<HTMLDivElement | null>(null);
let controller: TunnelController | null = null;

const activeCover = ref<TunnelCover | null>(null);
const hoveredCover = ref<TunnelCover | null>(null);
const fps = ref(60);
const isPaused = ref(false);
const isFullscreen = ref(false);
const showHint = ref(true);

const isHudActive = ref(false);
let hudTimer: ReturnType<typeof setTimeout> | null = null;
let isHoveringCard = false;

const isCursorHidden = ref(false);
let cursorTimer: ReturnType<typeof setTimeout> | null = null;

function resetCursorTimer() {
    isCursorHidden.value = false;
    if (cursorTimer) {
        clearTimeout(cursorTimer);
        cursorTimer = null;
    }
    cursorTimer = setTimeout(() => {
        isCursorHidden.value = true;
    }, 3000);
}

function pingHudActivity() {
    isHudActive.value = true;
    if (hudTimer) {
        clearTimeout(hudTimer);
        hudTimer = null;
    }
    if (!isHoveringCard) {
        hudTimer = setTimeout(() => {
            isHudActive.value = false;
        }, 2800);
    }
}

function onCanvasActivity(e: MouseEvent | WheelEvent) {
    if (!containerRef.value) return;
    const rect = containerRef.value.getBoundingClientRect();
    // 严格限制：只有鼠标指针确实在画布的可视矩形区域内部移动才算活动
    if (
        e.clientX < rect.left ||
        e.clientX > rect.right ||
        e.clientY < rect.top ||
        e.clientY > rect.bottom
    ) {
        return;
    }
    pingHudActivity();
    resetCursorTimer();
}

function onContainerMouseLeave() {
    isCursorHidden.value = false;
    if (cursorTimer) {
        clearTimeout(cursorTimer);
        cursorTimer = null;
    }
    if (!isHoveringCard) {
        if (hudTimer) {
            clearTimeout(hudTimer);
            hudTimer = null;
        }
        isHudActive.value = false;
    }
}

function onWindowBlur() {
    isHoveringCard = false;
    isCursorHidden.value = false;
    if (cursorTimer) {
        clearTimeout(cursorTimer);
        cursorTimer = null;
    }
    if (hudTimer) {
        clearTimeout(hudTimer);
        hudTimer = null;
    }
    isHudActive.value = false;
}

function onCardMouseEnter() {
    isHoveringCard = true;
    isHudActive.value = true;
    if (hudTimer) {
        clearTimeout(hudTimer);
        hudTimer = null;
    }
}

function onCardMouseLeave() {
    isHoveringCard = false;
    pingHudActivity();
}

function formatSize(bytes?: number) {
    return formatBytes(bytes);
}

function togglePause() {
    if (controller) {
        isPaused.value = controller.togglePause();
    }
}

function toggleFullscreen() {
    if (!containerRef.value) return;
    if (!document.fullscreenElement) {
        containerRef.value.requestFullscreen().then(() => {
            isFullscreen.value = true;
        }).catch(() => {});
    } else {
        document.exitFullscreen().then(() => {
            isFullscreen.value = false;
        }).catch(() => {});
    }
}

function handleSelect() {
    if (activeCover.value) {
        emit('select', activeCover.value);
    }
}

function handleNavigateDir() {
    if (activeCover.value) {
        emit('navigate-dir', activeCover.value);
    }
}

onActivated(() => {
    controller?.setActive(true);
});

onDeactivated(() => {
    controller?.setActive(false);
});

onMounted(() => {
    if (!stageRef.value) return;

    window.addEventListener('blur', onWindowBlur);

    controller = createAlbumCoverTunnel(stageRef.value, {
        autoTravel: true,
        onSelect: (item) => {
            activeCover.value = item;
            // 静默更新焦点封面数据，不在每次自动穿梭时误唤醒底栏
        },
        onHover: (item) => {
            if (item && item.id !== hoveredCover.value?.id) {
                playSfx('hover');
            }
            hoveredCover.value = item;
        },
        onFps: (val) => {
            fps.value = val;
        },
    });

    if (props.items.length) {
        void controller.setCovers(dedupeCovers(props.items));
    }

    setTimeout(() => {
        showHint.value = false;
    }, 7000);
});

watch(
    () => props.items,
    (next) => {
        if (controller) {
            void controller.setCovers(dedupeCovers(next));
        }
    },
    { deep: false },
);

onBeforeUnmount(() => {
    window.removeEventListener('blur', onWindowBlur);
    if (hudTimer) {
        clearTimeout(hudTimer);
        hudTimer = null;
    }
    if (cursorTimer) {
        clearTimeout(cursorTimer);
        cursorTimer = null;
    }
    if (controller) {
        controller.destroy();
        controller = null;
    }
});
</script>

<style scoped>
/* 3D 舞台恒为暗房（`engine.ts` 写死暗色），所以 HUD 用 `--ff-tunnel-hud-*` 而不是
   `--ff-media-bar-*`：深色 = 原黑磨砂（别名）；浅色 = 同构造反向配方（亮瓷白磨砂 +
   深墨字 + 白棱 + 深发丝 + 更深落影），两套都是同一块玻璃的明暗两面。
   圆角与控件高度跟全站一致（8px / 28px），不再有 999px 胶囊与紫色辉光。 */
.tunnel-container {
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
    background: var(--ff-canvas);
    user-select: none;
    font-family: var(--ff-font, system-ui, sans-serif);
}

.tunnel-container.hide-cursor,
.tunnel-container.hide-cursor * {
    cursor: none !important;
}

.tunnel-stage {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
}

/* HUD 的**基础容器件**：材质 + 圆角 + 边框槽只有这一份来源，六个面共用。
   判据：它们全浮在同一张 3D 画布上、彼此相邻可见，任何一项分成两档都会读成两套东西。
   圆角取控件档 8px（不是卡片档 10px）—— 与压在同一画面里的 28px 按钮同角。
   ⚠️ 边框是**透明槽位**，视觉上的发丝边来自 shadow 的 inset 那一层：
      不写这条，状态切换时改 border-color 会让尺寸跳 2px（见 `.hud-btn.is-active`）。 */
.hud-badge,
.hud-btn,
.hud-select-wrap,
.hud-fps,
.hud-hint,
.hud-bottom-card {
    background: var(--ff-tunnel-hud-bg);
    backdrop-filter: var(--ff-tunnel-hud-backdrop);
    box-shadow: var(--ff-tunnel-hud-shadow);
    color: var(--ff-text-1);
    border: 1px solid transparent;
    border-radius: var(--ff-r-ctl);
    box-sizing: border-box;
}

/* 顶部 HUD */
.hud-top {
    position: absolute;
    top: 16px;
    left: 20px;
    right: 20px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    pointer-events: none;
    z-index: 10;
}

.hud-left,
.hud-right {
    display: flex;
    align-items: center;
    gap: var(--ff-sp-2);
    pointer-events: auto;
}

.hud-badge {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: var(--ff-h-ctl);
    padding: 0 10px;
    font-size: var(--ff-fs-body);
}

/* 一点绿 = "正在漫游"，不是装饰色；去掉了原来的紫色光晕 */
.hud-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--ff-status-ok);
    animation: pulse 2.5s ease-in-out infinite;
}

@keyframes pulse {
    0%,
    100% {
        opacity: 1;
    }
    50% {
        opacity: 0.45;
    }
}

@media (prefers-reduced-motion: reduce) {
    .hud-dot {
        animation: none;
    }
}

.hud-title {
    font-weight: 500;
    letter-spacing: 0.01em;
    white-space: nowrap;
}

.hud-count {
    color: var(--ff-tunnel-hud-text-2);
    font-size: var(--ff-fs-meta);
    white-space: nowrap;
}

/* 面在外层：`select` 是替换元素，塞不进伪元素，箭头只能单独画一层（见模板） */
.hud-select-wrap {
    position: relative;
    display: inline-flex;
    align-items: center;
    height: var(--ff-h-ctl);
}

.hud-select {
    appearance: none;
    -webkit-appearance: none;
    height: 100%;
    padding: 0 26px 0 10px;
    border: 0;
    border-radius: var(--ff-r-ctl);
    background: transparent;
    color: inherit;
    font-family: inherit;
    font-size: var(--ff-fs-meta);
    outline: none;
    cursor: pointer;
}

.hud-select-arrow {
    position: absolute;
    right: 8px;
    width: 12px;
    height: 12px;
    color: var(--ff-tunnel-hud-text-2);
    pointer-events: none;
}

.hud-select option {
    background: var(--ff-panel);
    color: var(--ff-text-1);
}

.hud-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: var(--ff-h-ctl);
    padding: 0 10px;
    font-family: inherit;
    font-size: var(--ff-fs-meta);
    line-height: 1;
    cursor: pointer;
    transition:
        background-color var(--ff-dur-hover) var(--ff-ease-move),
        border-color var(--ff-dur-hover) var(--ff-ease-move);
}

.hud-btn:hover {
    background-color: var(--ff-tunnel-hud-sel);
}

/* 开着的开关 = 选中态，全站唯一的彩色只出现在这里 */
.hud-btn.is-active {
    background-color: var(--ff-highlight-weak);
    border-color: var(--ff-highlight-line);
}

.hud-icon {
    width: 16px;
    height: 16px;
}

.hud-fps {
    display: inline-flex;
    align-items: center;
    height: 20px;
    padding: 0 6px;
    /* 唯一一处圆角特例，判据是**尺寸**不是风格：20px 高的小读数块，8px 角会显得方、像按钮 */
    border-radius: var(--ff-r-pill);
    font-size: var(--ff-fs-eyebrow);
    font-variant-numeric: tabular-nums;
    color: var(--ff-tunnel-hud-text-2);
}

/* 居中指引 */
.hud-hint {
    position: absolute;
    bottom: 110px;
    left: 50%;
    transform: translateX(-50%);
    padding: 6px 12px;
    font-size: var(--ff-fs-meta);
    color: var(--ff-tunnel-hud-text-2);
    letter-spacing: 0.01em;
    pointer-events: none;
    z-index: 10;
}

/* 键位/操作名用正文色承担强调，不另上色相 */
.hint-tag {
    color: var(--ff-text-1);
    font-weight: 500;
}

/* 底部对焦卡片（鼠标活动时唤醒、静止收起） */
.hud-bottom-card {
    position: absolute;
    bottom: 16px;
    left: 50%;
    transform: translateX(-50%);
    width: min(680px, calc(100% - 32px));
    display: flex;
    align-items: center;
    gap: var(--ff-sp-3);
    padding: 10px 12px;
    z-index: 15;
}

.card-thumb-wrap {
    width: 52px;
    height: 52px;
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    border-radius: var(--ff-r-ctl);
    background-color: var(--ff-raised);
    border: 1px solid var(--ff-line);
}

.card-thumb-img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    display: block;
}

.card-thumb-fallback {
    width: 100%;
    height: 100%;
    background: var(--ff-raised-hover);
}

.card-info {
    flex: 1 1 auto;
    min-width: 0;
}

.card-title {
    font-size: var(--ff-fs-body);
    font-weight: 500;
    color: var(--ff-text-1);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    margin-bottom: 4px;
}

.card-meta {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--ff-fs-meta);
    color: var(--ff-tunnel-hud-text-2);
}

/* 压在玻璃上的小信息块 ⇒ 走 `--ff-tag-glass-*`（相对薄涂，不赌底色），
   不是面板上的 `--ff-tag-*`（绝对明度，落在半透玻璃上会读成一块污渍）。 */
.meta-chip {
    padding: 0 6px;
    border: 1px solid var(--ff-tag-glass-line);
    border-radius: var(--ff-r-pill);
    background: var(--ff-tag-glass-bg);
    color: var(--ff-text-1);
    font-size: var(--ff-fs-eyebrow);
    line-height: 16px;
    white-space: nowrap;
}

.meta-dir {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 260px;
}

.card-actions {
    display: flex;
    align-items: center;
    gap: var(--ff-sp-2);
    flex-shrink: 0;
}

/* 按钮 = 全站那一套（`Overlay/overlay.css` 的 `.ffo-btn`）：28px 高 / 8px 圆角 / 主操作反色。
   ⚠️ 不引 `n-button`：它自带一套高度/圆角/内边距，混进这排 28px 玻璃控件里会不齐。 */
.hud-action {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: var(--ff-h-ctl);
    padding: 0 12px;
    border: 1px solid transparent;
    border-radius: var(--ff-r-ctl);
    box-sizing: border-box;
    font-family: inherit;
    font-size: var(--ff-fs-body);
    line-height: 1;
    white-space: nowrap;
    cursor: pointer;
    transition:
        background-color var(--ff-dur-hover) var(--ff-ease-move),
        border-color var(--ff-dur-hover) var(--ff-ease-move);
}

.hud-action--primary {
    background: var(--ff-action);
    color: var(--ff-on-action);
}

.hud-action--primary:hover {
    background: var(--ff-action-hover);
}

.hud-action--primary:active {
    background: var(--ff-action-pressed);
}

.hud-action--ghost {
    border-color: var(--ff-line-strong);
    background: transparent;
    color: var(--ff-text-1);
}

.hud-action--ghost:hover {
    background: var(--ff-ctl-hover);
}

.hud-action:focus-visible,
.hud-btn:focus-visible,
.hud-select:focus-visible {
    outline: 2px solid var(--ff-focus-ring);
    outline-offset: 2px;
}

/* 动效：进出都走系统那两档时长与曲线，两个主题同一条 */
.fade-enter-active,
.fade-leave-active {
    transition: opacity var(--ff-dur-enter) var(--ff-ease-move);
}

.fade-enter-from,
.fade-leave-to {
    opacity: 0;
}

.slide-up-enter-active,
.slide-up-leave-active {
    transition:
        opacity var(--ff-dur-enter) var(--ff-ease-move),
        transform var(--ff-dur-enter) var(--ff-ease-enter);
}

.slide-up-enter-from,
.slide-up-leave-to {
    opacity: 0;
    transform: translate(-50%, 12px);
    pointer-events: none;
}

.tunnel-sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
    border: 0;
}
</style>
