<template>
    <!-- 清单页：全部清单的卡片网格（**不是 table**）。左键进详情，右键出重命名/删除。
         2026-10-21 从弹窗改成**路由页** —— 它是"目的地"，不是当前屏的一个动作。
         判据见 docs/DESIGN-BILIBILI-2026-10-21.md：关掉后要不要回到刚才那一屏。 -->
    <div class="page">
        <!-- 页头并入全局顶栏：标题/副标题由 `registerHeader` 提供，唯一动作投射到右侧动作槽。
             `isHeaderOwner` 是同步门控（KeepAlive 下不能用 activated/deactivated 开关 Teleport）。 -->
        <Teleport v-if="isHeaderOwner" :to="SHELL_HEADER_SLOTS.actions">
            <n-button size="small" @click="startCreate">
                <template #icon><n-icon :component="AddOutline" /></template>
                新建收藏夹
            </n-button>
        </Teleport>

        <div class="pl-shelf">
            <div v-for="pl in index.playlists" :key="pl.id" class="pl-card"
                role="button" tabindex="0" :aria-label="`${pl.system ? '打开收藏' : '打开收藏夹'}：${pl.name}`"
                @click="open(pl)" @keydown.enter.self="open(pl)" @keydown.space.self.prevent="open(pl)"
                @keydown="onCardKeydown($event, pl)" @contextmenu.prevent="openMenu($event, pl)">
                <!-- 封面拼格：前 4 个有条目的缩略图（bin 仓取，零读盘）。
                     按张数换版式（1 张铺满 / 2 张并排 / 3 张左大右二 / 4 张田字）。 -->
                <div class="pl-cover" :class="`c${Math.min(pl.covers.length, 4)}`">
                    <img v-for="c in pl.covers.slice(0, 4)" :key="c" :src="thumbUrl(c)" alt="" />
                    <n-icon v-if="!pl.covers.length" :component="BookmarkOutline" :size="26" class="pl-cover-empty" />
                </div>
                <n-input v-if="editing && editing.id === pl.id" v-model:value="editing.name" size="small" autofocus
                    class="pl-name-input" :input-props="{ 'aria-label': '收藏夹名称' }"
                    @keyup.enter="commitEdit(pl.id)" @keyup.esc="editing = null" @click.stop
                    @blur="commitEdit(pl.id)" />
                <div v-else class="pl-name" :title="pl.name">{{ pl.name }}</div>
                <div class="pl-count">{{ pl.count }} 个条目<span v-if="pl.system" class="pl-sys">默认</span></div>
            </div>
            <!-- 末位：新建。点它 = **原地**变成输入框，回车即建（不弹 dialog）。
                 ⚠️ 输入框必须长在这张卡里：以前只在 `v-for` 的已有清单上渲染
                 （`editing.id === pl.id`），而新建的 id 是 `'new'` —— 永远匹配不到，
                 点了什么都没发生（2026-10-21 主人报的"新建没反应"）。 -->
            <div class="pl-card pl-card-new" role="button" tabindex="0" aria-label="新建收藏夹"
                @click="startCreate" @keydown.enter.self="startCreate" @keydown.space.self.prevent="startCreate">
                <div class="pl-cover pl-cover-new">
                    <n-icon :component="AddOutline" :size="24" />
                </div>
                <n-input v-if="editing && editing.id === 'new'" v-model:value="editing.name" size="small" autofocus
                    class="pl-name-input" placeholder="名称" :input-props="{ 'aria-label': '新收藏夹名称' }"
                    @keyup.enter="commitEdit('new')" @keyup.esc="editing = null"
                    @click.stop @blur="commitEdit('new')" />
                <template v-else>
                    <div class="pl-name">新建收藏夹</div>
                    <div class="pl-count">收集一类文件</div>
                </template>
            </div>
            <EmptyState
                v-if="!index.playlists.length && !editing"
                variant="inline"
                class="pl-empty"
                title="还没有收藏夹 —— 点上方卡片或顶栏「新建收藏夹」开始"
            />
        </div>

        <!-- 右键菜单：与主网格**同一套**（手动定位 + 纵向 Apple 式 + 同一份浮层壳）。
             ⚠️ 内容根必须是 `.ctx-menu`：壳材质、内衬 2px、行高 26 全由那一份规则给；
                自己再写一套 `.pl-menu-*` 就是又一份会漂的实现。 -->
        <PointMenu :show="menu.visible" :x="menu.x" :y="menu.y" variant="menu" @close="closeMenu">
            <div ref="plMenuBox" class="ctx-menu" tabindex="-1" @mouseover="onMenuHover" @keydown.stop="onMenuKeydown">
                <button type="button" class="ctx-item" @click="startRename">
                    <n-icon :size="16" :component="CreateOutline" />
                    <span class="ctx-label">重命名</span>
                </button>
                <button type="button" class="ctx-item" @click="confirmDelete">
                    <n-icon :size="16" :component="TrashOutline" />
                    <span class="ctx-label">删除…</span>
                </button>
            </div>
        </PointMenu>
    </div>
