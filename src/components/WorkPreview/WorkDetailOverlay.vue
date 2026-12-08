<template>
    <!-- 沉浸式作品详情浮层：封面在左（尽可能大且缩略图/高清图等比例撑满舞台、零跳变），
         详情在右（克制精简），底部还原 48px 全 icon 磨砂大胶囊工具条。 -->
    <teleport to="body">
        <transition name="wd">
        <div v-if="show" class="wd" role="dialog" aria-modal="true"
            :class="{ 'with-info': showInfo, 'is-bursting': bursting, 'is-burst-peak': (burstChain ?? 0) >= 3 }"
            @click.self="onBackdropClick" @wheel.prevent="onWheel">
            <!-- 高速氛围：置顶径向纵深穿越场，中心保持清晰可辨（见 `PreviewSpeedAura`）。
                 `!suspended`：放大浮层盖上来时本层必须停渲染，否则两份 WebGL 同时在跑。 -->
            <PreviewSpeedAura :active="show && !suspended" :chain="burstChain" :dir="burstDir"
                :seq="stepSeq" :poster-src="src" />
            <!-- 背景**只有一层遮罩**（2026-12-02 主人："氛围色去掉"）。
                 原来还有一层整窗 `blur(56px)` 的海报柔化铺底，换片时会整屏重建，
                 既是风扇的大头也是"背景闪"的来源 —— 去掉之后画面只剩封面与资料卡两个实体。 -->

            <!-- 主体：左大画幅封面 + 右侧详情栏 -->
            <div class="wd-layout" @click.self="onBackdropClick">
                <!-- 放大后可拖动看边缘（`useImagePan`，与放大大图共用一份实现）。
                     `is-sized` = 已知图片比例 ⇒ 舞台收成图片大小，卡片才贴得上来
                     （否则舞台吃掉整行，卡片被推到右边缘，中间空出一大块）。 -->
                <div ref="stageRef" class="wd-stage"
                    :class="{ 'can-pan': zoom > 1.02, 'is-panning': panning, 'is-sized': posterAr > 0 }"
                    :style="posterAr ? { aspectRatio: String(posterAr) } : undefined"
                    @click.self="onBackdropClick" @dblclick.prevent="emit('zoom', 0)"
                    @pointerdown="onPointerDown" @pointermove="onPointerMove"
                    @pointerup="onPointerUp" @pointercancel="onPointerUp">
                    <!-- 换图（缩略图→清晰版 / 翻页）不硬切：旧图留在**上面**淡出，见 `.img-swap-*` -->
                    <!-- ⚠️ 点封面**不退出**（11-30 主人："点封面渲染的区域也触发取消，不对"）。
                         但 `.wd-poster` 的盒子铺满舞台、竖图两侧黑边也在它身上 ⇒ 交给 `hitContent` 分：
                         落在画面里 = 看（不做事），落在黑边上 = 空白（退出）
                         ⚠️ `:key` 必须是 `src`（**不是**条目 key）：同一元素换 `src` 时浏览器会先清帧，
                         换的那一帧没有图可画、又没有任何旧图盖着 ⇒ 裸闪。换成"新元素入场 + 旧图
                         淡出兜底"就不会露空 —— 前提是新元素挂上时位图已解好，见 `useSharpLoader`
                         的 `decode()`。 -->
                    <transition name="img-swap">
                        <img v-if="src" :key="src" ref="imgRef" class="wd-poster" :src="src" :alt="name"
                            draggable="false"
                            :style="{ transform: `translate(${tx}px, ${ty}px) scale(${zoom})` }"
                            @load="onPosterLoad" @click="onPosterClick" />
                    </transition>
                </div>

                <!-- 资料栏：**不用 v-if、用宽度过渡**（原因见样式里那段注释）。
                     换片时它一直挂着，内容就地换；真没资料了才整条收起。
                     `@click.self`：槽的上下空白（资料卡垂直居中留出来的）也算舞台外，点了照样退出。 -->
                <div class="wd-info-slot" :class="{ on: showInfo, 'no-anim': bursting }" @click.self="onBackdropClick">
                    <aside class="wd-info-sheet" :class="{ 'is-anim': sheetAnim }"
                        :style="sheetHeight ? { height: `${sheetHeight}px` } : undefined"
                        @click.stop @wheel.stop>
                        <div ref="sheetInner" class="wd-info-inner">
                            <!-- `:key` 换片即重建 ⇒ 新内容淡入（`.wd-info-body` 的动画）。
                                 高度变化交给外层（`useSheetHeight` 量内层），两者一起看才像"换了一页" -->
                            <div :key="bodyKey" class="wd-info-body">
                                <WorkMetaPanel :work="work" :loading="loading" :active-actor-id="activeActorId"
                                    @open-actor="(id) => emit('open-actor', id)"
                                    @click-tag="(v) => emit('click-tag', v)"
                                    @click-studio="(v) => emit('click-studio', v)"
                                    @click-series="(v) => emit('click-series', v)"
                                    @click-year="(v) => emit('click-year', v)"
                                    @click-director="(v) => emit('click-director', v)"
                                    @locate-in-files="(loc) => emit('locate-in-files', loc)"
                                    @refresh-work="emit('refresh-work')"
                                    @edit-actors="emit('edit-actors')" @edit-meta="emit('edit-meta')" />
                            </div>
                        </div>
                    </aside>
                </div>
            </div>

            <!-- 底部还原版 48px 全 icon 磨砂大胶囊工具条 -->
            <PreviewCapsuleBar :name="name" :index="index" :total="total" :zoom="zoom"
                :show-info-toggle="true" :info-visible="infoVisible"
                :show-locate="showLocate" :locate-tip="locateTip"
                @close="close" @prev="emit('prev')" @next="emit('next')"
                @locate-grid="emit('locate-grid')" @zoom="(d) => emit('zoom', d)"
                @toggle-info="toggleInfo" />
        </div>
        </transition>
    </teleport>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import type { WorkDetailRow, WorkLocationRow } from '@/api/library';
