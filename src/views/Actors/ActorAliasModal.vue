<template>
    <!-- 一个输入框两种结果：选中已有的人 → 合并（作品/别名/站点锚点全过去，名字成为别名）；
         输入库里没有的写法 → 只加别名。方向固定为「选中的人 → 本演员」（本演员是保留方），
         所以从哪个入口进来结果都一样。⚠️ 合并会删掉源记录，执行前必须把"谁消失"说清楚。 -->
    <n-modal :show="show" preset="card" :bordered="false" :style="{ width: `${META_MODAL_WIDTH}px` }"
        :mask-closable="false" :title="`别名 / 并入 · ${actorName}`"
        :header-style="META_MODAL_CHROME.headerStyle" :title-style="META_MODAL_CHROME.titleStyle"
        :content-style="META_MODAL_CHROME.contentStyle" @update:show="(v: boolean) => !v && close()">
        <div class="body">
            <n-input ref="inputRef" v-model:value="q" clearable :placeholder="PLACEHOLDER"
                :input-props="{
                    'aria-label': '搜索演员或输入新别名',
                    role: 'combobox',
                    'aria-controls': 'alias-actor-listbox',
                    'aria-expanded': 'true',
                    'aria-autocomplete': 'list',
                    'aria-activedescendant': selIndex >= 0 && shown[selIndex]
                        ? `alias-opt-${shown[selIndex].actorId}` : undefined,
                }"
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
            <FfSegment :options="segOptions" :model-value="filter" aria-label="按作品数筛选"
                @update:model-value="setFilter" />

            <div class="merge-dir">
                <template v-if="picked">
                    将 <b>「{{ picked.canonicalName }}」</b> 并入 <b>「{{ actorName }}」</b>（前者移除，作品与别名全部归入后者）
                </template>
                <template v-else>
                    选中列表中的演员，将其作品与别名并入 <b>「{{ actorName }}」</b>
                </template>
            </div>

            <!-- 全量列表 + 渐进渲染：只给前几条会逼人输全名，而"0 部作品"的那些恰好排在最后 -->
            <div id="alias-actor-listbox" ref="listRef" class="actor-list" role="listbox"
                :aria-label="`可并入 ${actorName} 的演员`">
                <div v-for="(r, i) in shown" :key="r.actorId" :id="`alias-opt-${r.actorId}`"
                    class="actor-row" :class="{ cur: i === selIndex }"
                    role="option" :aria-selected="i === selIndex" @click="selIndex = i">
                    <img v-if="faceOf(r)" class="actor-face" :src="faceOf(r)" alt="" loading="lazy" decoding="async" />
                    <span v-else class="actor-face face-txt">{{ r.canonicalName.slice(0, 1) }}</span>
                    <span class="actor-main">
                        <span class="actor-name">{{ r.canonicalName }}</span>
                        <span class="actor-sub">{{ r.workCount ? `${r.workCount} 部作品` : '0 部作品 · 并入后消失' }}</span>
                    </span>
                    <n-icon v-if="i === selIndex" class="tick" :component="CheckmarkOutline" :size="15" />
                </div>
                <div v-if="visible.length > limit" ref="sentinel" class="sentinel" />
                <div v-if="!visible.length && !aliasCandidate" class="actor-empty">{{ emptyText }}</div>
            </div>

            <!-- 输入的是库里没有的写法 ⇒ 这条路常驻在列表下面，不用先搜到"没结果"才知道有它 -->
            <div v-if="aliasCandidate" class="actor-row new" @click="submitAlias">
                <span class="actor-face face-txt face-new"><n-icon :component="AddOutline" :size="14" /></span>
                <span class="actor-main">
                    <span class="actor-name">添加别名「{{ aliasCandidate }}」</span>
                    <span class="actor-sub">库里没有这个写法，只加别名，不动作品</span>
                </span>
            </div>
        </div>

        <template #footer>
            <div class="actor-foot">
                <span class="actor-hint" :title="hint">{{ hint }}</span>
                <div class="actor-acts">
                    <n-button size="small" @click="close">取消</n-button>
                    <n-button size="small" type="primary" :loading="saving" :disabled="!canSubmit" @click="submit">
                        {{ picked ? '确认并入' : '添加别名' }}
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
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { NButton, NIcon, NInput, NModal, NSpin } from 'naive-ui';
import { AddOutline, CheckmarkOutline, SearchOutline } from '@vicons/ionicons5';
import useNotify from '@/hooks/useNotify';
import FfSegment, { type FfSegmentOption } from '@/components/FfSegment/index.vue';
import { actorFaceUrl } from './actorFace';
import { buildIndex, matchIndex } from './actorSearch';
import { META_MODAL_CHROME, META_MODAL_WIDTH } from './metaModal';
import {
    addActorAliasApi, fetchActors, mergeActorsApi, type ActorDetailRow, type ActorSummaryRow,
} from '@/api/library';