</template>

<script setup lang="ts">
import { computed, onActivated, onMounted, ref, watch } from 'vue';
import { NButton, NIcon, NInput } from 'naive-ui';
import { useRouter } from 'vue-router';
import { AddOutline, BookmarkOutline, CreateOutline, TrashOutline } from '@vicons/ionicons5';
import EmptyState from '@/components/EmptyState.vue';
import PointMenu from '@/components/PointMenu/index.vue';
import { thumbUrl } from '@/utils/thumb';
import useNotify from '@/hooks/useNotify';
import useMenuCursor from '@/hooks/useMenuCursor';
import useConfirm from '@/hooks/useConfirm';
import '@/views/FileFinder/ctx-menu.css';
import {
    createPlaylist, deletePlaylist, playlistIndex, refreshIndex, renamePlaylist,
} from '@/views/FileFinder/playlist';
import { openInFiles } from '@/views/FileFinder/target';
import { useShellHeader, SHELL_HEADER_SLOTS } from '@/views/Shell/useShellHeader';
import { useGlobalHistory } from '@/views/Shell/useGlobalHistory';

const router = useRouter();
const notify = useNotify();

const index = playlistIndex();
const dialog = useConfirm();

const { isOwner, registerHeader } = useShellHeader();
const globalHistory = useGlobalHistory();
const isHeaderOwner = isOwner('playlists');
registerHeader('playlists', {
    title: '收藏',
    // 统计里含默认「收藏」那张卡，别把总数说成"N 个收藏夹"
    subtitle: computed(() => {
        const custom = index.playlists.filter(pl => !pl.system).length;
        return `${custom ? `收藏与 ${custom} 个收藏夹` : '收藏'} · 点卡片进入`;
    }),
});

/** 行内编辑：id = 'new' 表示新建，否则是清单 id */
const editing = ref<{ id: string; name: string } | null>(null);
const menu = ref<{ visible: boolean; x: number; y: number; id: string; name: string; count: number }>(
    { visible: false, x: 0, y: 0, id: '', name: '', count: 0 },
);

// 索引还没取过（冷启动第一次进这页）就取一次 —— 之后共享模块级状态，不再重复取。
// ⚠️ 首次挂载与"从别的页切回来"各调一次：`index.loaded` 是幂等闸门。
const ensureIndex = () => {
    globalHistory.markShown('playlists');
    if (!index.loaded) void refreshIndex().catch(() => undefined);
};
onMounted(ensureIndex);
onActivated(ensureIndex);

let openLockUntil = 0;
const open = (pl: { id: string; name: string }) => {
    if (editing.value) return;    // 正在改名/新建时不触发进入
    const now = performance.now();
    if (now < openLockUntil) return;
    openLockUntil = now + 1000;
    // 详情是**文件页里的一种屏**（主网格 + 面包屑 + 返回），所以跳回文件页再开；
    // 带上 `fromRoute` ⇒ 文件页会建一条跨页回退边，顶栏 `[←]` 能一步退回本页。
    openInFiles({ kind: 'playlist', id: pl.id, name: pl.name, fromRoute: 'playlists' });
    void router.push('/');
};

