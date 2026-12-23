<template>
    <!-- 「待分配」连续分配：左队列（可搜 / 多选 / 封面）+ 右面板（单部 / 批量双模式）。
         主次分工判据：蓝 = 勾上了（勾角标小面积）；灰玻璃 = 正在看这部（当前行）。
         全程零读盘：封面与头像都来自库缓存（cache/bin sqlite）。 -->
    <div class="mq">
        <aside class="mq-side">
            <div class="mq-side-head">
                <span class="mq-title">待分配</span>
                <span class="mq-count">剩 {{ filtered.length }} / {{ works.length }}
                    <b v-if="selected.size > 1" class="mq-selcount">· 已选 {{ selected.size }}</b>
                </span>
            </div>
            <div class="mq-search">
                <input v-model="query" type="text" class="mq-search-input" placeholder="搜番号或标题"
                    aria-label="搜索番号或标题" />
                <button v-if="filtered.length" type="button" class="mq-link"
                    @click="selected.size === filtered.length ? clearSel() : selectAll(filteredKeys)">
                    {{ selected.size === filtered.length ? '清空' : '全选' }}
                </button>
            </div>
            <div ref="listRef" class="mq-list">
                <button v-for="(w, i) in shown" :key="w.workKey" type="button" class="mq-row"
                    :class="{
                        cur: w.workKey === currentKey, sel: selected.has(w.workKey),
                        fail: failKeys.has(w.workKey), gone: doneKeys.has(w.workKey),
                    }" :aria-pressed="selected.has(w.workKey)"
                    :aria-current="w.workKey === currentKey ? 'true' : undefined"
                    @click="onRowClick(w, i, $event)">
                    <span class="mq-check" :class="{ on: selected.has(w.workKey) }">
                        <svg v-if="selected.has(w.workKey)" viewBox="0 0 12 12" class="mq-tick">
                            <path d="M2.5 6.2 5 8.7l4.5-5.4" fill="none" stroke="currentColor" stroke-width="1.8"
                                stroke-linecap="round" stroke-linejoin="round" />
                        </svg>
                    </span>
                    <span class="mq-face">
                        <img v-if="w.coverThumb && !failedCovers.has(w.coverThumb)" :src="thumbUrl(w.coverThumb)" alt="" loading="lazy"
                            @error="onCoverError(w.coverThumb)" />
                    </span>
                    <span class="mq-meta">
                        <span class="mq-code mono">{{ w.workKey }}</span>
                        <span class="mq-name" :title="w.title || w.workKey">{{ w.title || w.workKey }}</span>
                    </span>
                    <span v-if="offlineNote(w)" class="mq-off" :title="offlineNote(w)">离线</span>
                </button>
                <button v-if="filtered.length > shown.length" type="button" class="mq-more"
                    @click="renderLimit += RENDER_STEP">
                    再载 {{ Math.min(RENDER_STEP, filtered.length - shown.length) }} 部
                </button>
                <div v-if="!filtered.length" class="mq-empty">没有匹配的影片</div>
            </div>
            <div class="mq-keys">↑↓ 换部 · Enter 勾/取消 · Shift+↑↓ 扩选 · Ctrl+A 全选 · Esc 清空</div>
        </aside>

        <section class="mq-panel">
            <header class="mq-panel-head">
                <!-- 批量标题必须是**单行行内**文本：塞进单选那套 column-flex 会把
                     「已选 / 24 / 部」三个节点竖着堆三行，header 高度炸掉（2026-12-01 真机）。 -->
                <template v-if="batch">
                    <span class="mq-panel-title-row">批量分配 · 已选 <b>{{ selected.size }}</b> 部</span>
                    <button type="button" class="mq-link" @click="clearSel">清空选择</button>
                </template>
                <template v-else-if="current">
                    <span class="mq-face-lg">
                        <img v-if="current.coverThumb && !failedCovers.has(current.coverThumb)" :src="thumbUrl(current.coverThumb)" alt=""
                            @error="onCoverError(current.coverThumb)" />
                    </span>
                    <span class="mq-panel-title">
                        <span class="mq-code-row">
                            <span class="mq-code mono">{{ current.workKey }}</span>
                            <CopyButton v-if="current.workKey" class="mq-copy" :text="originalWorkCode(current.workKey, current.locations)" label="复制番号" />
                        </span>
                        <span class="mq-title-row">
                            <span class="mq-panel-sub" :title="current.title || current.workKey">
                                {{ current.title || current.workKey }}
                            </span>
                            <CopyButton v-if="current.title" class="mq-copy" :text="current.title" label="复制标题" />
                        </span>
                    </span>
                </template>
                <template v-else-if="!works.length">
                    <span class="mq-panel-title-row">没有待分配的影片</span>
                </template>
                <template v-else>
                    <span class="mq-panel-title-row">在左侧选一部影片开始 · ↑↓ 也可换部</span>
                </template>
            </header>

            <div v-if="current && !batch" class="mq-locs">
                <span v-if="current.metaSource" class="mq-src">{{ current.metaSource }}</span>
                <span v-for="loc in current.locations" :key="`${loc.serial}${loc.relPath}`" class="mq-loc"
                    :class="{ off: !loc.online }" :title="loc.path">
                    {{ loc.online ? loc.path : `#${loc.label || loc.serial}/${loc.relPath}` }}
                </span>
            </div>

            <div class="mq-actors">
                <div class="mq-lbl">演员{{ batch ? '（同一次绑定应用到全部已选）' : '' }} · 搜不到直接 Enter 新建</div>
                <n-select v-model:value="picked" size="small" multiple filterable clearable remote tag :options="options"
                    :input-props="{ 'aria-label': '选择或新建演员' }"
                    :loading="searching" placeholder="搜演员名或别名" :render-label="renderActorOption"
                    @search="search" @update:value="search('')" />
                <div v-if="lastOp" class="mq-last">
                    <span class="mq-last-text">刚绑定 {{ lastOp.label }} → {{ lastOp.workKeys.length }} 部</span>
                    <button type="button" class="mq-link" :disabled="undoing" @click="undo()">撤销</button>
                </div>
            </div>

            <!-- 已选清单放在演员框下面、吃掉剩余全部空间（主人 2026-12-01：别用 max-height 掐死） -->
            <div v-if="batch" class="mq-chips">
                <span v-for="k in shownSelectedChips" :key="k" class="mq-chip mono" :title="k">
                    <span class="mq-chip-label">{{ k }}</span>
                    <button type="button" class="mq-chip-x" title="从本次批量中移除"
                        :aria-label="`从本次批量移除 ${k}`" @click="unselect(k)">×</button>
                </span>
                <span v-if="hiddenChipCount > 0" class="mq-chip-more">另有 {{ hiddenChipCount }} 部未逐一展开</span>
            </div>

            <footer class="mq-foot">
                <span class="mq-foot-note">绑定 = 对{{ batch ? `每部（${selected.size}）` : '这一部' }}调用现有接口 · 失败的留队标红</span>
                <button type="button" class="mq-bind" :disabled="!canBind || binding" @click="bind">
                    {{ binding ? '绑定中…' : batch ? `绑定 ${selected.size} 部` : '绑定并下一部' }}
                </button>
            </footer>
        </section>
    </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue';