const props = defineProps<{ show: boolean; actorId: string; actorName: string }>();
const emit = defineEmits<{ 'update:show': [boolean]; merged: [ActorDetailRow | null] }>();

const PLACEHOLDER = '搜名字，或输入一个新写法';

const notify = useNotify();
const q = ref('');
/** 全量（已去掉自己）。搜索是本地过滤 ⇒ 这份只在打开时取一次 */
const allRows = ref<ActorSummaryRow[]>([]);
const index = computed(() => buildIndex(allRows.value));
const selIndex = ref(-1);
const loading = ref(false);
const saving = ref(false);
const inputRef = ref<InstanceType<typeof NInput> | null>(null);
const listRef = ref<HTMLElement | null>(null);

type RowFilter = 'all' | 'owned' | 'empty';
/** 默认「全部」：藏起来反而让人以为库里没有那些空记录；靠分段把"有 N 条 0 部"直接说出来 */
const filter = ref<RowFilter>('all');

/** 计数取**全量**：写「0 部 12」的徽标不该随搜索词变来变去 */
const counts = computed(() => {
    const owned = allRows.value.filter(r => r.workCount > 0).length;
    return { all: allRows.value.length, owned, empty: allRows.value.length - owned };
});
const segOptions = computed<FfSegmentOption[]>(() => [
    { label: '全部', value: 'all', badge: counts.value.all },
    { label: '有作品', value: 'owned', badge: counts.value.owned },
    { label: '0 部', value: 'empty', badge: counts.value.empty },
]);

/** 精确同名排最前，其次名字以输入开头，最后按作品数（服务端已按作品数降序） */
function rankOf(r: ActorSummaryRow, text: string): number {
    if (!text) return 0;
    const name = r.canonicalName.trim();
    if (name === text) return 0;
    return name.startsWith(text) ? 1 : 2;
}

/** 命中搜索的那份（主名 / 别名 / 拼音首字母，一条判据） */
const matched = computed(() => matchIndex(index.value, q.value));

/** 再叠「有作品 / 0 部」这一段，最后按命中质量排序 */
const visible = computed(() => {
    const text = q.value.trim();
    const bySeg = filter.value === 'owned'
        ? matched.value.filter(r => r.workCount > 0)
        : filter.value === 'empty'
            ? matched.value.filter(r => r.workCount === 0)
            : matched.value;
    if (!text) return bySeg;
    return bySeg
        .map((r, i) => ({ r, i, rank: rankOf(r, text) }))
        .sort((a, b) => a.rank - b.rank || a.i - b.i) // 稳定：同档保持服务端的作品数顺序
        .map(x => x.r);
});

const LIST_STEP = 30;
const limit = ref(LIST_STEP);
const sentinel = ref<HTMLElement | null>(null);
const shown = computed(() => visible.value.slice(0, limit.value));
watch(() => visible.value.length, () => {
    limit.value = LIST_STEP;
});
watch(selIndex, (i) => {
    if (i >= limit.value) limit.value = Math.min(visible.value.length, i + LIST_STEP);
});
let sentinelObserver: IntersectionObserver | null = null;
watch([sentinel, () => visible.value.length], ([el]) => {
    sentinelObserver?.disconnect();
    sentinelObserver = null;
    if (!el) return;
    sentinelObserver = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting) && limit.value < visible.value.length) {
            limit.value = Math.min(visible.value.length, limit.value + LIST_STEP);
        }
    }, { root: listRef.value, rootMargin: '160px' });
    sentinelObserver.observe(el);
}, { flush: 'post' });
onBeforeUnmount(() => {
    sentinelObserver?.disconnect();
    sentinelObserver = null;
});

