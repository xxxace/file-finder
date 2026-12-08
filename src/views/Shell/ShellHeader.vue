<template>
    <!-- ⚠️ **必须 v-show**：三个 `#ff-header-*` 槽是各页 `<Teleport>` 的宿主，
         用 v-if 会让宿主随顶栏一起消失 —— 沉浸式页面里的按钮就没有落点了。
         所以"没有顶栏"这件事只能靠 display:none 表达。 -->
    <header v-show="!isImmersive" class="shell-header">
        <div class="shell-nav-btns">
            <n-button size="small" :disabled="!canBack" aria-label="后退"
                v-tip="canBack ? { text: '后退', keys: 'Backspace' } : { text: '没有可后退的记录了' }" @click="onStep(-1)">
                <template #icon>
                    <n-icon class="icon-lg" :component="ArrowBackOutline" />
                </template>
            </n-button>
            <n-button size="small" :disabled="!canForward" aria-label="前进"
                v-tip="canForward ? { text: '前进', keys: 'Alt+→' } : { text: '没有可前进的记录了' }" @click="onStep(1)">
                <template #icon>
                    <n-icon class="icon-lg" :component="ArrowForwardOutline" />
                </template>
            </n-button>
            <n-button size="small" :disabled="!canRefresh" :loading="refreshing" aria-label="刷新"
                v-tip="canRefresh ? { text: '刷新', keys: 'F5' } : { text: '这一页没有可刷新的内容' }" @click="triggerRefresh()">
                <template #icon>
                    <n-icon class="icon-lg" :component="RefreshOutline" />
                </template>
            </n-button>
        </div>

        <div id="ff-header-left-slot" class="shell-left-slot" />

        <div class="shell-omnibox">
            <div id="ff-header-center-slot" class="shell-center-slot" />
            <div class="shell-default-title">
                <n-icon v-if="pageIcon" class="shell-title-icon" :size="14" :component="pageIcon" />
                <span class="shell-title-text">{{ title }}</span>
                <span v-if="subtitle" class="shell-title-sep" aria-hidden="true">›</span>
                <span v-if="subtitle" class="shell-subtitle-text">{{ subtitle }}</span>
                <div id="ff-header-omnibox-suffix-slot" class="shell-omnibox-suffix" />
            </div>
        </div>

        <div id="ff-header-actions-slot" class="shell-actions" />
    </header>

    <!-- 沉浸式页（如全屏预览）没有顶栏，但历史导航不能跟着消失：
         左上角留一颗极简胶囊，只在真的有路可走时才出现。 -->
    <div v-if="isImmersive && (canBack || canForward)" class="shell-float-nav">
        <button type="button" class="shell-float-btn" :disabled="!canBack" aria-label="后退"
            @click="onStep(-1)">
            <n-icon :size="16" :component="ArrowBackOutline" />
        </button>
        <button type="button" class="shell-float-btn" :disabled="!canForward" aria-label="前进"
            @click="onStep(1)">
            <n-icon :size="16" :component="ArrowForwardOutline" />
        </button>
    </div>
</template>

<script setup lang="ts">
/**
 * 全局三段式顶栏的外壳。
 *
 * 左：历史三连（后退 / 前进 / 刷新）+ 页面私有左侧槽；中：万能槽（页内投射内容，
 * 没投射时显示默认标题）；右：页面私有动作槽。
 *
 * 全局快捷键（`Alt+←` / `Alt+→` / `Backspace` / `F5`）统一由本壳在 `window` keyup 协调，
 * 优先询问当前激活页的 `onBackShortcut` / `onForwardShortcut` / `onRefreshShortcut`，
 * 避免与页内浮层/预览/拾取态双触发。
 */
import { computed, onBeforeUnmount, onMounted } from 'vue';
import { NButton, NIcon } from 'naive-ui';
import { ArrowBackOutline, ArrowForwardOutline, RefreshOutline } from '@vicons/ionicons5';
import { useRouter } from 'vue-router';
import { isGridKeyBlocked } from '@/utils';
import { useGlobalHistory } from './useGlobalHistory';
import { useShellHeader } from './useShellHeader';
import { RAIL_ICONS, RAIL_PATHS } from './nav';

const router = useRouter();
const { canBack, canForward, step } = useGlobalHistory();
const {
    activeRoute,
    title,
    subtitle,
    isImmersive,
    canRefresh,
    refreshing,
    triggerRefresh,
    consumeBackShortcut,
    consumeForwardShortcut,
    consumeRefreshShortcut,
} = useShellHeader();

const pageIcon = computed(() => RAIL_ICONS[activeRoute.value]);

/**
 * 后退 / 前进的唯一出口。
 *
 * 同页跳转由页面消费 `pendingRestore` 落地，**这里绝不能 push 路由** ——
 * 只有跨页传送（`crossRoute`）才需要把地址栏一起搬过去。
 */
const onStep = (delta: 1 | -1) => {
    const res = step(delta);
    if (!res?.crossRoute) return;
    const path = (RAIL_PATHS as Record<string, string>)[res.route] ?? '/';
    void router.push(path);
};

const onGlobalKeyup = (e: KeyboardEvent) => {
    if (isGridKeyBlocked(e)) return;
    if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        if (e.key === 'ArrowLeft') {
            if (consumeBackShortcut()) return;
            onStep(-1);
        } else {
            if (consumeForwardShortcut()) return;
            onStep(1);
        }
        return;
    }
    if (e.key === 'Backspace' && !e.altKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        if (consumeBackShortcut()) return;
        onStep(-1);
        return;
    }
    if (e.key === 'F5') {
        if (consumeRefreshShortcut()) return;
        if (canRefresh.value) {
            e.preventDefault();
            triggerRefresh();
        }
    }
};

