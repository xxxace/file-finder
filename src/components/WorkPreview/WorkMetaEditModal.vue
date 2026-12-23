<template>
    <!-- 作品资料编辑（入口：资料卡标题右上角的铅笔，hover 才现）。
         与演员那两个弹窗同一套外观：`metaModal.ts` 的宽度/标题/内边距 + `metaModal.less` 的底部条。
         ⚠️ 只编辑**作品自己的字段**：番号是身份、位置是缓存、演员是关系 —— 都不在这条路上。 -->
    <n-modal :show="show" preset="card" :bordered="false" :z-index="4100" :mask-closable="!dirty"
        :style="{ width: `${ACTOR_EDIT_MODAL_WIDTH}px` }"
        :title="work ? `资料 · ${work.workKey}` : (workKey ? `资料 · ${workKey}` : '新建作品资料')"
        :header-style="META_MODAL_CHROME.headerStyle" :title-style="META_MODAL_CHROME.titleStyle"
        :content-style="META_MODAL_CHROME.contentStyle" @update:show="onShow">
        <div class="body">
            <div class="field">
                <div class="field-head">
                    <span class="lbl">{{ TITLE_FIELD.label }}</span>
                    <button v-if="isLocked(TITLE_FIELD.key)" type="button" class="lock" :class="{ off: unlocked.has(TITLE_FIELD.key) }"
                        :aria-label="'保存后解除标题锁定'"
                        :aria-pressed="unlocked.has(TITLE_FIELD.key)"
                        v-tip="unlocked.has(TITLE_FIELD.key) ? '保存后解除锁定，下次补资料会重新抓' : '你改过，补资料时不会被覆盖（点一下解除）'"
                        @click="toggleLock(TITLE_FIELD.key)">
                        <n-icon :component="unlocked.has(TITLE_FIELD.key) ? LockOpenOutline : LockClosedOutline" :size="11" />
                    </button>
                </div>
                <n-input v-model:value="draft[TITLE_FIELD.key]" size="small" :placeholder="TITLE_FIELD.hint"
                    :input-props="{ 'aria-label': TITLE_FIELD.label }" />
            </div>

            <div class="grid">
                <div v-for="f in GRID_FIELDS" :key="f.key" class="field">
                    <div class="field-head">
                        <span class="lbl">{{ f.label }}</span>
                        <button v-if="isLocked(f.key)" type="button" class="lock" :class="{ off: unlocked.has(f.key) }"
                            :aria-label="`保存后解除${f.label}锁定`"
                            :aria-pressed="unlocked.has(f.key)"
                            v-tip="unlocked.has(f.key) ? '保存后解除锁定，下次补资料会重新抓' : '你改过，补资料时不会被覆盖（点一下解除）'"
                            @click="toggleLock(f.key)">
                            <n-icon :component="unlocked.has(f.key) ? LockOpenOutline : LockClosedOutline" :size="11" />
                        </button>
                    </div>
                    <n-input v-model:value="draft[f.key]" size="small" :placeholder="f.hint"
                        :input-props="{ 'aria-label': f.label }" />
                </div>
            </div>

            <div class="field">
                <div class="field-head">
                    <span class="lbl">类型</span>
                    <button v-if="isLocked('tags')" type="button" class="lock" :class="{ off: unlocked.has('tags') }"
                        :aria-label="'保存后解除类型锁定'"
                        :aria-pressed="unlocked.has('tags')"
                        v-tip="unlocked.has('tags') ? '保存后解除锁定，下次补资料会重新抓' : '你改过，补资料时不会被覆盖（点一下解除）'"
                        @click="toggleLock('tags')">
                        <n-icon :component="unlocked.has('tags') ? LockOpenOutline : LockClosedOutline" :size="11" />
                    </button>
                </div>
                <n-input v-model:value="tagsDraft" size="small" placeholder="多个用逗号分隔，如：独占, 单体"
                    :input-props="{ 'aria-label': '类型' }" />
            </div>

            <div class="field">
                <div class="field-head">
                    <span class="lbl">简介</span>
                    <button v-if="isLocked('summary')" type="button" class="lock" :class="{ off: unlocked.has('summary') }"
                        :aria-label="'保存后解除简介锁定'"
                        :aria-pressed="unlocked.has('summary')"
                        v-tip="unlocked.has('summary') ? '保存后解除锁定，下次补资料会重新抓' : '你改过，补资料时不会被覆盖（点一下解除）'"
                        @click="toggleLock('summary')">
                        <n-icon :component="unlocked.has('summary') ? LockOpenOutline : LockClosedOutline" :size="11" />
                    </button>
                </div>
                <n-input v-model:value="draft.summary" type="textarea" size="small"
                    :input-props="{ 'aria-label': '简介' }"
                    :autosize="{ minRows: 3, maxRows: 6 }" placeholder="留空表示不写" />
            </div>
        </div>

        <template #footer>
            <div class="actor-foot">
                <span class="actor-hint" :title="hintText">{{ hintText }}</span>
                <div class="actor-acts">
                    <n-button size="small" @click="close">取消</n-button>
                    <n-button size="small" type="primary" :loading="saving" :disabled="!dirty" @click="save">
                        保存
                    </n-button>
                </div>
            </div>
        </template>
    </n-modal>
