<template>
    <!-- 放大预览浮层（自绘）。
         ====================================================================
         判据（业主 2026-10-04 裁定 + 设计 §5.5）：**点击封面 = 看图**，双击/回车才是播片。
         所以这里只做"看"：纯图片条目保持干净的居中大图（左右翻页 / 滚轮缩放 / 定位回网格）；
         已入 `library.sqlite` 的作品在旁边多一栏**影片资料**（10 字段 + 演员 + 内联分配）。
         ⚠️ 不新建"影片库页" —— 资料就活在这个浮层里。
         ⚠️ teleport 到 body：浮层必须盖在左轨与顶栏之上；`<style scoped>` 对 teleport 出去的
            DOM 仍然生效（它带本组件的作用域属性），所以不用退回全局样式。 -->
    <teleport to="body">
        <transition name="wp">
            <div v-if="show" class="wp" role="dialog" aria-modal="true" @click.self="close">
                <div class="wp-stage" @click.self="onStageClick" @wheel.prevent="onWheel" @dblclick.prevent>
                    <img class="wp-img" :src="src" :alt="name" draggable="false"
                        :style="{ transform: `scale(${zoom})` }" @click.self="onStageClick" />
                </div>

                <!-- 资料栏：只有**入库作品**才出现；纯图片保持原来的清爽。
                     内容全在 `WorkMetaPanel`（详情浮层用的是同一份实现）。 -->
                <aside v-if="work" class="wp-meta" @click.stop>
                    <WorkMetaPanel :work="work" @open-actor="openActor" @refresh-work="emit('refresh-work')" />
                </aside>

                <footer class="wp-bar" @click.stop>
                    <div class="bar-info">
                        <span class="bar-name" :title="name">{{ name }}</span>
                        <span v-if="total > 1" class="bar-count">{{ index + 1 }} / {{ total }}</span>
                    </div>
                    <div class="bar-tools">
                        <button class="tool" title="定位到网格（Enter）" @click="emit('locate-grid')">定位</button>
                        <button v-if="total > 1" class="tool" title="上一条（←）" @click="emit('prev')">上一条</button>
                        <button v-if="total > 1" class="tool" title="下一条（→）" @click="emit('next')">下一条</button>
                        <span class="bar-sep"></span>
                        <button class="tool" title="缩小（↓）" @click="emit('zoom', -1)">−</button>
                        <button class="tool" title="原始尺寸" @click="emit('zoom', 0)">{{ Math.round(zoom * 100) }}%</button>
                        <button class="tool" title="放大（↑）" @click="emit('zoom', 1)">＋</button>
                        <span class="bar-sep"></span>
                        <button class="tool" title="关闭（Esc）" @click="close">关闭</button>
                    </div>
                </footer>
            </div>
        </transition>
    </teleport>
</template>

<script setup lang="ts">
/**
 * 键盘/滚轮的**唯一归属**在这里（浮层开着时别处不该抢）：
 * `Esc` 关、`←/→` 翻、`Enter` 定位、`↑/↓` 与滚轮缩放。
 * 全部在 window 的 **capture** 阶段拦掉并 `stopPropagation` —— 网格那套方向键/回车
 * 监听在 bubble 阶段，拦在这里就不会"关预览的同时把光标挪走"。
 */
import { onBeforeUnmount } from 'vue';
import type { WorkDetailRow } from '@/views/Actors/libraryApi';
import WorkMetaPanel from './WorkMetaPanel.vue';

const props = defineProps<{
    show: boolean;
    src: string;
    name: string;
    index: number;
    total: number;
    zoom: number;
    work: WorkDetailRow | null;
}>();

const emit = defineEmits<{
    close: [];
    prev: [];
    next: [];
    'locate-grid': [];
    /** -1 缩小 / 0 复位 / 1 放大 */
    zoom: [number];
    'open-actor': [string];
    'refresh-work': [];
}>();

const close = () => emit('close');

/** 点图外 = 关。⚠️ 放大过就别关了：那一刻用户是在看细节，误触代价太大 */
function onStageClick() {
    if (props.zoom > 1.02) return;
    close();
}

function onWheel(e: WheelEvent) {
    emit('zoom', e.deltaY < 0 ? 1 : -1);
}

function openActor(actorId: string) {
    // ⚠️ 先关预览再跳：不关的话键盘守卫还挂在浮层上，到了演员页按什么都没反应
    close();
    emit('open-actor', actorId);
}

/**
 * 方向键连发的节流（**只锁键盘，不锁按钮**）。
 *
 * naive 原装是 key repeat 直通（约 30Hz），而清晰大图是"停住 0.3s 才升级" ⇒ 掠过时
 * 根本不发大图请求，观感会从"前几张在等图"断层到"全命中瞬移"。锁 100ms 把断层抹平。
 * 工具条点按是人的手速，一次都不该丢 —— 所以节流留在这里（键盘侧），不进 usePreview。
 */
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
    if (!props.show) return;
    const stop = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.key === 'Escape') { stop(); close(); return; }
    if (e.key === 'Enter') { stop(); emit('locate-grid'); return; }
    if (e.key === 'ArrowLeft') { stop(); navByKey(-1); return; }
    if (e.key === 'ArrowRight') { stop(); navByKey(1); return; }
    if (e.key === 'ArrowUp') { stop(); emit('zoom', 1); return; }
    if (e.key === 'ArrowDown') { stop(); emit('zoom', -1); }
};

window.addEventListener('keydown', onKeydown, true);
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown, true));

/** 换片时把分配弹窗收掉：它属于"上一部片"，留在屏幕上会写错库 */
</script>

<style lang="less" scoped>
.wp {
    position: fixed;
    inset: 0;
    z-index: 4000;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--ff-sp-4);
    padding: var(--ff-sp-4);
    box-sizing: border-box;
    background: var(--ff-lightbox-scrim);
}

.wp-stage {
    flex: 1 1 auto;
    min-width: 0;
    height: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
}

/* `max-*` + auto 尺寸 ⇒ 盒子**精确贴合图像**：图外那圈是 .wp-stage（点它 = 关闭） */
.wp-img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
    transition: transform 160ms var(--ff-ease-move);
    user-select: none;
}

.wp-meta {
    flex: 0 0 340px;
    max-height: 100%;
    overflow-y: auto;
    box-sizing: border-box;
    padding: var(--ff-sp-4);
    border-radius: var(--ff-radius-card);
    background: var(--ff-panel);
    color: var(--ff-text-1);
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-3);
}

.wp-bar {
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

/* 开合：进场 260ms 带一点上浮，退场 140ms 只淡出（退出永远比进入短，且不再变形） */
.wp-enter-active { transition: opacity 260ms var(--ff-ease-enter); }
.wp-leave-active { transition: opacity 140ms ease-out; }
.wp-enter-from, .wp-leave-to { opacity: 0; }

</style>