import PreviewCapsuleBar from './PreviewCapsuleBar.vue';
import PreviewSpeedAura from './PreviewSpeedAura.vue';
import WorkMetaPanel from './WorkMetaPanel.vue';
import { useImagePan } from './useImagePan';
import { usePosterAspect } from './usePosterAspect';
import { useSheetHeight } from './useSheetHeight';

const props = withDefaults(defineProps<{
    show: boolean;
    suspended?: boolean;
    src: string;
    name: string;
    index: number;
    total: number;
    zoom: number;
    work: WorkDetailRow | null;
    loading: boolean;
    showLocate?: boolean;
    locateTip?: string;
    /** 正在连翻（`usePreview` 的 `bursting`）：资料栏错拍收起，停稳后带过渡弹回 */
    bursting?: boolean;
    /** 连击链长 / 方向 / 步进序号：供 `PreviewSpeedAura` 驱动（`useBurstStep` 同源） */
    burstChain?: number;
    burstDir?: -1 | 1;
    stepSeq?: number;
    /**
     * 本层之上还开着弹窗（演员编辑）⇒ 键盘**让位**。
     * ⚠️ 这一条的 `keydown` 挂在 window 的**捕获**阶段（要在 naive 之前吃掉 Esc/←/→），
     *    所以 `@keydown.stop` 那种冒泡拦截对它无效 —— 不显式暂停，弹窗里打一个字就会翻页。
     */
    keysPaused?: boolean;
    /** 当前正在查看的演员 ID（传入时禁用对应演员 chip 点击） */
    activeActorId?: string;
}>(), {
    suspended: false,
    showLocate: true,
    locateTip: '定位到网格',
    burstChain: 0,
    burstDir: 1,
    stepSeq: 0,
});