</template>

<script setup lang="ts">
/**
 * 作品资料编辑弹窗（2026-12-02）。**新建与编辑是同一张表单**：
 * `work` 为 null（抓不到的片，从"手动填写"进来）就是新建 —— 保存时建行，填过的字段标为手改；
 * 有 work 就是编辑 —— 只提交改动过的字段（没动的不会被标成人工值）。
 * 新建时不传 workKey，把卡片路径递上去，服务端用番号解析器从目录名推 key。
 *
 * 写过的字段会进 `manual_fields_json` ⇒ 之后「片库抓取」不会覆盖它（要放开就点锁）。
 * ⚠️ 锁只保护资料字段；位置、演员关联、封面另有各自动作 —— 别把那些塞进这张表。
 */
import { splitTags } from '@/utils/tags';
import { computed, ref, watch } from 'vue';
import { NButton, NIcon, NInput, NModal } from 'naive-ui';
import { LockClosedOutline, LockOpenOutline } from '@vicons/ionicons5';
import useNotify from '@/hooks/useNotify';
import {
    createWorkMetaApi, updateWorkMetaApi, type WorkDetailRow, type WorkMetaField,
} from '@/api/library';
import { ACTOR_EDIT_MODAL_WIDTH, META_MODAL_CHROME } from '@/views/Actors/metaModal';
import { durationLabel } from './durationLabel';

const props = defineProps<{
    show: boolean;
    work: WorkDetailRow | null;
    /** 从零补：优先传已知番号，缺失时用卡片路径推 */
    workKey?: string;
    fromPath?: string;
}>();
const emit = defineEmits<{ 'update:show': [boolean]; saved: [] }>();

const notify = useNotify();

type TextKey = Exclude<WorkMetaField, 'tags'>;

const TITLE_FIELD: { key: TextKey; label: string; hint: string } = {
    key: 'title', label: '标题', hint: '作品标题',
};

const GRID_FIELDS: Array<{ key: TextKey; label: string; hint: string }> = [
    { key: 'releaseDate', label: '发行日期', hint: '如 2024-05-01' },
    { key: 'duration', label: '时长', hint: '如 120 分钟' },
    { key: 'director', label: '导演', hint: '留空表示不写' },
    { key: 'studio', label: '片商', hint: '留空表示不写' },
    { key: 'series', label: '系列', hint: '留空表示不写' },
];

const TEXT_FIELDS = [TITLE_FIELD, ...GRID_FIELDS];

const draft = ref<Record<TextKey, string>>({
    title: '', releaseDate: '', duration: '', director: '', studio: '', series: '', summary: '',
});
const tagsDraft = ref('');
const saving = ref(false);
/** 本次点了锁图标的字段：保存后解除"重抓不覆盖"（值不动） */
const unlocked = ref(new Set<string>());

/** 打开那一刻的值：判断"改了没有"的基准 */
function snapshot(w: WorkDetailRow | null) {
    draft.value = {
        title: w?.title ?? '',
        releaseDate: w?.releaseDate ?? '',
        duration: durationLabel(w?.duration),
        director: w?.director ?? '',
        studio: w?.studio ?? '',
        series: w?.series ?? '',
        summary: w?.summary ?? '',
    };
    tagsDraft.value = (w?.tags ?? []).join(', ');
}

