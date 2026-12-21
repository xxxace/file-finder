<template>
    <Teleport to="body">
        <Transition name="ff-point-menu-fade">
            <div
                v-if="show"
                ref="shellRef"
                class="ff-point-menu"
                :class="`ff-point-menu--${variant}`"
                :style="{
                    left: `${pos.left}px`,
                    top: `${pos.top}px`,
                    maxWidth: `${limits.maxW}px`,
                    maxHeight: `${limits.maxH}px`,
                    zIndex,
                }"
                @contextmenu.prevent
            >
                <div
                    ref="scrollRef"
                    class="ff-point-menu__scroll"
                    :style="{ maxHeight: `${limits.innerMaxH}px` }"
                >
                    <div ref="contentRef" class="ff-point-menu__content">
                        <slot />
                    </div>
                </div>
            </div>
        </Transition>
    </Teleport>
</template>

<script setup lang="ts">
/**
 * 坐标点定位浮层壳（右键菜单 / 多文件弹层 / 二级收藏夹选单共用）。
 *
 * 为什么不用 `n-popover` 的 `:x/:y` manual 模式：
 * 1. `naive-ui` 进场动画带 `transform: scale(.85)`，首帧测量会低估高度约 15% ⇒ 边缘位置误判“下方够放”；
 * 2. `vueuc` 仅在 `bottomSpace < topSpace` 时才向上翻转，且纵轴不做贴边夹紧 ⇒ 中矮窗口仍会溢出底部；
 * 3. `vueuc` 容器是 `position: absolute` 挂在 `body` 下 ⇒ 只要底边溢出就会直接撑出全局滚动条。
 *
 * 本组件改用 `position: fixed` + 纯 `opacity` 过渡 + 确定性视口夹紧 + 极端矮屏内部滚动兜底，
 * 确保浮层物理上永远完全落在可视区内，绝不撑出页面滚动条。
 */
import { onBeforeUnmount, reactive, ref, watch } from 'vue';
import useScrollDismiss from '@/hooks/useScrollDismiss';

const props = withDefaults(defineProps<{
    show: boolean;
    x: number;
    y: number;
    /** 高于顶栏/侧栏(30)与普通筛选层(2200)，低于详情(3900)/预览(4000)/确认框(4300)/FluidTip(4500) */
    zIndex?: number;
    /** 与视口四边保留的安全间距（px） */
    gap?: number;
    /** 壳内衬档位：menu=2px（紧贴系统菜单）、list/picker=4px */
    variant?: 'menu' | 'list' | 'picker';
}>(), {
    zIndex: 2500,
    gap: 8,
    variant: 'menu',
});

const emit = defineEmits<{
    (e: 'close'): void;
}>();

const shellRef = ref<HTMLElement | null>(null);
const scrollRef = ref<HTMLElement | null>(null);
const contentRef = ref<HTMLElement | null>(null);

const pos = reactive({ left: -9999, top: -9999 });
const limits = reactive({ maxW: 9999, maxH: 9999, innerMaxH: 9999 });

const place = () => {
    if (!props.show) return;
    const shell = shellRef.value;
    const scroll = scrollRef.value;
    const content = contentRef.value;
    if (!shell || !scroll || !content) return;

    // 用 clientWidth/clientHeight 扣掉潜在滚动条占位，避免按含滚动条的 innerWidth 误算
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    const gap = props.gap;
    const maxW = Math.max(120, vw - gap * 2);
    const maxH = Math.max(80, vh - gap * 2);

    const cs = getComputedStyle(shell);
    const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    const innerMaxH = Math.max(40, maxH - padY);

    // 先写限宽与内层 maxHeight，让包装/滚动条占位先定下来再量真实宽高，
    // 且高度测的是不受 maxHeight 截断的 contentRef.offsetHeight，避免被上一轮约束锁死。
    shell.style.maxWidth = `${maxW}px`;
    shell.style.maxHeight = `${maxH}px`;
    scroll.style.maxHeight = `${innerMaxH}px`;

    const naturalW = shell.offsetWidth;
    const naturalH = content.offsetHeight + padY;
    const effectiveW = Math.min(naturalW, maxW);
    const effectiveH = Math.min(naturalH, maxH);

    // 纵向：下方够放 → 向下；否则上方够放 → 向上翻；都不够 → 贴底夹紧（effectiveH <= maxH 保证不顶出上边）
    let top: number;
    if (props.y + effectiveH <= vh - gap) {
        top = props.y;
    } else if (props.y - effectiveH >= gap) {
        top = props.y - effectiveH;
    } else {
        top = vh - effectiveH - gap;
    }
    top = Math.round(Math.min(Math.max(gap, top), vh - effectiveH - gap));

    // 横向：右方够放 → 向右；否则左方够放 → 向左翻；都不够 → 贴右夹紧
    let left: number;
    if (props.x + effectiveW <= vw - gap) {
        left = props.x;
    } else if (props.x - effectiveW >= gap) {
        left = props.x - effectiveW;
    } else {
        left = vw - effectiveW - gap;
    }
    left = Math.round(Math.min(Math.max(gap, left), vw - effectiveW - gap));

    // 同步回写 DOM style，确保打开首帧在浏览器绘制前就落在最终整数坐标，不闪跳不发虚
    shell.style.left = `${left}px`;
    shell.style.top = `${top}px`;
    pos.left = left;
    pos.top = top;
    limits.maxW = maxW;
    limits.maxH = maxH;
    limits.innerMaxH = innerMaxH;
};

