<template>
    <!-- 合并演员 / 设为别名：把「源」并进「目标」，源从此消失，它的作品、别名、站点锚点全部迁走。
         永久沉淀 —— 以后跨盘再遇到这个别名的新片会自动归并（设计 §5.4-3）。 -->
    <n-modal :show="show" preset="card" :bordered="false" class="merge-card"
        :title="`合并演员 · ${fromName}`" @update:show="onShow">
        <div class="merge-body">
            <p class="tip">
                把 <b>{{ fromName }}</b> 并入下面这位：作品、别名与站点锚点都会迁过去，
                「{{ fromName }}」会被记成目标演员的一个别名，之后同名自动归并。
            </p>
            <div class="field">
                <label class="lbl">并入到</label>
                <n-select v-model:value="targetId" filterable :options="options" :loading="loading"
                    placeholder="搜索目标演员（不含自己）" @search="onSearch" />
            </div>
        </div>
        <template #footer>
            <div class="foot">
                <n-button size="small" @click="close">取消</n-button>
                <n-button size="small" type="primary" :loading="saving" :disabled="!targetId" @click="save">
                    合并
                </n-button>
            </div>
        </template>
    </n-modal>
</template>

<script setup lang="ts">
import { ref, watch } from 'vue';
import { NButton, NModal, NSelect } from 'naive-ui';
import useNotify from '@/hooks/useNotify';
import { fetchActors, mergeActorsApi, type ActorDetailRow } from './libraryApi';

const props = defineProps<{ show: boolean; fromId: string; fromName: string }>();
const emit = defineEmits<{ 'update:show': [boolean]; merged: [ActorDetailRow | null] }>();

const notify = useNotify();
const targetId = ref<string | null>(null);
const options = ref<Array<{ label: string; value: string }>>([]);
const loading = ref(false);
const saving = ref(false);

async function onSearch(q: string) {
    loading.value = true;
    try {
        const rows = await fetchActors(q);
        options.value = rows
            .filter(r => r.actorId !== props.fromId)
            .map(r => ({ label: `${r.canonicalName}（${r.workCount}）`, value: r.actorId }));
    } catch {
        options.value = [];
    } finally {
        loading.value = false;
    }
}

watch(() => props.show, (v) => {
    if (!v) return;
    targetId.value = null;
    void onSearch('');
});

function close() {
    emit('update:show', false);
}

function onShow(v: boolean) {
    if (!v) close();
}

async function save() {
    if (!targetId.value) return;
    saving.value = true;
    try {
        const actor = await mergeActorsApi(props.fromId, targetId.value);
        notify('success', '演员', '已合并');
        emit('merged', actor);
        close();
    } catch (e) {
        notify('error', '演员', String(e));
    } finally {
        saving.value = false;
    }
}
</script>

<style lang="less" scoped>
.merge-card { width: 440px; }

.merge-body {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-3);
}

.tip {
    margin: 0;
    font-size: var(--ff-fs-body);
    line-height: 1.6;
    color: var(--ff-text-2);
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

.foot {
    display: flex;
    justify-content: flex-end;
    gap: var(--ff-sp-2);
}
</style>