import { NSelect } from 'naive-ui';
import CopyButton from '@/components/CopyButton.vue';
import useNotify from '@/hooks/useNotify';
import { thumbUrl } from '@/utils/thumb';
import { originalWorkCode } from '@/utils/workCode';
import {
    assignWorkActors, unlinkWorkActorApi, type MissingActorWorkRow,
} from '@/api/library';
import { renderActorOption, useActorPicker } from './useActorPicker';
import { useAssignSelection } from './useAssignSelection';

const props = defineProps<{ works: MissingActorWorkRow[] }>();
const emit = defineEmits<{ bound: [] }>();
const notify = useNotify();

const RENDER_STEP = 300;
const MAX_CHIPS = 120;
const query = ref('');
const renderLimit = ref(RENDER_STEP);
const listRef = ref<HTMLElement | null>(null);
const failedCovers = reactive(new Set<string>());
const onCoverError = (key: string) => {
    failedCovers.add(key);
};
const failKeys = ref<ReadonlySet<string>>(new Set());
const doneKeys = ref<ReadonlySet<string>>(new Set());
const binding = ref(false);
const undoing = ref(false);
const lastOp = ref<{ workKeys: string[]; actorIds: string[]; label: string } | null>(null);

const { selected, currentKey, click, selectAll, clear, unselect, drop, move, ensureCurrent } = useAssignSelection();
const clearSel = clear;
const { picked, options, loading: searching, search, pickedIds, pickedNewNames, hasPicked, displayLabel, reset } = useActorPicker();

