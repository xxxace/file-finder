<template>
    <!-- 作品·演员编辑：**上面搜人、下面本片名单**（与合并弹窗同一套外观，见 metaModal.ts / actorModal.less）。
         ⚠️ 一个输入框管两件事（`useActorPicker`）：搜到就绑、搜不到回车即新建 ——
            别再加第二个"或新建演员"输入框，那等于让人先判断"这是新建还是关联"。
         ⚠️ `remote` 必须留着：naive-ui 没有它时会按 label 再筛一遍，拼音命中的行会被二次筛掉。
         ⚠️ `z-index` 必须高于两个浮层（详情 3900 / 放大预览 4000），否则弹窗开在它们背后。 -->
    <n-modal :show="show" preset="card" :bordered="false" :z-index="4100" :mask-closable="!dirty"
        :style="{ width: `${META_MODAL_WIDTH}px` }" :title="`演员 · ${workTitle || workKey}`"
        :header-style="META_MODAL_CHROME.headerStyle" :title-style="META_MODAL_CHROME.titleStyle"
        :content-style="META_MODAL_CHROME.contentStyle" @update:show="onShow">
        <div class="body">
            <n-select v-model:value="picked" multiple filterable remote tag :options="options"
                :input-props="{ 'aria-label': '搜索或新建演员' }"
                :loading="loading" :render-label="renderActorOption"
                placeholder="搜名字、别名或拼音；搜不到就回车新建" @search="search" @update:value="search('')" />

            <span class="roster-label">本片演员 <b>{{ bound.length }}</b></span>

            <div v-if="bound.length" class="actor-list">
                <div v-for="a in bound" :key="a.actorId" class="actor-row">
                    <img v-if="a.avatarThumb" class="actor-face" :src="thumbUrl(a.avatarThumb)" alt="" loading="lazy" />
                    <span v-else class="actor-face face-txt">{{ a.canonicalName.slice(0, 1) }}</span>
                    <span class="actor-main">
                        <span class="actor-name" :title="a.canonicalName">{{ a.canonicalName }}</span>
                    </span>
                    <button type="button" class="del" aria-label="从本片移除"
                        v-tip="'从本片移除（保存后生效）'" @click="removeRow(a)">
                        <n-icon :component="CloseOutline" :size="13" />
                    </button>
                </div>
            </div>
            <div v-else class="actor-list">
                <div class="actor-empty">还没有演员<br />上面搜一个加进来</div>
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
 * 作品·演员编辑弹窗（2026-12-02）。入口：`WorkMetaPanel` 演员标题右侧的 ＋（hover 才现）。
 *
 * **一次提交**：× 只是把这一行从本地名单里去掉，点「保存」才真正落库（`unlinkWorkActor` / `assignManualActors`）。
 * 与合并弹窗同一条规则 ——「打开到关掉之间什么都没发生」，所以「取消」是真的取消。
 *
 * ⚠️ 打开时必须清空上一部片的状态：同一个组件实例复用，不清就会"给 A 片选的人跑到 B 片上"。
 */
import { computed, ref, watch } from 'vue';
import { NButton, NIcon, NModal, NSelect } from 'naive-ui';
import { CloseOutline } from '@vicons/ionicons5';
import useNotify from '@/hooks/useNotify';
import { thumbUrl } from '@/utils/thumb';
import { assignWorkActors, unlinkWorkActorApi, type WorkActorRow } from '@/api/library';
import { renderActorOption, useActorPicker } from './useActorPicker';
import { META_MODAL_CHROME, META_MODAL_WIDTH } from './metaModal';

const props = defineProps<{
    show: boolean;
    workKey: string;
    workTitle?: string;
    /** 打开那一刻的名单快照（父层权威值）；本地改动不写回，直到保存 */
    currentActors?: WorkActorRow[];
}>();
const emit = defineEmits<{ 'update:show': [boolean]; saved: [] }>();

const notify = useNotify();
/** 名单的**本地副本**：× 只动这里，保存才落库 */
const bound = ref<WorkActorRow[]>([]);
const saving = ref(false);
const { picked, options, loading, search, pickedIds, pickedNewNames, reset } = useActorPicker();

/** 打开时原有的 id —— 差集就是"要移除的" */
const initialIds = computed(() => (props.currentActors ?? []).map(a => a.actorId));

/** 移除清单。⚠️ 又被重新选进来的（`pickedIds`）不算移除：否则先 × 再加会变成"删了又建" */
const removedIds = computed(() => {
    const keep = new Set(bound.value.map(a => a.actorId));
    const readd = new Set(pickedIds.value);
    return initialIds.value.filter(id => !keep.has(id) && !readd.has(id));
});

const dirty = computed(() =>
    removedIds.value.length > 0 || pickedIds.value.length > 0 || pickedNewNames.value.length > 0);

/** 底部一句话说清"保存会发生什么" —— 比一句"已完成"有用得多 */
const hintText = computed(() => {
    const add = pickedIds.value.length + pickedNewNames.value.length;
    const rm = removedIds.value.length;
    if (!add && !rm) return '只改库里的演员关系，不动盘上任何文件';
    const parts: string[] = [];
    if (add) parts.push(`新增 ${add} 位`);
    if (rm) parts.push(`移除 ${rm} 位`);
    return `${parts.join(' · ')}，保存后生效`;
});

watch(() => props.show, (v) => {
    if (!v) return;
    bound.value = [...(props.currentActors ?? [])];
    reset();
    void search('');
});

function removeRow(a: WorkActorRow) {
    bound.value = bound.value.filter(x => x.actorId !== a.actorId);
}

async function save() {
    if (!props.workKey || !dirty.value || saving.value) return;
    saving.value = true;
    try {
        for (const id of removedIds.value) {
            await unlinkWorkActorApi(props.workKey, id);
        }
        if (pickedIds.value.length || pickedNewNames.value.length) {
            await assignWorkActors(props.workKey, pickedIds.value, pickedNewNames.value);
        }
        notify('success', '演员', '已保存本片的演员名单');
        close();
    } catch (e) {
        notify('error', '演员', String(e));
    } finally {
        saving.value = false;
        // 失败也要通知父层重取：可能前几步已经落库了，界面必须显示库里的真实状态
        emit('saved');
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
/* 行 / 脸 / 列表 / 底部：与合并弹窗同一份（改一处两个都变） */
@import './actorModal.less';

.body {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-2);
}

/* 名单上方的小标签：最弱的一层信息 */
.roster-label {
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);

    b {
        font-weight: 500;
        font-variant-numeric: tabular-nums;
    }
}

.del {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--ff-text-2);
    cursor: pointer;
    /* 这一行唯一会"掉东西"的按钮，但可以取消 ⇒ 压弱一档，不跟名字抢注意力 */
    opacity: 0.65;
    transition: opacity 140ms var(--ff-ease-move), background-color 140ms var(--ff-ease-move);

    &:hover {
        opacity: 1;
        background: var(--ff-ctl-on);
        color: var(--ff-text-1);
    }
}
</style>