/**
 * 比较基准与显示同一口径：时长已归一化成「29 分钟」，若这里拿库里原文（`29` / `120 minute(s)`）
 * 去比，打开弹窗什么都没改也会被判成"改过"⇒ 静默写库 + 加锁。
 * 其它字段就是去空格。
 */
const prevText = (key: TextKey, raw: string | null | undefined) =>
    key === 'duration' ? durationLabel(raw) : (raw ?? '').trim();

const isLocked = (key: string) => (props.work?.manualFields ?? []).includes(key);

function toggleLock(key: string) {
    const next = new Set(unlocked.value);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    unlocked.value = next;
}

/** 编辑 = 只含真的改过的字段；新建 = 所有填了内容的字段（空着的就是不写） */
const patch = computed<Partial<Record<WorkMetaField, string | string[] | null>>>(() => {
    const out: Partial<Record<WorkMetaField, string | string[] | null>> = {};
    const w = props.work;
    for (const f of TEXT_FIELDS) {
        const next = draft.value[f.key].trim();
        if (!w) {
            if (next) out[f.key] = next;
            continue;
        }
        const prev = prevText(f.key, w[f.key]);
        if (next !== prev) out[f.key] = next || null;
    }
    const nextTags = splitTags(tagsDraft.value);
    if (!w) {
        if (nextTags.length) out.tags = nextTags;
    } else if (nextTags.join('\u0001') !== (w.tags ?? []).join('\u0001')) {
        out.tags = nextTags;
    }
    const nextSummary = draft.value.summary.trim();
    if (!w) {
        if (nextSummary) out.summary = nextSummary;
    } else if (nextSummary !== (w.summary ?? '').trim()) {
        out.summary = nextSummary || null;
    }
    return out;
});

const dirty = computed(() => Object.keys(patch.value).length > 0 || unlocked.value.size > 0);

/** 底部的锁：真的要解除时再说一句 —— 解除后下次补资料会把她写的盖掉 */
const hintText = computed(() => {
    const changed = Object.keys(patch.value).length;
    const free = unlocked.value.size;
    if (!props.work) {
        return changed ? `新建资料 · 填了 ${changed} 项（保存后这些项不再被覆盖）` : '番号会从目录名自动识别';
    }
    if (!changed && !free) return '只改你要改的那几项，其余不动';
    const parts: string[] = [];
    if (changed) parts.push(`修改 ${changed} 项（保存后锁定）`);
    if (free) parts.push(`解除锁定 ${free} 项`);
    return parts.join(' · ');
});

/** 类型输入：中英文逗号都认，去空、去重 */

watch(() => props.show, (v) => {
    if (!v) return;
    snapshot(props.work);
    unlocked.value = new Set();
});

async function save() {
    if (!dirty.value || saving.value) return;
    saving.value = true;
    try {
        if (props.work?.workKey) {
            await updateWorkMetaApi(props.work.workKey, patch.value, [...unlocked.value]);
        } else if (props.workKey || props.fromPath) {
            await createWorkMetaApi({ workKey: props.workKey, fromPath: props.fromPath }, patch.value);
        } else {
            notify('error', '资料', '缺少作品标识或路径，无法创建');
            return;
        }
        notify('success', '资料', props.work ? '已保存（改过的项已锁定，补资料不会覆盖）' : '资料已建，位置会自动跟上');
        emit('saved');
        close();
    } catch (e) {
        notify('error', '资料', String(e));
    } finally {
        saving.value = false;
    }
}

function close() {
    emit('update:show', false);
}

function onShow(v: boolean) {
    if (!v) close();
}
</script>

<style lang="less" scoped>
/* 底部那条与演员弹窗同一份 */
@import '../../views/Actors/metaModal.less';

.body {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-2);
}

.grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--ff-sp-2);
}

.field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
}

.field-head {
    display: flex;
    align-items: center;
    gap: 6px;
}

.lbl {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

/* 锁：只有"人改过"的字段才有。实心 = 锁着（重抓不覆盖），暗 = 本次要解除 */
.lock {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    padding: 0;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--ff-text-2);
    cursor: pointer;
    transition: color 140ms var(--ff-ease-move), background-color 140ms var(--ff-ease-move);

    &:hover {
        color: var(--ff-text-1);
        background: var(--ff-ctl-hover);
    }

    &.off { opacity: 0.45; }
}
</style>