/** 纯内存过滤（番号/标题），搜索框不碰服务端 */
const filtered = computed(() => {
    const q = query.value.trim().toLowerCase();
    if (!q) return props.works;
    return props.works.filter(w => w.workKey.toLowerCase().includes(q) || (w.title ?? '').toLowerCase().includes(q));
});
const filteredKeys = computed(() => filtered.value.map(w => w.workKey));
const shown = computed(() => filtered.value.slice(0, renderLimit.value));
const shownSelectedChips = computed(() => Array.from(selected.value).slice(0, MAX_CHIPS));
const hiddenChipCount = computed(() => Math.max(0, selected.value.size - MAX_CHIPS));
const current = computed(() => props.works.find(w => w.workKey === currentKey.value) ?? null);
const batch = computed(() => selected.value.size > 1);
const canBind = computed(() => hasPicked.value && !!(batch.value || currentKey.value));

watch(query, () => {
    renderLimit.value = RENDER_STEP;
    if (listRef.value) listRef.value.scrollTop = 0;
});
watch(filteredKeys, keys => ensureCurrent(keys));
watch(() => props.works, () => {
    // reload 落地后清掉已消失行的 done/fail 标记
    const alive = new Set(props.works.map(w => w.workKey));
    doneKeys.value = new Set([...doneKeys.value].filter(k => alive.has(k)));
    failKeys.value = new Set([...failKeys.value].filter(k => alive.has(k)));
});

function onRowClick(w: MissingActorWorkRow, index: number, e: MouseEvent) {
    click(w.workKey, index, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey }, filteredKeys.value);
    renderLimit.value = Math.max(renderLimit.value, RENDER_STEP);
}

function offlineNote(w: MissingActorWorkRow): string {
    const off = w.locations.find(l => !l.online);
    // 提示里也别甩一串 serial：有别名用别名（锚点本体仍是 loc.path，只是显示换了脸）
    return off ? `离线盘也可绑定 · #${off.label || off.serial}/${off.relPath}` : '';
}

function advancePast(key: string) {
    const keys = filteredKeys.value;
    const alive = keys.filter(k => k !== key);
    const at = keys.indexOf(key);
    currentKey.value = alive.length ? alive[Math.min(at, alive.length - 1)] : '';
}

async function bind() {
    const keys: string[] = batch.value ? Array.from(selected.value) : (currentKey.value ? [currentKey.value] : []);
    const ids = pickedIds.value;
    const newNames = pickedNewNames.value;
    if (!keys.length || (!ids.length && !newNames.length) || binding.value) return;
    binding.value = true;
    const label = picked.value.map(displayLabel).join('、');
    const fail = new Set<string>();
    let boundIds: string[] = [];
    for (const key of keys) {
        try {
            const r = await assignWorkActors(key, ids, newNames);
            if (r.actorIds.length) boundIds = r.actorIds;
        } catch {
            fail.add(key);
        }
    }
    binding.value = false;
    const ok = keys.filter(k => !fail.has(k));
    if (ok.length) {
        doneKeys.value = new Set([...doneKeys.value, ...ok]);
        drop(ok);
        const op = boundIds.length ? { workKeys: ok, actorIds: boundIds, label } : null;
        lastOp.value = op;
        reset();
        if (!batch.value) advancePast(keys[0]);
        emit('bound');
        notify(
            fail.size ? 'info' : 'success',
            '待分配',
            fail.size
                ? `已绑定 ${ok.length} 部（${label}），${fail.size} 部失败留队`
                : `已将 ${label} 绑定到 ${ok.length} 部影片`,
            op ? { duration: 5000, action: { label: '撤销', onClick: () => undo(op) } } : undefined,
        );
    }
    if (fail.size) {
        failKeys.value = new Set([...failKeys.value, ...fail]);
        notify('error', '待分配', `${fail.size} 部绑定失败，已留在队列`);
    }
}

