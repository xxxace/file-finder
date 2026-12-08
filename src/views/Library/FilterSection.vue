<!--
  筛选侧栏的一个手风琴分组：折叠头（三角 + 标题 + 计数 + 右侧动作）+ 展开体。

  ⚠️ 折叠头拆成**两个并列兄弟**（`.fsec-main` 按钮 + `.fsec-action` 容器），不是一个按钮包住整行：
     `标签` / `演员` 的组头里要塞「全部 AND / 任一 OR」按钮，button 套 button 是非法 DOM，
     而且点那颗小按钮会连带把分组折叠掉（冒泡到外层）。
  ⚠️ 展开体用 `v-if` 不用 `v-show`：整条侧栏有 9 个分组、每个列表最长几百行，
     折叠的组不该留在 DOM 里；顺带让「收起再展开」自然清掉组内搜索词以外的滚动位置。
-->
<template>
    <section class="fsec" :class="{ 'is-open': open }">
        <div class="fsec-head">
            <button type="button" class="fsec-main" :aria-expanded="open" @click="open = !open">
                <n-icon class="fsec-caret" :component="ChevronForwardOutline" :size="12" />
                <span class="fsec-title">{{ title }}</span>
                <span v-if="activeCount" class="fsec-badge is-on">已选 {{ activeCount }}</span>
                <span v-else-if="count" class="fsec-badge">{{ count }}</span>
                <span v-if="note" class="fsec-note">{{ note }}</span>
            </button>
            <div v-if="$slots.action" class="fsec-action">
                <slot name="action" />
            </div>
        </div>

        <div v-if="open" class="fsec-body">
            <slot />
        </div>
    </section>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { NIcon } from 'naive-ui';
import { ChevronForwardOutline } from '@vicons/ionicons5';

const props = withDefaults(defineProps<{
    title: string;
    /** 可选：该维度的全部选项数（没选中时显示） */
    count?: number;
    /** 可选：已选中的条目数（有值就顶掉 `count`，改口径为「已选 N」） */
    activeCount?: number;
    /** 可选：折叠头右侧的轻量摘要（区间维度用它显示当前区间） */
    note?: string;
    defaultOpen?: boolean;
}>(), { defaultOpen: true });

const open = ref(props.defaultOpen);
</script>

<style scoped>
.fsec + .fsec {
    margin-top: 2px;
}

.fsec-head {
    display: flex;
    align-items: center;
    gap: 4px;
    min-height: 28px;
}

.fsec-main {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 4px;
    height: 28px;
    padding: 0 2px;
    border: 0;
    border-radius: var(--ff-r-pill);
    background: transparent;
    color: var(--ff-text-1);
    font-family: var(--ff-font);
    font-size: var(--ff-fs-meta);
    font-weight: 500;
    text-align: left;
    cursor: pointer;
}

.fsec-main:hover {
    background: var(--ff-glass-hi-bg);
}

.fsec-main:focus-visible {
    outline: 2px solid var(--ff-highlight);
    outline-offset: -2px;
}

.fsec-caret {
    flex: 0 0 auto;
    color: var(--ff-text-2);
    transition: transform var(--ff-dur-hover) var(--ff-ease-move);
}

.fsec.is-open .fsec-caret {
    transform: rotate(90deg);
}

.fsec-title {
    flex: 0 0 auto;
    white-space: nowrap;
}

.fsec-badge {
    flex: 0 0 auto;
    padding: 0 5px;
    height: 16px;
    line-height: 16px;
    border-radius: 999px;
    background: var(--ff-tag-glass-bg);
    box-shadow: inset 0 0 0 1px var(--ff-tag-glass-line);
    color: var(--ff-text-2);
    font-size: var(--ff-fs-eyebrow);
    font-weight: 400;
    font-variant-numeric: tabular-nums;
}

/* 已选数用红底白字角标：它是"当前维度的生效条件数"，在收起态也能一眼扫出 */
.fsec-badge.is-on {
    background: var(--ff-danger-badge);
    color: var(--ff-on-danger);
    font-weight: 500;
}

.fsec-note {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
    color: var(--ff-text-2);
    font-size: var(--ff-fs-eyebrow);
    font-weight: 400;
    font-variant-numeric: tabular-nums;
}

.fsec-action {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
}

.fsec-body {
    padding: 2px 0 6px;
}
</style>