onMounted(() => {
    window.addEventListener('keyup', onGlobalKeyup);
});

onBeforeUnmount(() => {
    window.removeEventListener('keyup', onGlobalKeyup);
});
</script>

<style scoped lang="less">
.shell-header {
    flex: 0 0 auto;
    display: flex;
    /* 定高、不换行：换行就等于"顶栏高度成了标题长度 / 动作数量的函数" */
    flex-wrap: nowrap;
    align-items: center;
    gap: 8px;
    height: var(--ff-header-h);
    box-sizing: border-box;
    /* 与网格共用一个左边缘算式；通栏贴边、纯色、不画底线（同 `.header-bar` 裁决） */
    padding: 0 var(--ff-content-inset);
    background: var(--ff-chrome-bg);
}

/* 图标按钮压成 28×28 方格：naive `size="small"` 的内联变量是
   `--n-padding: 0 10px` + `--n-icon-margin: 6px` ⇒ 纯图标按钮实际约 44×28，不是方格。
   这些变量 naive 内联写在按钮根节点上 ⇒ 覆盖必须 `!important`。 */
.shell-header :deep(.n-button) {
    --n-text-color: var(--ff-chrome-icon) !important;
    --n-text-color-hover: var(--ff-chrome-icon) !important;
    --n-text-color-pressed: var(--ff-chrome-icon) !important;
    --n-text-color-focus: var(--ff-chrome-icon) !important;
}

.shell-header :deep(.n-button:not(:has(.n-button__content))) {
    --n-padding: 0 !important;
    --n-icon-margin: 0 !important;
    width: 28px;
    justify-content: center;
}

/* ionicons 的空心描边外轮廓只吃到 81.25%，18px 盒子下比同排实心图形显小一档 */
.shell-header :deep(.icon-lg) {
    --n-icon-size: 20px !important;
}

.shell-nav-btns {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: 4px;
}

/* 空槽必须 `display: none`：它作为 flex item 会白吃一个 `gap`，
   页面没投射内容时左区就会莫名多出 8px 空白。 */
.shell-left-slot,
.shell-actions {
    display: flex;
    align-items: center;
    gap: 4px;

    &:empty {
        display: none;
    }
}

.shell-left-slot {
    flex: 0 1 auto;
    min-width: 0;
}

.shell-actions {
    flex: 0 1 auto;
    min-width: 0;
}

.shell-omnibox {
    flex: 1 1 auto;
    min-width: 0;
    height: 100%;
    display: flex;
    align-items: center;
    gap: 8px;
}

/* 万能槽：没投射内容时不占位；一旦有内容（面包屑、搜索框…）就独占全宽，
   默认标题同时让位 —— 两者并存会变成"标题和面包屑抢同一行"。 */
.shell-center-slot {
    min-width: 0;

    &:empty {
        display: none;
    }

    &:not(:empty) {
        flex: 1 1 auto;
        min-width: 0;
        height: 100%;
        display: flex;
        align-items: center;
    }
}

.shell-center-slot:not(:empty)+.shell-default-title {
    display: none;
}

.shell-default-title {
    flex: 1 1 auto;
    min-width: 0;
    height: 30px;
    padding: 0 10px;
    box-sizing: border-box;
    border-radius: var(--ff-r-ctl);
    background: var(--ff-field);
    display: flex;
    align-items: center;
    justify-content: flex-start;
    gap: 6px;
    overflow: hidden;
}

.shell-title-icon {
    flex: 0 0 auto;
    color: var(--ff-text-2);
}

.shell-title-text {
    flex: 0 0 auto;
    font-size: var(--ff-fs-body);
    font-weight: 500;
    color: var(--ff-text-1);
    white-space: nowrap;
}

.shell-title-sep {
    flex: 0 0 auto;
    font-size: var(--ff-fs-body);
    line-height: 1;
    color: var(--ff-text-muted);
    transform: translateY(-0.5px);
    user-select: none;
}

.shell-subtitle-text {
    flex: 0 1 auto;
    min-width: 0;
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.shell-omnibox-suffix {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;

    &:empty {
        display: none;
    }
}

/* 沉浸式页的悬浮返回胶囊。
   `position: fixed` 而不是相对 `.shell-body`：沉浸式下顶栏是 display:none，
   body 的左上角 = 视口左上角，用 absolute 就会在左轨宽度上**再叠一次** rail 偏移。 */
.shell-float-nav {
    position: fixed;
    top: 12px;
    left: calc(var(--ff-rail-w) + 12px);
    /* 压住页内容（页内最高只用到 3~4），但低于看图浮层（4000）与左轨提示（20 已够不着） */
    z-index: 30;
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 3px;
    border-radius: 999px;
    background: var(--ff-tip-bg);
    backdrop-filter: var(--ff-tip-backdrop);
    color: var(--ff-tip-text);
    box-shadow: var(--ff-tip-shadow);
}

.shell-float-btn {
    width: 28px;
    height: 28px;
    display: grid;
    place-items: center;
    border: 0;
    padding: 0;
    border-radius: 999px;
    background: transparent;
    color: var(--ff-tip-text);
    cursor: pointer;
    transition: background-color var(--ff-dur-hover) ease;

    &:hover:not(:disabled) {
        background: var(--ff-ctl-hover);
    }

    &:disabled {
        opacity: 0.35;
        cursor: default;
    }

    &:focus-visible {
        outline: 2px solid var(--ff-highlight);
        outline-offset: 2px;
    }
}
</style>