// ── 右键菜单 ────────────────────────────────────────────────────────────────
const openMenuAt = (pl: { id: string; name: string; system: boolean; count: number }, x: number, y: number) => {
    if (pl.system) return;        // 默认清单不可删不可改，不出菜单（通过才改）
    menu.value = { visible: true, x, y, id: pl.id, name: pl.name, count: pl.count };
};
const openMenu = (e: MouseEvent, pl: { id: string; name: string; system: boolean; count: number }) => {
    openMenuAt(pl, e.clientX, e.clientY);
};
/** 键盘等价入口：ContextMenu 键 / Shift+F10 在卡片下方打开同一份右键菜单 */
const onCardKeydown = (e: KeyboardEvent, pl: { id: string; name: string; system: boolean; count: number }) => {
    if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return;
    e.preventDefault();
    e.stopPropagation();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    openMenuAt(pl, Math.round(r.left + 16), Math.round(r.bottom));
};
const closeMenu = () => {
    if (!menu.value.visible) return;
    menu.value.visible = false;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest('.ff-point-menu')) active.blur();
};

/** 键盘光标与移动音效：行为本体在 `hooks/useMenuCursor.ts`（与主网格、首页盘菜单同一份） */
const plMenuBox = ref<HTMLDivElement | null>(null);
const menuCursor = useMenuCursor({ container: plMenuBox, onEscape: closeMenu });
const onMenuHover = menuCursor.onHover;
const onMenuKeydown = menuCursor.onKeydown;
watch(
    () => menu.value.visible,
    (open) => {
        if (!open) return;
        menuCursor.reset();
        plMenuBox.value?.focus({ preventScroll: true });
    },
    { flush: 'post' },
);

const startRename = () => {
    const m = menu.value;
    closeMenu();
    editing.value = { id: m.id, name: m.name };
};

const confirmDelete = () => {
    const m = menu.value;
    closeMenu();
    dialog.warning({
        title: '删除这个收藏夹？',
        content: `「${m.name}」里的 ${m.count} 个条目会一起移除（硬盘上的文件不动）`,
        positiveText: '删除',
        negativeText: '取消',
        onPositiveClick: async () => {
            try {
                await deletePlaylist(m.id);
            } catch (e) {
                notify('error', '收藏夹操作失败', String(e));
            }
        },
    });
};

// ── 行内编辑（新建 / 重命名共用） ───────────────────────────────────────────
const startCreate = () => {
    if (editing.value?.id === 'new') return;   // 已经在输入了，别把用户刚打的字清掉
    editing.value = { id: 'new', name: '' };
};

/**
 * 提交行内编辑。
 * ⚠️ 必须带 `id`：失焦与回车都可能来自**上一张卡**（点了「新建」后旧输入框被卸载时会补一次 blur）
 * ⇒ 只按"当前 editing"判断，会把刚打开的新建输入框当场关掉。id 对不上就什么都不做。
 */
const commitEdit = async (id: string) => {
    const ed = editing.value;
    if (!ed || ed.id !== id) return;
    editing.value = null;
    const name = ed.name.trim();
    if (!name) return;
    try {
        if (ed.id === 'new') await createPlaylist(name);
        else await renamePlaylist(ed.id, name);
    } catch (e) {
        notify('error', '收藏夹操作失败', String(e));
    }
};
</script>

<style lang="less" scoped>
/* 页容器：整页自己滚（清单多起来不用把布局撑破）。
   顶部只留 16px：页头已在全局顶栏里，再压一层标题就会顶栏与标题叠两行。 */
.page {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    padding: var(--ff-sp-4) var(--ff-content-inset) var(--ff-sp-6);
    box-sizing: border-box;
}

.pl-shelf {
    /* 收在 1200px：再多列也保持"卡片"而不是"色板"。 */
    max-width: 1200px;
    padding: 2px 2px 20px;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(164px, 1fr));
    gap: 20px 16px;
    align-content: start;
}