const emit = defineEmits<{
    close: [];
    prev: [repeat?: boolean];
    next: [repeat?: boolean];
    'locate-grid': [];
    zoom: [number];
    'open-actor': [string];
    'click-tag': [string];
    'click-studio': [string];
    'click-series': [string];
    'click-year': [string];
    'click-director': [string];
    'locate-in-files': [WorkLocationRow];
    'refresh-work': [];
    'edit-actors': [];
    'edit-meta': [];
}>();

const infoVisible = ref(true);
/**
 * 「这一层曾经有资料栏」的粘性标记。
 *
 * 为什么需要它：换片时父级会先把 `work` 置空再重新查（那是防"串台"的既有裁决，不动它），
 * 单看 `!!work` 就会**每翻一页都收起再展开一次**。有了这个标记，翻页期间资料栏原地挂着
 * （里面显示骨架），只有"查完了确实没资料"才真的收起。
 */
const everShown = ref(false);
watch(() => props.work, (w) => { if (w) everShown.value = true; });
watch(() => props.loading, (l) => { if (!l && !props.work) everShown.value = false; });

/**
 * 这张有没有东西可看（与用户的开关无关）。
 * 换片期间仍然算"有"（上一条有资料、新的还在查）⇒ 原地等，别收起再展开。
 */
const hasInfo = computed(() => !!props.work || (props.loading === true && everShown.value));

/**
 * 资料栏要不要占位。
 *
 * 判据只有一条：**有资料才占**。没入库就直接收起 —— 不给"暂无入库资料"那张卡
 * （2026-12-02 主人："没有资料的不需要有张卡片，用户知道的"）。
 * 于是空态分支在 `WorkMetaPanel` 里已经是死代码，一并删掉。
 *
 * ⚠️ 连翻优先于以上全部（包括用户的 `i`）：那几百毫秒里没人看资料栏，
 *    收起来只是为了少干活 —— 停稳后恢复到他本来设定（`infoVisible` 不变）。
 */
const showInfo = computed(() => !props.bursting && infoVisible.value && hasInfo.value);

// ── 资料卡：贴合内容 + 高度过渡（实现见 `useSheetHeight`） ──────────────
const { inner: sheetInner, height: sheetHeight, anim: sheetAnim } = useSheetHeight(
    // 换片先置空、渲染骨架的那几十毫秒里**冻住高度**，别让卡片"缩下去再长回来"
    () => props.loading && !props.work,
);

/** 内容版本键：换片即换 DOM ⇒ 新内容淡入；骨架与空态各算一版 */
const bodyKey = computed(() => props.work?.workKey ?? (props.loading ? '@loading' : '@empty'));

/**
 * 收起 / 展开资料栏。**没东西可看时不动**：
 * 否则在"没入库"的那张上按一下会把开关翻成关，翻到下一部有资料的片时卡就不出来了 ——
 * 而且从界面上看不出是为什么。
 */
const toggleInfo = () => {
    if (!hasInfo.value) return;
    infoVisible.value = !infoVisible.value;
};

const close = () => emit('close');

// ── 放大后拖动（含"以指针为锚"的缩放） ─────────────────────────────────
const stageRef = ref<HTMLElement | null>(null);
const imgRef = ref<HTMLImageElement | null>(null);
const { tx, ty, panning, reset: resetPan, noteWheel, hitContent, onPointerDown, onPointerMove, onPointerUp } =
    useImagePan({ zoom: () => props.zoom, stage: stageRef, img: imgRef });

/**
 * 海报宽高比 —— 让舞台**收成图片本身的大小**（实现与放大浮层共用 `usePosterAspect`）。
 *
 * 不收的话：舞台吃掉整行、图片 contain 居中、两边留黑边，卡片被推到最右，
 * 封面与资料卡之间空出几百像素 ⇒ 三者不成一组（2026-12-02 主人："三者协调性"）。
 * 收到图片大小之后，`justify-content: center` 把"封面 + 间距 + 卡片"当成一组居中。
 */
const { aspect: posterAr, onLoad: onPosterLoad } = usePosterAspect(imgRef);

