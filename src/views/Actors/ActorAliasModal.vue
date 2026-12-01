<template>
    <!-- 一个输入框两种结果：选中已有的人 → 合并（作品/别名/站点锚点全过去，名字成为别名）；
         输入库里没有的写法 → 只加别名。方向固定为「选中的人 → 本演员」（本演员是保留方），
         所以从哪个入口进来结果都一样。⚠️ 合并会删掉源记录，执行前必须把"谁消失"说清楚。 -->
    <n-modal :show="show" preset="card" :bordered="false" :style="{ width: '480px' }" :mask-closable="false"
        :title="`别名 · ${actorName}`" :header-style="HEADER_STYLE" :title-style="TITLE_STYLE"
        :content-style="CONTENT_STYLE" @update:show="(v: boolean) => !v && close()">
        <div class="body">
            <n-input ref="inputRef" v-model:value="q" clearable :placeholder="PLACEHOLDER"
                @keydown.down.prevent="move(1)" @keydown.up.prevent="move(-1)" @keydown.home.prevent="jump(0)"
                @keydown.end.prevent="jump(visible.length - 1)" @keydown.page-down.prevent="jump(selIndex + 8)"
                @keydown.page-up.prevent="jump(selIndex - 8)" @keydown.enter.prevent="onEnter">
                <template #prefix>
                    <n-icon :component="SearchOutline" :size="15" />
                </template>
                <template #suffix>
                    <n-spin v-if="loading" :size="12" />
                </template>
            </n-input>

            <!-- 过滤按"有没有作品"切：0 部作品的那批多是空壳/废记录，混在真人里只会挡路 -->
            <FfSegment :options="segOptions" :model-value="filter" @update:model-value="setFilter" />

            <!-- 全量列表 + 渐进渲染：只给前几条会逼人输全名，而"0 部作品"的那些恰好排在最后 -->
            <div ref="listRef" class="list" role="listbox" :aria-label="`可并入 ${actorName} 的演员`">
                <div v-for="(r, i) in shown" :key="r.actorId" class="row" :class="{ cur: i === selIndex }"
                    role="option" :aria-selected="i === selIndex" @click="selIndex = i">
                    <img v-if="faceOf(r)" class="face" :src="faceOf(r)" alt="" loading="lazy" decoding="async" />
                    <span v-else class="face face-txt">{{ r.canonicalName.slice(0, 1) }}</span>
                    <span class="main">
                        <span class="name">{{ r.canonicalName }}</span>
                        <span class="sub">{{ r.workCount ? `${r.workCount} 部作品` : '0 部作品 · 并入后消失' }}</span>
                    </span>
                    <n-icon v-if="i === selIndex" class="tick" :component="CheckmarkOutline" :size="15" />
                </div>
                <div v-if="visible.length > limit" ref="sentinel" class="sentinel" />
                <div v-if="!visible.length && !aliasCandidate" class="empty">{{ emptyText }}</div>
            </div>

            <!-- 输入的是库里没有的写法 ⇒ 这条路常驻在列表下面，不用先搜到"没结果"才知道有它 -->
            <div v-if="aliasCandidate" class="row new" @click="submitAlias">
                <span class="face face-txt face-new"><n-icon :component="AddOutline" :size="14" /></span>
                <span class="main">
                    <span class="name">添加别名「{{ aliasCandidate }}」</span>
                    <span class="sub">库里没有这个写法，只加别名，不动作品</span>
                </span>
            </div>
        </div>

        <template #footer>
            <div class="foot">
                <span class="hint" :title="hint">{{ hint }}</span>
                <div class="acts">
                    <n-button size="small" @click="close">取消</n-button>
                    <n-button size="small" type="primary" :loading="saving" :disabled="!canSubmit" @click="submit">
                        {{ picked ? '合并' : '添加别名' }}
                    </n-button>
                </div>
            </div>
        </template>
    </n-modal>
</template>

<script setup lang="ts">
/**
 * 别名 / 合并弹窗（**唯一实现**：详情页「＋ 别名」、详情页 ⋯「别名 / 合并…」、演员墙卡片共用）。
 *
 * 一个输入框管两件事：命中库里已有的人 → 合并（`mergeActors`，作品真的搬过去）；
 * 没这个人 → 加别名（`addActorAlias`，只加写法）。写法与某人完全一致时自动选中那一行 ——
 * 同一写法不可能属于两个人（alias_norm 是主键），那时唯一合理的结果就是合并。
 */
import { computed, nextTick, ref, watch } from 'vue';
import { NButton, NIcon, NInput, NModal, NSpin } from 'naive-ui';
import { AddOutline, CheckmarkOutline, SearchOutline } from '@vicons/ionicons5';
import useNotify from '@/hooks/useNotify';
import useProgressiveList from '@/hooks/useProgressiveList';
import FfSegment, { type FfSegmentOption } from '@/components/FfSegment/index.vue';
import { actorFaceUrl } from './actorFace';
import {
    addActorAliasApi, fetchActors, mergeActorsApi, type ActorDetailRow, type ActorSummaryRow,
} from './libraryApi';

