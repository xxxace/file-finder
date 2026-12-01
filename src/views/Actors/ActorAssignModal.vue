<template>
    <!-- 手动分配演员弹窗。⚠️ 当前**无入口**（待分配已改走 MissingAssign 连续队列）；
         保留给「预览资料卡」将来接入，别按死代码删。
         ⚠️ 不在这里做"搜索远程联想"之外的任何业务判断；保存后由父层重新拉数据。 -->
    <n-modal :show="show" preset="card" :bordered="false" class="assign-card"
        :title="`分配演员 · ${workKey}`" @update:show="onShow">
        <div class="assign-body">
            <div class="field">
                <label class="lbl">选择已有演员</label>
                <n-select v-model:value="pickedIds" multiple filterable clearable :options="options"
                    :loading="loading" placeholder="按名字或别名搜索" @search="onSearch" />
            </div>
            <div class="field">
                <label class="lbl">或者新建演员（逗号分隔）</label>
                <n-input v-model:value="newNames" placeholder="多个用逗号分隔" />
            </div>
            <div v-if="currentNames.length" class="hint">
                当前已绑定：{{ currentNames.join('、') }}
            </div>
            <div class="hint">只改库里的演员关系，不动盘上任何文件。</div>
        </div>
        <template #footer>
            <div class="foot">
                <n-button size="small" @click="close">取消</n-button>
                <n-button size="small" type="primary" :loading="saving" :disabled="!canSave" @click="save">
                    保存
                </n-button>
            </div>
        </template>
    </n-modal>
</template>

<script setup lang="ts">
/**
 * 分配演员弹窗。
 *
 * ⚠️ 打开时**必须清空上一部片的状态**（选中项 / 输入 / 搜索结果）：它是同一个组件实例，
 * 复用时不清就会出现"给 A 片选的人跑到 B 片上"—— 那是会写错库的错。
 */
import { computed, ref, watch } from 'vue';
import { NButton, NInput, NModal, NSelect } from 'naive-ui';
import useNotify from '@/hooks/useNotify';
import { assignWorkActors, fetchActors, type WorkActorRow } from './libraryApi';

const props = defineProps<{
    show: boolean;
    workKey: string;
    currentActors?: Array<{ actorId: string; canonicalName: string }>;
}>();
const emit = defineEmits<{ 'update:show': [boolean]; saved: [WorkActorRow[]] }>();

const notify = useNotify();
const pickedIds = ref<string[]>([]);
const newNames = ref('');
const options = ref<Array<{ label: string; value: string }>>([]);
const loading = ref(false);
const saving = ref(false);

const currentNames = computed(() => (props.currentActors ?? []).map(a => a.canonicalName));
const parsedNames = computed(() => newNames.value.split(/[,，;；\n]/).map(s => s.trim()).filter(Boolean));
const canSave = computed(() => pickedIds.value.length > 0 || parsedNames.value.length > 0);

async function onSearch(q: string) {
    loading.value = true;
    try {
        const rows = await fetchActors(q);
        options.value = rows.map(r => ({
            label: r.workCount > 0 ? `${r.canonicalName}（${r.workCount}）` : r.canonicalName,
            value: r.actorId,
        }));
    } catch {
        options.value = [];
    } finally {
        loading.value = false;
    }
}

watch(() => props.show, async (v) => {
    if (!v) return;
    pickedIds.value = [];
    newNames.value = '';
    await onSearch('');
});

function close() {
    emit('update:show', false);
}

function onShow(v: boolean) {
    if (!v) close();
}

async function save() {
    if (!props.workKey) return;
    saving.value = true;
    try {
        const { actors: rows } = await assignWorkActors(props.workKey, pickedIds.value, parsedNames.value);
        notify('success', '演员', `已绑定 ${rows.length} 位`);
        emit('saved', rows);
        close();
    } catch (e) {
        notify('error', '演员', String(e));
    } finally {
        saving.value = false;
    }
}
</script>

<style lang="less" scoped>
.assign-card { width: 460px; }

.assign-body {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-3);
}

.field {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-1);
}

.lbl {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.hint {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
    line-height: 1.5;
}

.foot {
    display: flex;
    justify-content: flex-end;
    gap: var(--ff-sp-2);
}
</style>