/*
 * 卡片：面板卡（2026-11-09 主人拍板：面板卡 + 1:1，四方案对比 demo 已删，决策记录见
 * .workbuddy/memory/2026-11-09.md）。panel 底 + 封面内衬（Finder/照片 App 那套）。
 * 边界规则随主题自动切换：浅色靠 1px 描边（--ff-card-outline）定界；深色描边为
 * transparent、靠 panel/canvas 明度差分区 —— 描边 token 两条分支已在 tokens.css 定死。
 * 同心圆角：外 12 = r-card+2，内 6 = r-pill = 外 − 内衬 6px，转折处不出尖角。
 */
.pl-card {
    display: flex;
    flex-direction: column;
    min-width: 0;
    padding: 6px;
    background: var(--ff-panel);
    border: 1px solid var(--ff-card-outline);
    border-radius: calc(var(--ff-r-card) + 2px);
    cursor: pointer;
    transition: box-shadow .18s ease;

    &:focus-visible {
        outline: 2px solid var(--ff-focus-ring);
        outline-offset: 2px;
    }

    &:hover {
        /* 抬升阴影走 token：深色大而虚，浅色小而淡（浅底上的深投影会变成脏灰） */
        box-shadow: var(--ff-shadow-lift);
    }

    &:hover .pl-name {
        color: var(--ff-highlight);
    }
}

.pl-cover {
    position: relative;
    aspect-ratio: 1 / 1;
    display: grid;
    gap: 2px;
    border-radius: var(--ff-r-pill);
    overflow: hidden;
    background: var(--ff-raised);

    img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
    }
}

/* 拼格按张数换版式 —— 张数不足时不留白格（1 张铺满 / 2 张并排 / 3 张左大右二 / 4 张田字） */
.pl-cover.c1 { grid-template-columns: 1fr; }
.pl-cover.c2 { grid-template-columns: 1fr 1fr; }
.pl-cover.c3 {
    grid-template-columns: 2fr 1fr;
    grid-template-rows: 1fr 1fr;
    img:first-child { grid-row: span 2; }
}
.pl-cover.c4 {
    grid-template-columns: 1fr 1fr;
    grid-template-rows: 1fr 1fr;
}

/* 空收藏夹：一块安静的底板 + 淡图标。
   ⚠️ **不用虚线** —— 虚线是"可新建"的语义，两个都画成虚线，用户分不清
   "这是个空夹子"和"这里能新建"。 */
.pl-cover.c0 {
    background: var(--ff-raised);
    border: 0;
}

.pl-cover-empty,
.pl-cover-new {
    :deep(.n-icon) {
        position: absolute;
        inset: 0;
        margin: auto;
        color: var(--ff-text-2);
    }
}

.pl-cover-empty {
    opacity: .55;
}

/* 新建：单层幽灵虚线卡，去掉外层实体底色，悬停微亮并切高亮框 */
.pl-card-new {
    background: transparent;
    border: 1.5px dashed var(--ff-line-strong);
    box-shadow: none;
    transition: border-color var(--ff-dur-hover) ease, background-color var(--ff-dur-hover) ease;

    &:hover {
        background: var(--ff-ctl-hover);
        border-color: var(--ff-highlight);
        box-shadow: none;
    }
}

.pl-card-new .pl-cover-new {
    background: transparent;
    border: 0;

    :deep(.n-icon) {
        opacity: .7;
    }
}

.pl-card-new:hover .pl-name {
    color: var(--ff-highlight);
}

.pl-name {
    margin-top: 8px;
    font-size: var(--ff-fs-body);
    font-weight: 500;
    line-height: 20px;
    color: var(--ff-text-1);
    transition: color .15s ease;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.pl-name-input {
    width: 100%;
    margin-top: 8px;
}

.pl-count {
    margin-top: 2px;
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
    display: flex;
    align-items: center;
    gap: 6px;
}

.pl-sys {
    font-size: var(--ff-fs-eyebrow);
    line-height: 16px;
    padding: 0 6px;
    border-radius: var(--ff-r-pill);
    background: var(--ff-raised);
    color: var(--ff-text-2);
}

/* 空态：这里只管位置与留白，字号与淡度归 `EmptyState.variant="inline"`。 */
.pl-empty {
    grid-column: 1 / -1;
    padding: 24px 0;
}
</style>
