<template>
    <!-- 可交互的补头像任务抽屉：进度统计 + 明细（带筛选）+ 暂停/继续/终止 + 失败重试 -->
    <n-drawer :show="show" :width="480" placement="right" @update:show="(v) => emit('update:show', v)">
        <n-drawer-content closable title="补齐头像任务">
            <div v-if="!job" class="panel-empty">暂无正在运行的补头像任务</div>

            <div v-else class="panel-body">
                <div class="summary-card">
                    <div class="summary-top">
                        <span class="status-text">{{ statusLabel }}</span>
                        <span class="count-text">{{ job.progress.processed }} / {{ job.progress.total }}</span>
                    </div>
                    <div class="bar-track">
                        <div class="bar-fill" :style="{ transform: `scaleX(${Math.max(0, Math.min(100, percent)) / 100})` }" />
                    </div>
                    <div class="stats-row">
                        <span>命中 <b>{{ job.progress.hits }}</b></span>
                        <span>未命中 <b>{{ job.progress.misses ?? 0 }}</b></span>
                        <span v-if="job.progress.blocked">被拦截 <b>{{ job.progress.blocked }}</b></span>
                    </div>
                    <div v-if="job.progress.current" class="current-line">
                        正在处理：{{ job.progress.current }}
                    </div>

                    <div v-if="isActive" class="ctrl-acts">
                        <button v-if="job.status === 'running'" type="button" class="ffw-btn"
                            @click="emit('control', 'pause')">暂停</button>
                        <button v-else type="button" class="ffw-btn"
                            @click="emit('control', 'resume')">继续</button>
                        <button type="button" class="ffw-btn ffw-btn--danger"
                            @click="emit('control', 'cancel')">终止</button>
                    </div>
                </div>

                <!-- 明细与筛选复用补资料那份 TaskPanel：同一套列表、同一套筛选、同一套折叠 -->
                <TaskPanel
                    :rows="job.rows"
                    :empty-text="isActive ? '正在找第一个演员…' : '这一批没有产生结果'"
                >
                    <template #row="{ row, kind }">
                        <div class="at-row">
                            <!-- 点名字进主页：手动给图 / 看资料都在那边，抽屉不塞弹窗 -->
                            <div class="at-row__main" role="button" tabindex="0"
                                :title="`${row.name || row.actorId} · 打开演员主页`"
                                @click="emit('open-actor', row.actorId)"
                                @keydown.enter.prevent="emit('open-actor', row.actorId)"
                                @keydown.space.prevent="emit('open-actor', row.actorId)">
                                <div class="at-row__name">{{ row.name || row.actorId }}</div>
                                <div class="at-row__msg" :title="row.message">{{ row.message }}</div>
                            </div>
                            <span v-if="kind === 'ok'" class="at-badge is-ok">{{ row.source || '已命中' }}</span>
                            <button v-else-if="kind === 'blocked' && row.blockedUrl" type="button"
                                class="ffw-btn at-challenge" @click="openChallenge(row.blockedUrl)">
                                过验证
                            </button>
                            <span v-else class="at-badge">{{ kind === 'blocked' ? '被验证拦' : '未命中' }}</span>
                            <!-- 没成的那批都能就地标记跳过：下一轮全量补不再带上她 -->
                            <button v-if="kind !== 'ok'" type="button" class="ffw-btn at-skip"
                                v-tip="'标记抓不到：全量补不再带上她，墙上显示默认占位图'"
                                @click="emit('skip', [row.actorId])">
                                跳过
                            </button>
                        </div>
                    </template>
                </TaskPanel>

                <!-- 收尾闭环：跑完不要只剩一句"命中 x/y"，要给出下一手 -->
                <div v-if="failedIds.length && !isActive" class="panel-retry">
                    <button type="button" class="ffw-btn ffw-btn--primary" @click="emit('retry', failedIds)">
                        重试失败的 {{ failedIds.length }} 个
                    </button>
                    <button type="button" class="ffw-btn"
                        v-tip="'这批再也抓不到的，标记后全量补不再带上她们，可随时在主页恢复'"
                        @click="emit('skip', failedIds)">
                        标记 {{ failedIds.length }} 位不再补
                    </button>
                    <span class="panel-retry__hint">过完验证再点重试，会接着跑这些没拿到的</span>
                </div>
            </div>
        </n-drawer-content>
    </n-drawer>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { NDrawer, NDrawerContent } from 'naive-ui';