async function undo(opOverride = lastOp.value) {
    const op = opOverride;
    if (!op || undoing.value) return;
    undoing.value = true;
    let bad = 0;
    for (const key of op.workKeys) {
        for (const id of op.actorIds) {
            try {
                await unlinkWorkActorApi(key, id);
            } catch {
                bad += 1;
            }
        }
    }
    undoing.value = false;
    if (lastOp.value === op) lastOp.value = null;
    emit('bound');
    notify(bad ? 'error' : 'success', '待分配', bad ? `撤销失败 ${bad} 项` : `已撤销 ${op.workKeys.length} 部的绑定`);
}

/** 键位：输入框里只拦 Ctrl+Enter（Enter 留给 n-select 选人/新建）；其余键不在输入框时生效 */
function onKey(e: KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        if (canBind.value) {
            e.preventDefault();
            void bind();
        }
        return;
    }
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const ordered = filteredKeys.value;
        move(e.key === 'ArrowDown' ? 1 : -1, ordered);
        // ↑↓ **只移不动勾**（间隔多选靠 Enter）；按住 Shift 才从锚点扩选
        if (e.shiftKey) {
            const idx = ordered.indexOf(currentKey.value);
            if (idx >= 0) click(currentKey.value, idx, { ctrl: false, shift: true }, ordered);
        }
        void revealCurrent();
    } else if (e.key === 'Enter') {
        // Enter = 勾/取消当前行（toggle）：勾上走 click 的 ctrl 语义加选，已勾走 unselect 减选
        const ordered = filteredKeys.value;
        const idx = ordered.indexOf(currentKey.value);
        if (idx >= 0) {
            e.preventDefault();
            if (selected.value.has(currentKey.value)) unselect(currentKey.value);
            else click(currentKey.value, idx, { ctrl: true, shift: false }, ordered);
        }
    } else if (e.key === 'Escape') {
        clear();
    } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && filteredKeys.value.length) {
        e.preventDefault();
        selectAll(filteredKeys.value);
    }
}

/** 键盘换部时把当前行滚进可视区（不滚页面，只滚列表） */
async function revealCurrent() {
    await nextTick();
    listRef.value?.querySelector('.mq-row.cur')?.scrollIntoView({ block: 'nearest' });
}

onMounted(() => {
    void search('');
    window.addEventListener('keydown', onKey);
});
onBeforeUnmount(() => window.removeEventListener('keydown', onKey));
</script>

<style lang="less" scoped>
/* 父容器 .page-body 不是 flex ⇒ 用 height:100% 撑满（flex:1 在这里无效）。
   间距节奏两级：**外框 24（--ff-sp-6）/ 内沟槽 16（--ff-sp-4）**。
   page-body 上 16 / 左右下 24 不对称 ⇒ 顶部补 8px（sp-2），高度同步减掉，不产生滚动。 */
.mq {
    height: calc(100% - var(--ff-sp-2));
    margin-top: var(--ff-sp-2);
    min-height: 0;
    display: flex;
    gap: var(--ff-sp-4);
}

.mq-side {
    flex: 0 0 280px;
    min-width: 0;
    display: flex;
    flex-direction: column;
    border: 1px solid var(--ff-line);
    border-radius: var(--ff-radius-card);
    background: var(--ff-panel);
    box-shadow: inset 0 0 0 1px var(--ff-card-outline);
    overflow: hidden;
}

.mq-side-head {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--ff-sp-2);
    padding: var(--ff-sp-3) var(--ff-sp-4);
    border-bottom: 1px solid var(--ff-line);
}

.mq-title {
    font-size: var(--ff-fs-body);
    font-weight: 500;
    color: var(--ff-text-1);
}

.mq-count {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
    font-variant-numeric: tabular-nums;
}

.mq-selcount {
    color: var(--ff-text-1);
    font-weight: 500;
}

.mq-search {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: var(--ff-sp-2);
    /* 水平 12、底 4：框内文字起点 12+4=16 正好落在 checkbox 竖线上；与列表间隙压到 12 */
    padding: var(--ff-sp-2) 12px var(--ff-sp-1);
}

