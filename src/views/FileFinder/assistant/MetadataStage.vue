<template>
    <!--
      补资料的三个态都在这里：挑片 → 执行 → 报告。
      进度与暂停/终止在底栏（`MetadataDock`），这个组件只负责"把当前态摊开"。
    -->
    <div class="mts">
        <!-- ── 选片 ── -->
        <template v-if="task.phase.value === 'pick'">
            <div v-if="task.interruptedJobs.value.length" class="mts-resume">
                <span class="mts-resume__text">
                    检测到上次未完成的补资料任务（已处理
                    {{ task.interruptedJobs.value[0].processed }}/{{ task.interruptedJobs.value[0].total }}）
                </span>
                <button
                    type="button"
                    class="ffw-btn ffw-btn--primary"
                    @click="task.resumeInterrupted(task.interruptedJobs.value[0].jobId)"
                >
                    断点继续
                </button>
            </div>

            <div v-if="task.scanning.value" class="ffw-empty">正在找需要补资料的作品…</div>

            <div v-else-if="!task.candidates.value.length" class="ffw-empty">
                这块范围里没有需要补的作品
                <button type="button" class="ffw-btn ffw-btn--ghost" @click="task.scan()">重新找一遍</button>
            </div>

            <template v-else>
                <div class="ffw-filter-bar">
                    <button type="button" class="ffw-check" :class="{ 'is-on': allOn }" @click="task.selectAll(!allOn)">
                        <n-icon v-if="allOn" :component="CheckmarkOutline" :size="12" />
                        <span v-else-if="task.selected.value.size" class="ffw-check__dash" />
                    </button>
                    <span class="mts-count">
                        待补 <b>{{ task.candidates.value.length }}</b> 部 · 已选
                        <b>{{ task.selected.value.size }}</b> 部
                    </span>
                    <button
                        v-if="task.engineKind.value === 'metadata-http'"
                        type="button"
                        class="ffw-filter-chip"
                        :class="{ 'is-on': task.includePartial.value }"
                        @click="toggleIncludePartial"
                    >
                        含字段不全作品
                    </button>
                </div>

                <div class="ffw-rows">
                    <div v-for="c in task.candidates.value" :key="c.query || c.name" class="ffw-task-row">
                        <MetadataPickRow
                            :target="c"
                            :checked="task.selected.value.has(c.query || c.name)"
                            @toggle="task.toggle(c.query || c.name)"
                        />
                    </div>
                </div>
            </template>
        </template>

        <!-- ── 执行 / 报告 ── -->
        <template v-else>
            <div v-if="statusNotice" class="mts-notice">{{ statusNotice }}</div>

            <TaskPanel
                :rows="rows"
                :empty-text="task.phase.value === 'run' ? '正在抓第一部…' : '这一批没有产生结果'"
                :is-busy="busyOf"
            >
                <template #row="{ row, kind }">
                    <MetadataRow :row="row" :kind="kind" />
                </template>
            </TaskPanel>

            <div v-if="task.phase.value === 'report'" class="mts-report">
                <div class="mts-report__head">{{ task.report.value.headline }}</div>
                <div v-if="note" class="mts-report__note">{{ note }}</div>
                <div class="mts-report__acts">
                    <button v-if="task.report.value.failedQueries.length" type="button"
                        class="ffw-btn ffw-btn--primary" @click="task.retryFailed()">
                        重试失败的 {{ task.report.value.failedQueries.length }} 部
                    </button>
                    <button type="button" class="ffw-btn ffw-btn--ghost" @click="task.backToPick()">
                        再补一批
                    </button>
                </div>
            </div>
        </template>

        <p v-if="task.error.value" class="mts-err">{{ task.error.value }}</p>
    </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { NIcon } from 'naive-ui';
import { CheckmarkOutline } from '@vicons/ionicons5';
import TaskPanel from './TaskPanel.vue';
import MetadataRow from './MetadataRow.vue';
import MetadataPickRow from './MetadataPickRow.vue';
import { completenessNote } from './metadataModel';
import type { useMetadataTask } from './useMetadataTask';
import type { GrabRowLike } from './coverModel';

const props = defineProps<{
    task: ReturnType<typeof useMetadataTask>;
}>();

const rows = computed(() => (props.task.job.value?.rows ?? []) as GrabRowLike[]);
const allOn = computed(() =>
    props.task.candidates.value.length > 0
    && props.task.selected.value.size === props.task.candidates.value.length);
const note = computed(() => completenessNote(props.task.report.value));
const statusNotice = computed(() => {
    const j = props.task.job.value;
    if (!j?.message) return '';
    if (j.status === 'paused' || j.status === 'error') return j.message;
    return '';
});

/**
 * "正在处理"读 `inflight`，**不用** `progress.current`：抓取是并发的，`current` 是单值，
 * 三步之内就会被下一部覆盖，界面会显示成一个乱跳的名字。
 * 暂停中一律不标 —— 那时没有任何东西在飞。
 */
function busyOf(row: GrabRowLike): boolean {
    const job = props.task.job.value;
    if (!job || job.status !== 'running') return false;
    const flying = job.inflight ?? [];
    return Boolean(row.writeRel && flying.includes(row.writeRel));
}

function toggleIncludePartial() {
    props.task.includePartial.value = !props.task.includePartial.value;
    void props.task.scan();
}
</script>

<style lang="less" scoped>
.mts {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-3);
}

.mts-count {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);

    b { color: var(--ff-text-1); font-weight: 500; }
}

/**
 * 收尾报告卡：sticky 贴在滚动区底部 ⇒ **背后永远是滚动的明细行**，
 * 毛玻璃在这里才成立（模糊一片纯色等于没模糊，见 tokens.css 的判据）。
 * `bottom` 让出底栏高度，否则会被 .ffw-dock 压住。
 */
.mts-report {
    position: sticky;
    bottom: calc(var(--ff-dock-h) + var(--ff-sp-2));
    padding: var(--ff-sp-3);
    border-radius: var(--ff-r-card);
    background: var(--ff-tooltip-bg);
    backdrop-filter: var(--ff-tooltip-backdrop);
    box-shadow: var(--ff-tooltip-shadow);
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-2);
}

.mts-report__head {
    font-size: var(--ff-fs-body);
    font-weight: 500;
}

.mts-report__note {
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
}

.mts-report__acts {
    display: flex;
    gap: var(--ff-sp-2);
}

.mts-err {
    margin: 0;
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.mts-resume {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--ff-sp-2);
    padding: var(--ff-sp-2) var(--ff-sp-3);
    border-radius: var(--ff-r-card);
    background: var(--ff-raised);
    border: 1px solid var(--ff-line);
}

.mts-resume__text {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-1);
}

.mts-notice {
    padding: var(--ff-sp-2) var(--ff-sp-3);
    border-radius: var(--ff-r-card);
    background: var(--ff-raised);
    border: 1px solid var(--ff-line);
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-1);
}
</style>