const props = defineProps<{ show: boolean; actorId: string; actorName: string }>();
const emit = defineEmits<{ 'update:show': [boolean]; merged: [ActorDetailRow | null] }>();

const PLACEHOLDER = '搜名字，或输入一个新写法';
/** 弹窗自己收窄：n-card 默认 24px 内边距 + 18px 标题，480 宽下会显得空 */
const HEADER_STYLE = { padding: '14px 16px 0' } as const;
const TITLE_STYLE = { fontSize: '14px', fontWeight: '500' } as const;
const CONTENT_STYLE = { padding: '10px 16px 14px' } as const;

const notify = useNotify();
const q = ref('');
const rows = ref<ActorSummaryRow[]>([]);
const selIndex = ref(-1);
const loading = ref(false);
const saving = ref(false);
const inputRef = ref<InstanceType<typeof NInput> | null>(null);
const listRef = ref<HTMLElement | null>(null);

type RowFilter = 'all' | 'owned' | 'empty';
/** 默认「全部」：藏起来反而让人以为库里没有那些空记录；靠分段把"有 N 条 0 部"直接说出来 */
const filter = ref<RowFilter>('all');

const counts = computed(() => {
    const owned = rows.value.filter(r => r.workCount > 0).length;
    return { all: rows.value.length, owned, empty: rows.value.length - owned };
});
const segOptions = computed<FfSegmentOption[]>(() => [
    { label: '全部', value: 'all', badge: counts.value.all },
    { label: '有作品', value: 'owned', badge: counts.value.owned },
    { label: '0 部', value: 'empty', badge: counts.value.empty },
]);
const visible = computed(() => {
    if (filter.value === 'owned') return rows.value.filter(r => r.workCount > 0);
    if (filter.value === 'empty') return rows.value.filter(r => r.workCount === 0);
    return rows.value;
});

const { limit, sentinel } = useProgressiveList(computed(() => visible.value.length), 30, '160px');
const shown = computed(() => visible.value.slice(0, limit.value));

function setFilter(v: string) {
    filter.value = v as RowFilter;
    // 选中项可能被过滤掉了 —— 不能留一个看不见的选中态让主按钮可点；
    // 但如果输入正好是某人的全名，就在新段里把它重新选上（否则切段要再点一次）
    const text = q.value.trim();
    selIndex.value = text ? visible.value.findIndex(r => r.canonicalName.trim() === text) : -1;
    if (listRef.value) listRef.value.scrollTop = 0;
}

const emptyText = computed(() => {
    const text = q.value.trim();
    if (filter.value === 'empty') return text ? '「0 部」里没有匹配' : '没有 0 部作品的记录';
    if (!text) return '库里没有别的演员';
    if (filter.value === 'owned' && counts.value.empty) return '「有作品」里没有匹配 —— 切到「0 部」看看';
    return '没有匹配的演员';
});

let searchTimer = 0;
let seq = 0; // 并发用请求序号（铁律：不用 if(loading)）

const picked = computed<ActorSummaryRow | null>(() => visible.value[selIndex.value] ?? null);
const faceOf = (r: ActorSummaryRow) => actorFaceUrl(r);

/** 输入串本身：库里有同名的就不再给"添加"，否则等于让同一个写法挂两遍 */
const aliasCandidate = computed(() => {
    const text = q.value.trim();
    if (!text || text === props.actorName.trim()) return '';
    return rows.value.some(r => r.canonicalName.trim() === text) ? '' : text;
});

const canSubmit = computed(() => Boolean(picked.value) || Boolean(aliasCandidate.value));
const hint = computed(() => {
    if (picked.value) return `「${picked.value.canonicalName}」会从墙上消失，名字与头像都留下`;
    if (aliasCandidate.value) return '只加写法，不影响任何作品';
    return '';
});

/** 精确同名排最前，其次名字以输入开头，最后按作品数（服务端已按作品数降序） */
function rankOf(r: ActorSummaryRow, text: string): number {
    if (!text) return 0;
    const name = r.canonicalName.trim();
    if (name === text) return 0;
    return name.startsWith(text) ? 1 : 2;
}

async function search(text: string) {
    const my = ++seq;
    loading.value = true;
    try {
        const list = await fetchActors(text);
        if (my !== seq) return;
        const trimmed = text.trim();
        rows.value = list
            .filter(r => r.actorId !== props.actorId)
            .map((r, i) => ({ r, i, rank: rankOf(r, trimmed) }))
            .sort((a, b) => a.rank - b.rank || a.i - b.i) // 稳定：同档保持服务端的作品数顺序
            .map(x => x.r);
        // ⚠️ 下标按 `visible` 找：selIndex 索引的是过滤后的数组，用 rows 的下标会选错行
        selIndex.value = visible.value.findIndex(r => r.canonicalName.trim() === trimmed);
    } catch {
        if (my === seq) rows.value = [];
    } finally {
        if (my === seq) loading.value = false;
    }
}

