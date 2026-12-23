<template>
    <!--
      任务结果视图：筛选条 + 明细列表 + 折叠提示。
      **只管"把结果摊开"** —— 进度、暂停/终止在调用方的顶栏与底栏（那里是玻璃层），
      按钮与状态机一律由 `useAssistantJob` 提供，这里不持有任何任务状态。
    -->
    <div class="ffw-task">
        <div v-if="showFilters && rows.length" class="ffw-filter-bar">
            <button
                v-for="f in filters"
                :key="f.key"
                type="button"
                class="ffw-filter-chip"
                :class="{ 'is-on': filter === f.key }"
                :aria-pressed="filter === f.key"
                @click="filter = f.key"
            >
                {{ f.label }}
                <b v-if="f.count">{{ f.count }}</b>
            </button>
        </div>

        <div v-if="!shown.length" class="ffw-empty">{{ emptyText }}</div>

        <div v-else class="ffw-rows">
            <div
                v-for="(r, i) in shown"
                :key="i"
                class="ffw-task-row"
                :data-busy="isBusy?.(r) ? '1' : '0'"
            >
                <slot name="row" :row="r" :kind="classifyRow(r)" />
            </div>
        </div>

        <!-- 折叠不静默：告诉用户还剩多少，别让人以为只有 200 条 -->
        <div v-if="hidden > 0" class="ffw-task__more">
            还有 {{ hidden }} 行未显示（共 {{ rows.length }} 行）
        </div>
    </div>
</template>

<script setup lang="ts" generic="Row extends StatusRow">
import { computed, ref } from 'vue';
import { buildFilters, classifyRow, filterRows, MAX_ROWS } from './taskModel';
import type { StatusRow, TaskFilter } from './taskModel';
import './workspace.css';

const props = withDefaults(
    defineProps<{
        /** 逐项结果（服务端 `job.rows`，状态口径见 `taskModel.classifyRow`） */
        rows: Row[];
        /** 空列表时说什么 —— 跑着和跑完要说不同的话 */
        emptyText?: string;
        /** 这一行此刻是否在飞（读 `job.inflight`，不要用 `progress.current`） */
        isBusy?: (row: Row) => boolean;
        /** 行数少于 2 时筛选条只是噪音 */
        showFilters?: boolean;
    }>(),
    { emptyText: '还没有结果', showFilters: true },
);

const filter = ref<TaskFilter>('all');

const filters = computed(() => buildFilters(props.rows));

/** 筛选后的全量（算"还有多少行"要用它） */
const filtered = computed(() => filterRows(props.rows, filter.value));
const shown = computed(() => filtered.value.slice(0, MAX_ROWS));
const hidden = computed(() => Math.max(0, filtered.value.length - MAX_ROWS));
</script>

<style scoped>
.ffw-task__more {
    padding: var(--ff-sp-2) 0 0;
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
}
</style>