/** 换图就把平移归零：上一张拖到角落，新的一张必须回中心 */
watch(() => props.src, resetPan);
/** 关闭时归零，重开是干净的中心位 */
watch(() => props.show, (v) => { if (!v) resetPan(); });

function onBackdropClick() {
    if (props.zoom > 1.02) return;
    close();
}

/** 点封面：落在画面里什么都不做（图是内容），落在 contain 的黑边上按"点空白"处理 */
function onPosterClick(e: MouseEvent) {
    if (hitContent(e.clientX, e.clientY)) return;
    onBackdropClick();
}

function onWheel(e: WheelEvent) {
    noteWheel(e);
    emit('zoom', e.deltaY < 0 ? 1 : -1);
}

const KEY_MIN_MS = 100;
let lastKeyNav = 0;
const navByKey = (delta: -1 | 1, repeat = false) => {
    const now = performance.now();
    if (now - lastKeyNav < KEY_MIN_MS) return;
    lastKeyNav = now;
    if (delta < 0) emit('prev', repeat);
    else emit('next', repeat);
};

const onKeydown = (e: KeyboardEvent) => {
    if (!props.show || props.suspended || props.keysPaused) return;
    const stop = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.key === 'Escape') { stop(); close(); return; }
    if (e.key === 'Enter') { if (props.showLocate) { stop(); emit('locate-grid'); } return; }
    if (e.key === 'ArrowLeft') { stop(); navByKey(-1, e.repeat); return; }
    if (e.key === 'ArrowRight') { stop(); navByKey(1, e.repeat); return; }
    if (e.key === 'ArrowUp') { stop(); emit('zoom', 1); return; }
    if (e.key === 'ArrowDown') { stop(); emit('zoom', -1); return; }
    if (e.key === 'i' || e.key === 'I') { stop(); toggleInfo(); }
};

window.addEventListener('keydown', onKeydown, true);
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown, true));
</script>

<style lang="less" scoped>
.wd {
    position: fixed;
    inset: 0;
    z-index: 3900;
    overflow: hidden;
    background: var(--ff-lightbox-scrim);
}

/**
 * 开合：进场 220ms 淡入、退场 140ms 只淡出（退出永远比进入短）。
 *
 * ⚠️ 两个方向都用 `<transition>` 一套机制，**不要**再给 `.wd` 挂 `animation` 做进场：
 *    两套并存时，220ms 内按 Esc 关掉，正在跑的 animation 会压住 leave 的 transition ⇒ 直接"啪"一下消失。
 * ⚠️ 退场必须是 `<transition>`（元素延后 140ms 卸载），不能靠 CSS 自己淡到 0：
 *    `v-if` 一撤元素就没了，后面的 keyframes 根本没机会播 —— 那正是"关闭是瞬时的"的成因。
 */
.wd-enter-active { transition: opacity 220ms var(--ff-ease-enter); }
.wd-leave-active { transition: opacity 140ms ease-out; }
.wd-enter-from,
.wd-leave-to { opacity: 0; }

.wd-layout {
    position: relative;
    z-index: 1;
    width: 100%;
    height: 100%;
    padding: 16px 16px 68px;
    transition: padding-bottom 260ms var(--ff-ease-enter);
    box-sizing: border-box;
    display: flex;
    align-items: stretch;
    /* 封面 + 间距 + 资料卡作为**一组**居中（封面已收成图片大小，见 `.wd-stage.is-sized`）。
       间距由资料栏槽的 padding-left 给，不在这里写 gap：槽收起时要连间距一起消失 */
    justify-content: center;
}

/* 连翻时底部操作栏先收起，释放底部 52px 给封面顺势放大 */
.wd.is-bursting .wd-layout {
    padding-bottom: 16px;
    transition: padding-bottom 200ms var(--ff-ease-enter) 40ms;
}

.wd-stage {
    position: relative;   /* 离场的那张要 absolute 叠在原位 */
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    /* 触屏上让 pointermove 归我们，否则浏览器先接管成滚动/下拉刷新 */
    touch-action: none;

    /* 放大后才可拖：光标是唯一的"这里能拖"提示 */
    &.can-pan { cursor: grab; }
    &.is-panning { cursor: grabbing; }
}