.mq-search-input {
    flex: 1 1 auto;
    min-width: 0;
    height: 28px;
    padding: 0 4px;
    box-sizing: border-box;
    border: 1px solid var(--ff-input-border);
    border-radius: var(--ff-radius-ctl);
    background: var(--ff-input-bg);
    box-shadow: var(--ff-input-shadow);
    color: var(--ff-text-1);
    font-family: var(--ff-font);
    font-size: var(--ff-fs-meta);
    outline: 0;
    transition: border-color 140ms var(--ff-ease-move), background-color 140ms var(--ff-ease-move), box-shadow 140ms var(--ff-ease-move);

    &::placeholder { color: var(--ff-placeholder); }
    &:focus {
        background: var(--ff-input-focus-bg);
        border-color: var(--ff-highlight);
        box-shadow: var(--ff-input-focus-shadow);
    }
}

/* 全选与搜索框**等高**（28 控件标准）：文字链样式在别处是矮的，唯独这里要顶天立地对齐 */
.mq-search .mq-link {
    height: 28px;
    padding: 0 8px;
}

.mq-link {
    flex: 0 0 auto;
    padding: 2px 6px;
    border: 0;
    border-radius: var(--ff-radius-ctl);
    background: transparent;
    color: var(--ff-text-2);
    font-size: var(--ff-fs-eyebrow);
    cursor: pointer;

    &:hover { color: var(--ff-text-1); background: var(--ff-ctl-hover); }
    &:disabled { opacity: 0.55; cursor: not-allowed; }
}

