<template>
    <!--
      补资料明细的一行：番号 · 标题 · 原因 · 结果徽标。
      纯展示，不含任何状态——所有判据来自 `kindOf`（父组件传，口径在 taskModel）。
    -->
    <div class="mtd-row">
        <span class="mtd-row__id">{{ row.query || '—' }}</span>
        <span class="mtd-row__title" :title="row.title || ''">{{ row.title || '（没有标题）' }}</span>
        <span class="mtd-row__why" :title="row.message || ''">{{ why }}</span>
        <span class="mtd-row__badge" :class="`is-${kind}`">{{ badge }}</span>
    </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import type { GrabRowLike } from './coverModel';
import type { RowKind } from './taskModel';

const props = defineProps<{
    row: GrabRowLike;
    kind: RowKind;
}>();

/**
 * 原因文案：
 * 失败/被拦一律用**服务端原文**（`javbus: HTTP 404（无此作品）`），不在这里改写成
 * "抓取失败" —— 那句改写会把"封面不可用"和"站点没这片"抹成同一件事。
 */
const why = computed(() => {
    if (props.row.message) return props.row.message;
    if (props.kind === 'ok' && props.row.hitSite) return `命中 ${props.row.hitSite}`;
    return '';
});

const badge = computed(() => {
    if (props.kind === 'ok') return props.row.hitSite || '已入库';
    if (props.kind === 'blocked') return '被验证拦';
    return '未命中';
});
</script>

<style lang="less" scoped>
.mtd-row {
    display: flex;
    align-items: center;
    gap: var(--ff-sp-2);
    width: 100%;
    min-width: 0;
}

.mtd-row__id {
    flex: none;
    min-width: 92px;
    font-size: var(--ff-fs-meta);
    font-weight: 500;
    font-variant-numeric: tabular-nums;
}

.mtd-row__title {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.mtd-row__why {
    flex: 0 1 38%;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
}

.mtd-row__badge {
    flex: none;
    height: 20px;
    padding: 0 8px;
    border-radius: 999px;
    font-size: var(--ff-fs-eyebrow);
    display: inline-flex;
    align-items: center;

    /* 不引红绿：成功用高亮弱底，其余用中性底 + 文字区分 */
    &.is-ok {
        background: var(--ff-highlight-weak);
        color: var(--ff-text-1);
    }

    &.is-fail,
    &.is-blocked {
        background: var(--ff-panel);
        color: var(--ff-text-2);
        box-shadow: inset 0 0 0 1px var(--ff-line);
    }
}
</style>