/* 缩略图与高清大图统一以舞台全尺寸 contain 铺开，0.3s 升级时比例尺寸完全一致、零跳变 */
.wd-poster {
    width: 100%;
    height: 100%;
    object-fit: contain;
    transform-origin: center center;
    transition: transform 140ms var(--ff-ease-move);
    user-select: none;
}

/* 已知图片比例后：舞台收成图片大小（`aspect-ratio` 决定宽高，见下面的收缩规则）。
   ⚠️ 不这么做的话舞台吃掉整行，图片居中留黑边，卡片被顶到最右，中间空出几百像素。 */
.wd-stage.is-sized {
    /* `flex: 0 1 auto` 而不是 `0 0 auto`：横图时高度吃满会算出超宽的宽度，
       必须允许收缩，否则「舞台 + 卡片」整组溢出、卡片被裁掉（已用 Electron 实测：
       竖图 606×816 居中，横图收到 1192 宽，两种情况卡片都紧贴 16px）。 */
    flex: 0 1 auto;
    min-width: 0;
    max-width: 100%;
    max-height: 100%;
}

/* 拖动中必须掐掉过渡：140ms 的追赶在跟手拖动里就是"拖影/发飘"。
   ⚠️ 全路径写，不用 `.is-panning &` 嵌套（Less 化后代选择器在本项目踩过静默失效） */
.wd-stage.is-panning .wd-poster {
    transition: none;
}

/**
 * 资料栏的"槽"：只做一件事 —— 把宽度从 0 过渡到 360+16。
 *
 * ⚠️ 为什么不能用 `<transition>` + `v-if`（原来就是）：
 *   ① 首次出现能淡入，但**每次翻页也重来一遍**（父级换片时先把 work 置空）；
 *   ② 收起的瞬间元素一移除，旁边的舞台立刻变宽 ⇒ 海报"啪"地跳 360px，那不是过渡。
 *   ⇒ 槽动画 `width` + `padding-left`，海报那边是连续的（`object-fit: contain` 跟着舞台缩），
 *     资料栏从右缘滑入/滑出，与原来 `translateX(16px)` 同一个方向。
 * ⚠️ 槽上**不要加 opacity 过渡**：opacity < 1 会给 `backdrop-filter` 造出新的 backdrop root，
 *   玻璃在淡入那 200ms 里会"没有东西可透"，看着像先变实心再变玻璃。
 */
.wd-info-slot {
    flex: 0 0 auto;
    display: flex;
    /* 卡片**贴着内容**、竖直居中（不要拉满：拉满会把资料少的片变成一根空玻璃柱子） */
    align-items: center;
    width: 0;
    padding-left: 0;
    overflow: hidden;
    transition:
        width 260ms var(--ff-ease-enter),
        padding-left 260ms var(--ff-ease-enter);

    &.on {
        width: 360px;
        padding-left: var(--ff-sp-4);
    }
}

/**
 * 连翻中收起：**与操作栏错拍**（栏 0ms 先缩出，卡片 70ms 后带微蓄力曲率弹性收出）。
 *
 * 槽是 flex 兄弟，宽度一变，舞台就每帧重排；海报是 `width/height: 100% + contain`
 * ⇒ 每帧改尺寸、可能每帧重新栅格化。所以这里只给 180ms（不是展开的 260ms）——
 * 连翻里这段动画的收益是"别硬切"，成本必须压在最短窗口内。
 * 弹回那边保留 260ms：那时已经停稳，一次动画换"卡片推回"的观感，值得。
 *
 * ⚠️ `no-anim` 与 `on` 在同一拍切换：收起从这一刻开始跑，弹出时的过渡也从这一刻的 0 起算。
 */
/* 连翻收起：操作栏先收（0ms），资料卡紧随其后带微蓄力曲率弹性收出（70ms） */
.wd-info-slot.no-anim {
    transition:
        width 180ms var(--ff-ease-exit) 70ms,
        padding-left 180ms var(--ff-ease-exit) 70ms;
}