import useNotify from '@/hooks/useNotify';
import TaskPanel from '../FileFinder/assistant/TaskPanel.vue';
import { classifyRow } from '../FileFinder/assistant/taskModel';
import { startAvatarChallenge } from '@/api/library';
import type { AvatarFillJobSnapshot } from '@/api/library';

const props = defineProps<{
    show: boolean;
    job: AvatarFillJobSnapshot | null;
}>();

const emit = defineEmits<{
    'update:show': [boolean];
    control: ['pause' | 'resume' | 'cancel'];
    /** 只重试没拿到的那些（不是再跑一遍整批） */
    retry: [string[]];
    /** 标记「抓不到」：全量补排除 + 墙上换内置占位图 */
    skip: [string[]];
    /** 点行进这位演员的主页 */
    'open-actor': [string];
}>();

const notify = useNotify();

const isActive = computed(() => props.job?.status === 'running' || props.job?.status === 'paused');
const percent = computed(() => {
    const t = props.job?.progress.total ?? 0;
    const p = props.job?.progress.processed ?? 0;
    return t > 0 ? Math.min(100, Math.round((p / t) * 100)) : 0;
});
const statusLabel = computed(() => {
    const s = props.job?.status;
    if (s === 'running') return '正在检索头像';
    if (s === 'paused') return '已暂停';
    if (s === 'done') return '已完成';
    if (s === 'cancelled') return '已终止';
    return '异常结束';
});

/** 没成的那一批（`miss` / `error` / `blocked` 都算 —— 被拦的过完验证也要重试） */
const failedIds = computed(() =>
    (props.job?.rows ?? [])
        .filter((r) => classifyRow(r) !== 'ok')
        .map((r) => r.actorId)
        .filter(Boolean));

async function openChallenge(url: string) {
    try {
        await startAvatarChallenge(url);
        notify('info', '验证', '已打开验证窗口，验完点「重试失败的 N 个」接着跑');
    } catch (e) {
        notify('error', '验证', String(e));
    }
}
</script>

<style lang="less" scoped>
.panel-empty {
    padding: var(--ff-sp-6) 0;
    text-align: center;
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.panel-body {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-3);
}

.summary-card {
    padding: var(--ff-sp-3);
    border-radius: var(--ff-radius-card);
    background: var(--ff-glass-bg);
    box-shadow: var(--ff-glass-shadow);
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-2);
}

.summary-top {
    display: flex;
    justify-content: space-between;
    font-size: var(--ff-fs-body);
    font-weight: 500;
    color: var(--ff-text-1);
}

.count-text {
    font-variant-numeric: tabular-nums;
    color: var(--ff-text-2);
}

.bar-track {
    height: 6px;
    border-radius: 999px;
    background: var(--ff-field);
    overflow: hidden;
}

.bar-fill {
    width: 100%;
    height: 100%;
    border-radius: 999px;
    background: var(--ff-highlight);
    transform-origin: left center;
    transition: transform var(--ff-dur-move) linear;
}

.stats-row {
    display: flex;
    gap: var(--ff-sp-3);
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);

    b { color: var(--ff-text-1); font-weight: 600; font-variant-numeric: tabular-nums; }
}

.current-line {
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.ctrl-acts {
    display: flex;
    gap: var(--ff-sp-2);
    margin-top: 2px;
}

.at-row {
    display: flex;
    align-items: center;
    gap: var(--ff-sp-2);
    width: 100%;
    min-width: 0;
}

.at-row__main {
    flex: 1 1 auto;
    min-width: 0;
    cursor: pointer;
}

.at-row__main:hover .at-row__name {
    color: var(--ff-highlight);
}

.at-skip {
    flex: none;
    height: 24px;
    padding: 0 9px;
}

.at-row__name {
    font-size: var(--ff-fs-body);
    font-weight: 500;
    color: var(--ff-text-1);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.at-row__msg {
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.at-badge {
    flex: none;
    height: 20px;
    padding: 0 8px;
    border-radius: 999px;
    font-size: var(--ff-fs-eyebrow);
    display: inline-flex;
    align-items: center;
    background: var(--ff-panel);
    color: var(--ff-text-2);
    box-shadow: inset 0 0 0 1px var(--ff-line);

    &.is-ok {
        background: var(--ff-highlight-weak);
        color: var(--ff-text-1);
        box-shadow: none;
    }
}

.at-challenge {
    flex: none;
    height: 24px;
    padding: 0 9px;
}

.panel-retry {
    display: flex;
    align-items: center;
    gap: var(--ff-sp-2);
    padding-top: var(--ff-sp-2);
    border-top: 1px solid var(--ff-line);
}

.panel-retry__hint {
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
}
</style>
