<!--
  空态卡 —— 面板 + 48px 圆底图标 + 标题 + 说明 +（可选）动作。

  2026-12-05：这段结构在 `Actors/index.vue`（两处）、`ActorProfileView.vue`（三处）、
  `Tunnel/index.vue` 各写了一遍，样式 `.empty-card/.empty-ico/.empty-title/.empty-desc`
  逐字相同 —— 只是各自带了自己那套文案与按钮。抽出来之后，改空态外观只动这一个文件。

  ⚠️ **不带宽度**：卡有多宽、摆在哪儿，由各页的类决定（`Actors/index` 是全宽居中、
  `ActorProfileView` 是跟着文字自适应、`Tunnel` 是全宽 440 上限）。组件只管"长什么样"。

  用法（图标与按钮都用插槽，因为每页的图标与动作天然不同）：
    <EmptyState title="没有匹配的演员" desc="试试换个关键词。">
      <template #icon><n-icon :component="PeopleOutline" :size="28" /></template>
      <template #actions><button class="nav-btn">返回</button></template>
    </EmptyState>
-->
<template>
    <div class="empty-card">
        <div v-if="$slots.icon" class="empty-ico">
            <slot name="icon" />
        </div>
        <div class="empty-title">{{ title }}</div>
        <div v-if="desc || $slots.desc" class="empty-desc">
            <slot name="desc">{{ desc }}</slot>
        </div>
        <div v-if="$slots.actions" class="empty-actions">
            <slot name="actions" />
        </div>
    </div>
</template>

<script setup lang="ts">
defineProps<{
    /** 一句话说清"现在没有东西" */
    title: string;
    /** 补充说明：为什么没有、怎么才会有。给插槽可带行内标签 */
    desc?: string;
}>();
</script>

<style scoped>
.empty-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--ff-sp-2);
    padding: var(--ff-sp-6);
    border-radius: var(--ff-r-card);
    box-sizing: border-box;
    background: var(--ff-panel);
    box-shadow: inset 0 0 0 1px var(--ff-card-outline);
    text-align: center;
}

.empty-ico {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 48px;
    height: 48px;
    margin-bottom: var(--ff-sp-1);
    border-radius: 50%;
    background: var(--ff-raised);
    color: var(--ff-text-2);
}

.empty-title {
    font-size: var(--ff-fs-title);
    font-weight: 500;
    color: var(--ff-text-1);
}

.empty-desc {
    font-size: var(--ff-fs-meta);
    line-height: 1.6;
    color: var(--ff-text-2);
}

.empty-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: var(--ff-sp-2);
    margin-top: var(--ff-sp-1);
}
</style>