.wd-info-slot.no-anim .wd-info-sheet {
    transform: translateX(40px) scale(0.92);
    opacity: 0;
    transition:
        transform 180ms var(--ff-ease-anticipate) 70ms,
        opacity 150ms var(--ff-ease-exit) 70ms;
}

.wd-info-sheet {
    flex: 0 0 auto;
    /* 贴右缘：槽变宽时露出来的是它的左侧 ⇒ 视觉上是"从右边推进来" */
    margin-left: auto;
    width: 360px;
    /* 高度由 `useSheetHeight` 量出来写进 style（贴合内容）；这里只兜上限与滚动 */
    max-height: 100%;
    overflow-y: auto;
    /* **滚动条一律不显示**，但照样能滚。
       高度是 200ms 过渡的，动画那十几帧里内容时而比框高、时而比框矮，`overflow-y: auto`
       就会一帧有、一帧无地闪 —— 而且它一出现，内容区还要窄 8px、整块文字重排。
       不是"滚动条难看"，是它每帧进出一次。`offsetHeight` 只取整数，真实内容带小数时
       差 0.4px 也会被判成溢出，所以不能指望"内容不超高"。 */
    scrollbar-width: none;
    padding: 0;
    box-sizing: border-box;
    border-radius: var(--ff-radius-card);
    background: var(--ff-tip-bg);
    backdrop-filter: var(--ff-tip-backdrop);
    box-shadow: var(--ff-tip-shadow);
    color: var(--ff-text-1);
    transform: translateX(40px) scale(0.92);
    opacity: 0;
    transition:
        transform 300ms var(--ff-ease-spring),
        opacity 200ms var(--ff-ease-enter);

    .wd-info-slot.on & {
        transform: translateX(0) scale(1);
        opacity: 1;
    }

    /* 全局 `::-webkit-scrollbar` 是 8px，这里归零（`scrollbar-width` 之外的双保险） */
    &::-webkit-scrollbar {
        width: 0;
        height: 0;
    }
}

/* 高度过渡：只在量到第一版之后才开（否则打开时会从 0 长高，和"从右边推进来"打架）。
   200ms / `--ff-ease-enter` 与槽的 260ms 同族，看起来是同一件事。 */
.wd-info-sheet.is-anim {
    transition:
        transform 300ms var(--ff-ease-spring),
        opacity 200ms var(--ff-ease-enter),
        height 200ms var(--ff-ease-enter);
}

/* 内边距放在内层：外层量的是内层的 `offsetHeight`，外层再带 padding 就要补算 */
.wd-info-inner {
    padding: var(--ff-sp-4);
}

/* 换片：新内容淡入 160ms，配合外层的高度过渡 ⇒ 看到的是"换了一页"，不是"文字闪了一下" */
.wd-info-body {
    animation: wd-body-in 160ms var(--ff-ease-enter) both;
}