.mq-list {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    scrollbar-gutter: stable;
    padding: var(--ff-sp-2);
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.mq-row {
    position: relative;
    display: flex;
    align-items: center;
    gap: var(--ff-sp-2);
    min-width: 0;
    padding: var(--ff-sp-2) var(--ff-sp-2);
    border: 0;
    border-radius: var(--ff-radius-ctl);
    background: transparent;
    text-align: left;
    cursor: pointer;
    transition: opacity var(--ff-dur-move) var(--ff-ease-move);

    /* 当前行 = 灰玻璃「正在看这部」（glass-hi 只管行/块选中，判据见 tokens） */
    &.cur { background: var(--ff-glass-hi-bg); box-shadow: var(--ff-glass-hi-shadow); }

    &.fail { box-shadow: inset 0 0 0 1px var(--ff-danger); }
    &.gone { opacity: 0.45; }
}

/* 勾角标 = 蓝「勾上了」，小面积（--ff-on-highlight 的判据就是这对） */
.mq-check {
    flex: 0 0 14px;
    width: 14px;
    height: 14px;
    border-radius: 3px;
    border: 1px solid var(--ff-line);
    background: transparent;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    color: var(--ff-on-highlight);

    &.on { border-color: var(--ff-highlight); background: var(--ff-highlight); }
}

.mq-tick { width: 10px; height: 10px; }

.mq-face {
    flex: 0 0 44px;
    width: 44px;
    height: 30px;
    border-radius: 4px;
    background: var(--ff-raised);
    overflow: hidden;

    img { width: 100%; height: 100%; object-fit: cover; display: block; }
}

.mq-meta {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 1px;
}

.mq-code-row {
    flex: none;
    display: inline-flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
}

.mq-code {
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-1);
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.mq-title-row {
    display: flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
}

.mq-panel-head:hover .mq-copy {
    opacity: 1;
}

.mq-name {
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.mq-off {
    flex: 0 0 auto;
    padding: 0 5px;
    border-radius: var(--ff-radius-pill, 6px);
    background: var(--ff-tag-bg);
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
}

.mq-more {
    flex: 0 0 auto;
    margin: var(--ff-sp-1) auto 0;
    padding: 4px 10px;
    border: 1px solid var(--ff-line);
    border-radius: var(--ff-radius-ctl);
    background: var(--ff-panel);
    color: var(--ff-text-2);
    font-size: var(--ff-fs-eyebrow);
    cursor: pointer;

    &:hover { color: var(--ff-text-1); background: var(--ff-ctl-hover); }
}

.mq-empty {
    margin: var(--ff-sp-4) auto;
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.mq-keys {
    flex: 0 0 auto;
    padding: var(--ff-sp-2) var(--ff-sp-4);
    border-top: 1px solid var(--ff-line);
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
}

.mq-panel {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    border: 1px solid var(--ff-line);
    border-radius: var(--ff-radius-card);
    background: var(--ff-panel);
    box-shadow: inset 0 0 0 1px var(--ff-card-outline);
    overflow: hidden;
}

.mq-panel-head {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: var(--ff-sp-3);
    padding: var(--ff-sp-3) var(--ff-sp-4);
    border-bottom: 1px solid var(--ff-line);
}

/* 批量/空态标题：单行行内，不许换行（column-flex 那套只配单选的两行结构） */
.mq-panel-title-row {
    flex: 1 1 auto;
    min-width: 0;
    font-size: var(--ff-fs-body);
    font-weight: 500;
    color: var(--ff-text-1);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;

    b { font-variant-numeric: tabular-nums; }
}

.mq-panel-title {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
    font-size: var(--ff-fs-body);
    font-weight: 500;
    color: var(--ff-text-1);
}

.mq-panel-sub {
    flex: 0 1 auto;
    min-width: 0;
    font-size: var(--ff-fs-meta);
    font-weight: 400;
    color: var(--ff-text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.mq-face-lg {
    flex: 0 0 64px;
    width: 64px;
    height: 44px;
    border-radius: var(--ff-radius-ctl);
    background: var(--ff-raised);
    overflow: hidden;

    img { width: 100%; height: 100%; object-fit: cover; display: block; }
}

/* 已选清单：演员框下面、吃剩余全部空间（flex:1），不再用 max-height 掐死 */
.mq-chips {
    flex: 1 1 auto;
    min-height: 0;
    display: flex;
    flex-wrap: wrap;
    align-content: flex-start;
    gap: 6px;
    padding: var(--ff-sp-3) var(--ff-sp-4);
    overflow-y: auto;
    scrollbar-gutter: stable;
}

.mq-chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-width: 100%;
    padding: 2px 4px 2px 8px;
    border-radius: var(--ff-radius-pill, 6px);
    background: var(--ff-tag-bg);
    border: 1px solid var(--ff-line);
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-1);
}

.mq-chip-label {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.mq-chip-more {
    display: inline-flex;
    align-items: center;
    padding: 2px 6px;
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
}

.mq-chip-x {
    padding: 0 4px;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--ff-text-2);
    font-size: var(--ff-fs-meta);
    line-height: 1;
    cursor: pointer;

    &:hover { color: var(--ff-text-1); }
}

.mq-locs {
    flex: 0 0 auto;
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    padding: var(--ff-sp-3) var(--ff-sp-4);
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
}

.mq-src {
    padding: 1px 6px;
    border-radius: var(--ff-radius-pill, 6px);
    background: var(--ff-tag-bg);
    text-transform: uppercase;
}

.mq-loc {
    padding: 1px 7px;
    border-radius: var(--ff-radius-pill, 6px);
    background: var(--ff-tag-bg);
    max-width: 380px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;

    &.off { opacity: 0.7; }
}

.mq-actors {
    flex: 0 0 auto;
    padding: var(--ff-sp-3) var(--ff-sp-4);
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-2);
}

.mq-lbl {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.mq-last {
    display: flex;
    align-items: center;
    gap: var(--ff-sp-2);
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.mq-last-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.mq-foot {
    flex: 0 0 auto;
    margin-top: auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--ff-sp-3);
    padding: var(--ff-sp-3) var(--ff-sp-4);
    border-top: 1px solid var(--ff-line);
}

.mq-foot-note {
    min-width: 0;
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
}

.mq-bind {
    flex: 0 0 auto;
    height: 30px;
    padding: 0 14px;
    border: 0;
    border-radius: var(--ff-radius-ctl);
    background: var(--ff-action);
    color: var(--ff-on-action);
    font-size: var(--ff-fs-meta);
    font-weight: 500;
    cursor: pointer;
    transition: background-color 140ms var(--ff-ease-move), opacity 140ms var(--ff-ease-move);

    &:hover:not(:disabled) { background: var(--ff-action-hover); }
    &:active:not(:disabled) { background: var(--ff-action-pressed); }
    &:disabled { opacity: 0.55; cursor: not-allowed; }
}

.mono { font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace; }
</style>