function scheduleSearch(text: string) {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => { void search(text); }, 180);
}

watch(() => q.value, (v) => { selIndex.value = -1; scheduleSearch(v); });

watch(() => props.show, async (v) => {
    if (!v) return;
    q.value = '';
    rows.value = [];
    selIndex.value = -1;
    void search('');
    await nextTick();
    inputRef.value?.focus();
});

/** 键盘选中的行必须滚进可视区 —— 否则选到第 20 条时列表静止不动，看不见自己选了谁 */
async function scrollToSel() {
    await nextTick();
    const box = listRef.value;
    const el = box?.querySelector<HTMLElement>('.row.cur');
    if (!box || !el) return;
    const top = el.offsetTop;
    const bottom = top + el.offsetHeight;
    if (top < box.scrollTop) box.scrollTop = top;
    else if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
}

watch(selIndex, () => { void scrollToSel(); });

function move(step: number) {
    if (!visible.value.length) return;
    const next = selIndex.value + step;
    selIndex.value = Math.max(-1, Math.min(visible.value.length - 1, next));
}

/** Home / End / PageUp / PageDown：几百条时一步一步挪不动 */
function jump(to: number) {
    if (!visible.value.length) return;
    selIndex.value = Math.max(0, Math.min(visible.value.length - 1, to));
}

function onEnter() {
    if (saving.value) return;
    if (!picked.value && visible.value.length) {
        selIndex.value = 0; // 没选中时先把第一条选上，再按一次才执行
        return;
    }
    void submit();
}

async function submitAlias() {
    const text = aliasCandidate.value;
    if (!text || saving.value) return;
    saving.value = true;
    try {
        await addActorAliasApi(props.actorId, text);
        notify('success', '演员', `已添加别名「${text}」`);
        emit('merged', null);
        close();
    } catch (e) {
        notify('error', '演员', String(e));
    } finally {
        saving.value = false;
    }
}

async function submit() {
    if (saving.value || !canSubmit.value) return;
    if (!picked.value) {
        await submitAlias();
        return;
    }
    saving.value = true;
    try {
        const merged = await mergeActorsApi(picked.value.actorId, props.actorId);
        notify('success', '演员', `已并入「${props.actorName}」，共 ${merged?.workCount ?? 0} 部作品；原头像可在「更换头像」里换回`);
        emit('merged', merged);
        close();
    } catch (e) {
        notify('error', '演员', String(e));
    } finally {
        saving.value = false;
    }
}

function close() {
    emit('update:show', false);
}
</script>

<style lang="less" scoped>
.body {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-2);
}

.list {
    position: relative;
    display: flex;
    flex-direction: column;
    gap: 1px;
    max-height: 300px;
    min-height: 120px;
    overflow-y: auto;
    overscroll-behavior: contain;

    /* 弹窗里的滚动条收细一档：8px 的全身滚动条在这个 300px 高的小盒子里太抢 */
    scrollbar-width: thin;

    &::-webkit-scrollbar { width: 6px; }
    &::-webkit-scrollbar-track { background: transparent; }
    &::-webkit-scrollbar-thumb {
        background: var(--ff-line);
        border-radius: 3px;

        &:hover { background: var(--ff-text-2); }
    }
}

.row {
    display: flex;
    align-items: center;
    gap: var(--ff-sp-2);
    padding: 6px 8px;
    border-radius: var(--ff-radius-ctl);
    cursor: pointer;
    flex: none;

    /* 悬停只给一圈轮廓，不给填充：填充是"已选中"的专属信号，两者混起来就分不清了 */
    &:hover { box-shadow: inset 0 0 0 1px var(--ff-line); }

    /* 选中态借 chip 的玻璃底 + 一圈内描边：卡片上再叠一层实色会显脏 */
    &.cur {
        background: var(--ff-tag-glass-bg);
        box-shadow: inset 0 0 0 1px var(--ff-line);
    }

    &.new { margin-top: 2px; }
}

.face {
    flex: none;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    object-fit: cover;
    background: var(--ff-fill);

    &.face-txt {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: var(--ff-fs-meta);
        color: var(--ff-text-2);
    }

    &.face-new { box-shadow: inset 0 0 0 1px var(--ff-line); }
}

.main {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
    line-height: 1.35;

    > span {
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
    }
}

.name {
    font-size: var(--ff-fs-body);
    color: var(--ff-text-1);
}

.sub {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.tick {
    flex: none;
    color: var(--ff-text-1);
}

.sentinel {
    height: 1px;
    flex: none;
}

.empty {
    padding: var(--ff-sp-4) 0;
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
    text-align: center;
}

.foot {
    display: flex;
    align-items: center;
    gap: var(--ff-sp-3);
}

.hint {
    flex: 1;
    min-width: 0;
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.acts {
    flex: none;
    display: flex;
    gap: var(--ff-sp-2);
}
</style>
