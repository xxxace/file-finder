<template>
    <!-- 「加入其他收藏夹…」选单（右键卡片 → 第二级浮层）。YouTube「Save to playlist」同款：
         **只列自建收藏夹**（默认「收藏」已由右键菜单上一项一键加入，这里再出现会混淆）；
         已收录的行打 ✓ 并禁用，底部可直接新建收藏夹并加入。
         ⚠️ 行用 `.ctx-item` 而不是 `n-button`：这是"纵向菜单行"在本项目的**唯一**形态
            （26 高、6 圆角、7px 内衬、`--ff-highlight` 蓝底光标）。换成按钮组件就又是
            第二份实现 —— 拿不到 `.is-cursor`，也不接 `useMenuCursor` 的移动音效。 -->
    <div ref="boxRef" class="pl-picker" tabindex="-1" @mouseover="onHover" @keydown.stop="onKeydown">
        <!-- 已收录的行**禁用**（打 ✓）：允许再点一次就是给"重复条目"开口子 -->
        <button v-for="pl in customPlaylists" :key="pl.id" type="button" class="ctx-item"
            :disabled="pl.keys.includes(itemKey)"
            v-tip="pl.keys.includes(itemKey) ? '已在这个收藏夹里' : ''" @click="pick(pl)">
            <span class="ctx-label">{{ pl.name }}</span>
            <span class="ctx-count">{{ pl.count }}</span>
            <span v-if="pl.keys.includes(itemKey)" class="pl-row-check" aria-hidden="true">✓</span>
        </button>
        <div class="pl-new">
            <n-input v-model:value="newName" size="small" placeholder="新收藏夹名称"
                :input-props="{ 'aria-label': '新收藏夹名称' }" clearable @keyup.enter="createAndAdd" />
            <n-button size="small" type="primary" :disabled="!newName.trim()" @click="createAndAdd">新建并加入</n-button>
        </div>
    </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { NButton, NInput } from 'naive-ui';
import useMenuCursor from '@/hooks/useMenuCursor';
import './ctx-menu.css';
import { addToPlaylist, createPlaylist, playlistIndex } from './playlist';
import type { PlaylistSummary } from './playlist';
import type { CardSnapshot } from '../../../shared/contracts';

const props = defineProps<{
    /** 要加入的卡片快照（服务端据此推导盘身份） */
    card: CardSnapshot;
    /** 该卡片当前形态的 key —— 用来给已收录的清单打 ✓ */
    itemKey: string;
}>();
const emit = defineEmits<{
    (e: 'added', name: string): void;
    (e: 'failed', message: string): void;
    (e: 'close'): void;
}>();

const index = playlistIndex();
/** 默认「收藏」(system) 不在此列出：右键菜单第一项「加入收藏」已是一键入默认集合 */
const customPlaylists = computed(() => index.playlists.filter(pl => !pl.system));
const newName = ref('');
const card = computed(() => props.card);

const boxRef = ref<HTMLDivElement | null>(null);
const cursor = useMenuCursor({ container: boxRef, onEscape: () => emit('close') });

/** 焦点在输入框里时键事件归输入框：那里的 Enter 是"新建并加入"，不能被光标层截走 */
const onKeydown = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    cursor.onKeydown(e);
};
const onHover = cursor.onHover;

onMounted(() => {
    // 焦点进面板 ⇒ 键盘立刻可用，不必先点一下；`reset()` 只是把光标指向第一项而不点亮
    boxRef.value?.focus({ preventScroll: true });
    cursor.reset();
});

const pick = async (pl: PlaylistSummary) => {
    try {
        await addToPlaylist(pl.id, card.value);
        emit('added', pl.name);
    } catch (e) {
        emit('failed', String(e));
    }
};

const createAndAdd = async () => {
    const name = newName.value.trim();
    if (!name) return;
    try {
        const created = await createPlaylist(name);
        if (created) await addToPlaylist(created.id, card.value);
        emit('added', name);
    } catch (e) {
        emit('failed', String(e));
    }
};
</script>

<style lang="less" scoped>
.pl-picker {
    display: flex;
    flex-direction: column;
    /* 行间不留缝：主菜单就是这么紧贴的，蓝底/灰底靠行块本身的圆角分界 */
    gap: 0;
    min-width: 200px;
    max-width: 280px;
    outline: none;

    /* 行内三段：名字吃剩余宽度并省略，计数与 ✓ 靠右。
       基础尺度（26 高 / 13px / 内衬 7）在 `ctx-menu.css`，这里只补这一层的细节。 */
    .ctx-label {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
    }

    .pl-row-check {
        color: var(--ff-status-ok);
        font-size: 12px;
        line-height: 1;
    }

    /* 蓝底上绿勾会脏 —— 与 `.ctx-count` 反色同一条判据 */
    .ctx-item.is-cursor .pl-row-check {
        color: var(--ff-on-highlight);
    }

    .pl-new {
        flex: 0 0 auto;
        display: flex;
        gap: 6px;
        margin-top: 4px;
        padding-top: 8px;
        border-top: 1px solid var(--ff-line);
    }
}
</style>