watch(
    [() => props.show, () => props.x, () => props.y, () => props.gap],
    ([open]) => {
        if (open) place();
    },
    { flush: 'post' },
);

let ro: ResizeObserver | null = null;
watch(
    [() => props.show, contentRef],
    ([open, content]) => {
        ro?.disconnect();
        ro = null;
        if (!open || !content) return;
        // 只观察不受 maxHeight 限制的 contentRef，尺寸变化时自动重算（mode 切换 / 异步列表加载），绝不形成重算死循环
        ro = new ResizeObserver(() => {
            if (props.show) place();
        });
        ro.observe(content);
    },
    { flush: 'post' },
);

const onOutsidePointerDown = (e: PointerEvent) => {
    if (!props.show) return;
    const target = e.target;
    if (target instanceof Node && shellRef.value?.contains(target)) return;
    emit('close');
};

const onWindowResize = () => {
    if (props.show) place();
};

let bound = false;
const bindWindowListeners = () => {
    if (bound) return;
    bound = true;
    document.addEventListener('pointerdown', onOutsidePointerDown, true);
    window.addEventListener('resize', onWindowResize, { passive: true });
};
const unbindWindowListeners = () => {
    if (!bound) return;
    bound = false;
    document.removeEventListener('pointerdown', onOutsidePointerDown, true);
    window.removeEventListener('resize', onWindowResize);
};

watch(
    () => props.show,
    (open) => {
        if (open) bindWindowListeners();
        else unbindWindowListeners();
    },
    { immediate: true },
);

useScrollDismiss({
    isOpen: () => props.show,
    close: () => emit('close'),
    inside: '.ff-point-menu',
});

onBeforeUnmount(() => {
    ro?.disconnect();
    ro = null;
    unbindWindowListeners();
});
</script>

<style>
.ff-point-menu {
    position: fixed;
    box-sizing: border-box;
    border-radius: var(--ff-r-ctl);
    background-color: var(--ff-media-bar-bg);
    box-shadow: var(--ff-media-bar-shadow);
    backdrop-filter: var(--ff-media-bar-backdrop);
    overflow: hidden;
}

.ff-point-menu--menu {
    padding: 2px;
}

.ff-point-menu--list,
.ff-point-menu--picker {
    padding: 4px;
}

.ff-point-menu__scroll {
    overflow-y: auto;
    overflow-x: hidden;
    scrollbar-width: thin;
}

.ff-point-menu__scroll::-webkit-scrollbar {
    width: 6px;
}

.ff-point-menu__scroll::-webkit-scrollbar-track {
    background: transparent;
}

.ff-point-menu__scroll::-webkit-scrollbar-thumb {
    background: var(--ff-scroll);
    border-radius: 3px;
}

.ff-point-menu__scroll::-webkit-scrollbar-thumb:hover {
    background: var(--ff-text-2);
}

.ff-point-menu-fade-enter-active {
    transition: opacity 120ms linear;
}

.ff-point-menu-fade-leave-active {
    transition: opacity 100ms linear;
    pointer-events: none;
}

.ff-point-menu-fade-enter-from,
.ff-point-menu-fade-leave-to {
    opacity: 0;
}
</style>
