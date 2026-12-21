<!--
  空态 —— 两级，一个套件。

  判据（决定用哪个 variant，不是审美偏好）：
  - `card`（默认）**集合级**：整个列表/墙/池是空的 —— 用户刚进入一个还不知道能做什么的区域，
    所以值得占空间，用底板 + 图标 + 引导动作回答"去哪做什么"。
  - `inline` **原位级**：这个位置本来就没内容（空目录 / 空表 / 空夹子）—— 用户正在看内容，
    所以只给一行字，不抢戏、不加框；仅当空是搜索/筛选造成时才用 `#actions` 给下一步（如「清空搜索」）。

  统一项（改空态外观只动这一个文件）：
  - 标题 500 / `--ff-fs-title`；说明 `--ff-fs-meta`；
  - 图标 48px 圆底，图标本体 **24**（24 在 48 的圆里占 50%，28 会顶满）；
  - 动作按钮一律 `.ffo-btn`（`Overlay/overlay.css` 全局那一套）——
    ⚠️ 不许再自抄 `.empty-btn` / 用 `n-button` 出第二、第三套高度。

  ⚠️ **不带宽度**：卡有多宽、摆在哪儿，由各页的类决定（`Actors/index` 是全宽居中、
  `ActorProfileView` 是跟着文字自适应、`Tunnel` / `Lucky` 是全宽封顶）。
  凡是"封顶"的都用 `--ff-w-empty` —— 不许再写 440 / 380 这种字面量，
  同一张卡在不同的屏上宽窄不一，读起来就是两套设计。

  用法（图标与按钮都用插槽，因为每页的图标与动作天然不同）：
    <EmptyState title="没有匹配的演员" desc="试试换个关键词。">
      <template #icon><n-icon :component="PeopleOutline" :size="24" /></template>
      <template #actions><button class="ffo-btn">返回</button></template>
    </EmptyState>
    <EmptyState variant="inline" class="empty-tip" title="这个目录是空的" />
-->
<template>
    <div :class="variant === 'inline' ? 'es-inline' : 'empty-card'">
        <template v-if="variant === 'inline'">
            <slot v-if="$slots.icon" name="icon" />
            <span v-if="title || $slots.title" class="es-inline-main">
                <!-- title 走插槽是给"文案里要嵌一个控件图标"用的（"点左上角 [图标] 图标"）；
                     普通一句话直接给 prop 就行 -->
                <slot name="title">{{ title }}</slot>
            </span>
            <span v-if="desc || $slots.desc" class="es-inline-sub">
                <slot name="desc">{{ desc }}</slot>
            </span>
            <!-- 原位级默认不给动作；搜索/筛选无结果时用它补下一步（如「清空搜索」），仍复用同一套按钮 -->
            <div v-if="$slots.actions" class="empty-actions">
                <slot name="actions" />
            </div>
        </template>
        <template v-else>
            <div v-if="$slots.icon" class="empty-ico">
                <slot name="icon" />
            </div>
            <div v-if="title" class="empty-title">{{ title }}</div>
            <div v-if="desc || $slots.desc" class="empty-desc">
                <slot name="desc">{{ desc }}</slot>
            </div>
            <div v-if="$slots.actions" class="empty-actions">
                <slot name="actions" />
            </div>
        </template>
    </div>
</template>

<script setup lang="ts">
withDefaults(defineProps<{
    /** 一句话说清"现在没有东西"。`inline` 可以不给 —— 那时靠图标单独表达（空文件夹这种一眼懂的） */
    title?: string;
    /** 补充说明：为什么没有、怎么才会有。给插槽可带行内标签 */
    desc?: string;
    /** card = 集合级（带底板与图标）；inline = 原位级（一行字，或单独一个图标） */
    variant?: 'card' | 'inline';
}>(), { variant: 'card' });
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
    max-width: 100%;
    overflow-wrap: anywhere;
    font-size: var(--ff-fs-title);
    font-weight: 500;
    color: var(--ff-text-1);
}

.empty-desc {
    max-width: 100%;
    overflow-wrap: anywhere;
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

/* 原位级：字号与淡度都由组件定，页面只负责把它摆在哪、占多高。
   `--ff-text-3` 是最淡一档 —— 空态不该比内容更抢眼。 */
.es-inline {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--ff-sp-1);
    font-size: var(--ff-fs-body);
    line-height: 1.6;
    color: var(--ff-text-3);
    text-align: center;
}

/* 原位级也可以只放图标（不给 title）—— 那是"空文件夹"这类不需要一句话解释的情况。 */
.es-inline-sub {
    max-width: 100%;
    overflow-wrap: anywhere;
    font-size: var(--ff-fs-meta);
}
</style>
