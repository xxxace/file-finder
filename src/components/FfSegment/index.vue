<template>
    <!-- 通用分段控件（Segmented Control）：槽凹 + 段凸 + 滑块滑动过渡。
         形态判据（2026-11-30 主人定稿，从演员墙抽离时随迁）：
         槽**压暗**（内阴影，读作"凹进去"），选中段是玻璃片（渐变+顶高光+落影，读作"凸"）。
         ⚠️ 当天走过的弯路，别绕回去：
            ① 选中段写 `--ff-panel` → 深色下比槽还暗，读作"凹进去的洞"；
            ② 给悬停加底色 → 离选中段只差几级，一指就像选中（悬停只提字色）；
            ③ 换成下划线 tab → 越权改形态，被打回。
         滑块 = 绝对定位层，`translateX(index · 100%)`——百分比基于滑块自身宽度，
         而滑块宽 = (100% − 2·槽内边距) / 段数 ⇒ 任意段数、徽标数字变化都不破位。 -->
    <div class="ff-seg" role="group">
        <span class="ff-seg-thumb" :style="{
            width: `calc((100% - 4px) / ${options.length})`,
            transform: `translateX(${activeIndex * 100}%)`,
        }" aria-hidden="true" />
        <button v-for="o in options" :key="o.value" type="button" class="ff-seg-item"
            :class="{ active: o.value === modelValue }" :aria-pressed="o.value === modelValue"
            @click="emit('update:modelValue', o.value)">
            <n-icon v-if="o.icon" :component="o.icon" :size="13" :color="o.iconColor" class="ff-seg-ico" />
            <span class="ff-seg-label">{{ o.label }}</span>
            <b v-if="o.badge !== undefined" class="ff-seg-badge" :class="{ 'is-zero': o.badge === 0 || o.badge === '0' }">{{ o.badge }}</b>
            <span v-else-if="o.dot && o.value !== modelValue" class="ff-seg-dot" :class="`is-${o.dot}`" aria-hidden="true" />
        </button>
    </div>
</template>

<script setup lang="ts">
import { computed, type Component } from 'vue';
import { NIcon } from 'naive-ui';

export interface FfSegmentOption {
    label: string;
    value: string;
    /** 可选前置图标与颜色（只传 CSS 变量如 var(--ff-gender-female)） */
    icon?: Component;
    iconColor?: string;
    /** 可选徽标数字（如「待分配 32」的 32）；非零走红底白字角标，0 走中性灰胶囊 */
    badge?: string | number;
    /** 可选克制状态圆点（仅非当前激活段渲染 5px 圆点，不破坏等宽对称） */
    dot?: 'active' | 'warn' | 'ok';
}

const props = defineProps<{ options: FfSegmentOption[]; modelValue: string }>();
const emit = defineEmits<{ 'update:modelValue': [string] }>();

const activeIndex = computed(() => {
    const i = props.options.findIndex(o => o.value === props.modelValue);
    return i === -1 ? 0 : i;
});
</script>

<style lang="less" scoped>
.ff-seg {
    position: relative;
    /* ⚠️ 必须 grid 不能 flex：`flex: 1 1 0` 在内容自适应宽度的容器里会把轨道
       内宽算塌（flex-basis 0 破坏 intrinsic sizing ⇒「全部演员」截成「全...」）；
       grid 的 1fr 列在自适应宽度下 = 最宽段的 max-content，天然等宽，
       且与滑块 `(100% - 6px) / N` 逐像素一致（2026-12-01 真机截断教训）。 */
    display: grid;
    grid-auto-flow: column;
    grid-auto-columns: 1fr;
    padding: 2px;
    border-radius: var(--ff-r-ctl);
    background: var(--ff-seg-track-bg);
    box-shadow: var(--ff-seg-track-inset);
}

/* 滑块：等宽 = 内容区 / 段数；只动 transform（合成层，不吃布局）。
   宽度用内联 style 算（不走 v-bind CSS）：段数是运行时值，内联最直白。 */
.ff-seg-thumb {
    position: absolute;
    top: 2px;
    bottom: 2px;
    left: 2px;
    border-radius: var(--ff-r-pill);
    background: var(--ff-seg-thumb-bg);
    box-shadow: var(--ff-seg-thumb-shadow);
    transition: transform var(--ff-dur-slide) var(--ff-ease-move);
}

.ff-seg-item {
    position: relative;
    z-index: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 24px;
    padding: 0 10px;
    min-width: 0;
    border: 0;
    background: transparent;
    color: var(--ff-text-2);
    font-size: var(--ff-fs-meta);
    cursor: pointer;
    white-space: nowrap;
    transition: color 140ms var(--ff-ease-move);

    /* 悬停只提字色：底面一给色，它就离选中段只差几级，主次立刻糊掉 */
    &:hover { color: var(--ff-text-1); }

    /* 主次全在这一组：字色提到 text-1（玻璃片由滑块画，按钮自己不带底） */
    &.active { color: var(--ff-text-1); }

    &:focus-visible {
        outline: 2px solid var(--ff-focus-ring);
        outline-offset: 2px;
    }
}

.ff-seg-badge {
    height: 16px;
    min-width: 16px;
    padding: 0 5px;
    box-sizing: border-box;
    border-radius: 999px;
    background: var(--ff-danger-badge);
    color: var(--ff-on-danger);
    font-size: var(--ff-fs-eyebrow);
    line-height: 16px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    text-align: center;

    &.is-zero {
        background: var(--ff-tag-bg);
        color: var(--ff-text-2);
    }
}

.ff-seg-ico {
    flex: none;
}

.ff-seg-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
}

.ff-seg-dot {
    position: absolute;
    top: 4px;
    right: 5px;
    width: 5px;
    height: 5px;
    border-radius: 50%;
    pointer-events: none;

    &.is-active {
        background: var(--ff-highlight);
    }

    &.is-warn {
        background: var(--ff-status-warn);
    }

    &.is-ok {
        background: var(--ff-status-ok);
    }
}

@media (prefers-reduced-motion: reduce) {
    .ff-seg-thumb {
        transition: none;
    }
}
</style>