/** 选中项可能被过滤掉了 —— 不能留一个看不见的选中态让主按钮可点 */
function setFilter(v: string) {
    filter.value = v as RowFilter;
    // 输入正好是某人的全名时，在新段里把它重新选上（否则切段要再点一次）
    const text = q.value.trim();
    selIndex.value = text ? visible.value.findIndex(r => r.canonicalName.trim() === text) : -1;
    if (listRef.value) listRef.value.scrollTop = 0;
}

const emptyText = computed(() => {
    const text = q.value.trim();
    if (text && !matched.value.length) return '没有匹配的演员';
    if (filter.value === 'empty') return text ? '「0 部」里没有匹配' : '没有 0 部作品的记录';
    if (!text) return '库里没有别的演员';
    if (filter.value === 'owned' && counts.value.empty) return '「有作品」里没有匹配 —— 切到「0 部」看看';
    return '没有匹配的演员';
});

const picked = computed<ActorSummaryRow | null>(() => visible.value[selIndex.value] ?? null);
const faceOf = (r: ActorSummaryRow) => actorFaceUrl(r);

/** 输入串本身：库里有同名的就不再给"添加"，否则等于让同一个写法挂两遍 */
const aliasCandidate = computed(() => {
    const text = q.value.trim();
    if (!text || text === props.actorName.trim()) return '';
    return allRows.value.some(r => r.canonicalName.trim() === text) ? '' : text;
});

const canSubmit = computed(() => Boolean(picked.value) || Boolean(aliasCandidate.value));
const hint = computed(() => {
    if (picked.value) return `「${picked.value.canonicalName}」→ 并入「${props.actorName}」`;
    if (aliasCandidate.value) return `仅给「${props.actorName}」加一条别名，不影响任何作品`;
    return '';
});

/** 打开弹窗强制重取（别处的合并/改名要看得见） */
let inflight: Promise<void> | null = null;

async function loadAll(): Promise<void> {
    if (inflight) return inflight;
    inflight = (async () => {
        loading.value = true;
        try {
            allRows.value = (await fetchActors()).filter(r => r.actorId !== props.actorId);
        } catch {
            allRows.value = [];
        } finally {
            loading.value = false;
            inflight = null;
        }
    })();
    return inflight;
}

/** 输入即过滤（内存里 indexOf，没有请求也就不需要防抖） */
watch(() => q.value, () => {
    if (listRef.value) listRef.value.scrollTop = 0;
    // 输入正好是某人的全名 ⇒ 直接选中她（键盘一次 Enter 就能合并）
    const text = q.value.trim();
    selIndex.value = text ? visible.value.findIndex(r => r.canonicalName.trim() === text) : -1;
});

watch(() => props.show, async (v) => {
    if (!v) return;
    q.value = '';
    selIndex.value = -1;
    void loadAll();
    await nextTick();
    // await 期间已关闭则不再抢焦点
    if (!props.show) return;
    inputRef.value?.focus();
});

/** 键盘选中的行必须滚进可视区 —— 否则选到第 20 条时列表静止不动，看不见自己选了谁 */
async function scrollToSel() {
    await nextTick();
    const box = listRef.value;
    const el = box?.querySelector<HTMLElement>('.actor-row.cur');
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
/* 行 / 脸 / 列表 / 底部：与「本片演员」弹窗同一份（改一处两个都变） */
@import './actorModal.less';

.body {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-2);
}

.merge-dir {
    padding: 6px 10px;
    border-radius: var(--ff-radius-ctl);
    background: var(--ff-raised);
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
    line-height: 1.45;

    b {
        font-weight: 500;
        color: var(--ff-text-1);
    }
}

/* 选中态（合并弹窗专属）：借 chip 的玻璃底 + 一圈内描边，卡片上再叠一层实色会显脏 */
.actor-row.cur {
    background: var(--ff-tag-glass-bg);
    box-shadow: inset 0 0 0 1px var(--ff-line);
}

/* 列表下面那条「添加别名」：与候选行同形，往下错 2px 跟列表分开 */
.actor-row.new { margin-top: 2px; }

.actor-face.face-new { box-shadow: inset 0 0 0 1px var(--ff-line); }

.tick {
    flex: none;
    color: var(--ff-text-1);
}

.sentinel {
    height: 1px;
    flex: none;
}
</style>