@keyframes wd-body-in {
    from { opacity: 0; }
    to { opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
    .wd-info-sheet.is-anim { transition: transform 220ms var(--ff-ease-enter); }
    .wd-info-body { animation: none; }
}

/**
 * 换图交叉淡入（2026-11-30 主人："模糊转高清跨度太大" → "尽可能让人眼看得舒服"）。
 * 只让**离场**那张做动画：它 absolute 叠在新图**上面**，淡出 + **同时虚化**；进场那张不动、直接完整显示。
 *
 * 三个数各有依据：
 * - **时长 = `--ff-dur-enter`**（**不要在这里写死数字**：2026-11-30 定 300ms → 12-01 收至 30ms
 *   → 12-02 主人调到 100ms，同一天改了两次。要调就调那个 token，两层一起变）：
 *   越长"对焦"的感觉越慢、越像电影，但糊的那层停留也越久 —— 觉得"先糊后清"明显就往回调
 * - **`--ff-ease-exit`**：前 1/3 时间就消失一半，尾巴缓 —— 起步不闪、收尾不拖。
 *   （`--ff-ease-move` 是给位置迁移的，前 20ms 掉一半，用在这里会像闪一下。）
 * - **虚化到 10px**：这是最关键的一条。纯 opacity 时有几十毫秒能同时看见"清晰图的一条边 +
 *   半透明糊图的同一条边"，人眼对**同一条边出现两次**极敏感。离场层边淡边糊，它的细节先没了，
 *   看到的就是"画面在对焦"，而不是"两张图叠在一起"。
 * ⚠️ 两张都做 opacity 会叠出"发暗"的谷（两张各半透明叠在深底上）—— 那正是最丑的一帧。
 * ⚠️ 进场不闪白的前提是**新图挂上时位图已可画**：`useSharpLoader` 在置位前先 `decode()`。
 *    只等 `onload`（字节到齐）是不够的 —— 那正是"缩略图换高清闪一下"的根因。
 * GPU：离场层只在这段交叉淡入里存在，`will-change` 也只挂在这个类上，不留常驻层。
 */
.img-swap-leave-active {
    position: absolute;
    inset: 0;
    z-index: 1;
    pointer-events: none;
    will-change: opacity, filter;
    transition:
        opacity var(--ff-dur-enter) var(--ff-ease-exit),
        filter var(--ff-dur-enter) var(--ff-ease-exit);
}

.img-swap-leave-to {
    opacity: 0;
    filter: blur(10px);
}

/* 连翻期间关闭离场模糊层并缩短淡出，避免合成器每 100ms 分配离屏高斯模糊 */
/* 仅在连翻进入第三阶段（chain >= 3）时才降级掉离场模糊，兼顾前两阶段柔和过渡与极限连翻性能 */
.wd.is-burst-peak .img-swap-leave-active {
    will-change: opacity;
    transition: opacity 60ms ease-out;
}

.wd.is-burst-peak .img-swap-leave-to {
    filter: none;
}

/* 减少动效：直接切，不留任何过渡 */
@media (prefers-reduced-motion: reduce) {
    .img-swap-leave-active { transition: none; }
}

/**
 * 底部栏跟着资料卡开合平移 —— 三者共用一条中轴。
 *
 * 栏本身是"整屏居中"的（`PreviewCapsuleBar` 的 `left: 50%`），卡片一开，
 * 封面中心就左移了 (卡片宽 + 间距) / 2，栏如果不跟着移就会落在封面与卡片的缝上。
 * 位移量与槽的 260ms 同拍，看起来是"整块布局在呼吸"，不是两个东西各动各的。
 * ⚠️ 连翻时槽是 70ms 延迟 + 180ms 收起，栏必须**先**收（0ms），否则一个先一个后，露馅。
 */
.wd .ptb-bar {
    translate: 0 0;
    scale: 1;
    opacity: 1;
    transition:
        transform 260ms var(--ff-ease-enter),
        translate 300ms var(--ff-ease-spring) 95ms,
        scale 300ms var(--ff-ease-spring) 95ms,
        opacity 200ms var(--ff-ease-enter) 95ms;
}

.wd.with-info .ptb-bar {
    transform: translateX(calc(-50% - (360px + var(--ff-sp-4)) / 2));
}

/* 连翻期间操作栏先于资料卡（0ms）带微蓄力曲率向下缩出，停手后再在资料卡弹出之后（95ms）由下向上 Q 弹冒出 */
.wd.is-bursting .ptb-bar {
    translate: 0 76px;
    scale: 0.9;
    opacity: 0;
    pointer-events: none;
    transition:
        transform 180ms var(--ff-ease-exit) 70ms,
        translate 170ms var(--ff-ease-anticipate),
        scale 170ms var(--ff-ease-anticipate),
        opacity 140ms var(--ff-ease-exit);
}

@media (prefers-reduced-motion: reduce) {
    .wd .ptb-bar,
    .wd.is-bursting .ptb-bar,
    .wd-layout,
    .wd.is-bursting .wd-layout { transition: none; }
}
</style>
