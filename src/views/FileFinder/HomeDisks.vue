<template>
    <!--
        主界面首页（空白区）——「此电脑」式盘列表。

        业主 2026-11-11 的原话：主界面没加载缓存 / 没打开文件夹时是一片空白，
        每次都要先去点缓存记录或者打开文件夹。这里把那一步省掉：
        **点一块盘 = 直接进它缓存记录里最上层的那一屏**（子层不进候选，见服务端 `diskTops`）。

        ⚠️ 这是**首页**，不是内容网格。两个东西绝对不能混：
           ① 类名不要用 `.image-box-item` —— 那是内容网格的卡片，
              `useGridCursor` 会按它的 `offsetTop` 分行、把盘卡片当成"可选择条目"；
           ② 右键：首页没有"当前这一层"，空白右键（补封面 / 补全这一片 …）在这里全是空的
              ⇒ 根节点直接把 contextmenu 吞掉，别让它冒泡到 `.image-box`。
    -->
    <div class="home-disks" @contextmenu.prevent.stop @click="onBlankClick">
        <div class="hd-grid" ref="gridEl">
            <button v-for="(d, i) in disks" :key="d.key" type="button" class="hd-card"
                :class="{ 'is-off': !d.online, 'has-multi': d.tops.length > 1, 'is-selected': selectedKey === d.key }"
                :disabled="!d.tops.length"
                :tabindex="i === focusIdx ? 0 : -1"
                :aria-label="ariaOf(d)" v-tip="d.label || !d.online ? `序列号 ${d.serial}` : ''"
                @focus="onCardFocus(i)"
                @click="onCardClick($event, d)"
                @dblclick="onCardDblClick($event, d)"
                @contextmenu.prevent.stop="onCardContextMenu($event, d)"
                @keydown="onCardKeydown($event, d)">
                <img class="hd-icon" :src="diskIcon" alt="" draggable="false" />
                <span class="hd-text">
                    <!-- 状态点 + 名字同一行：**在线绿 / 离线灰**，与缓存记录页那排盘 chip 同一个语言。
                         第 1 颗点比"整张卡变灰"安静得多 —— 盘不在是当下的物理状态，
                         不是"这块内容不可用"（业主 2026-11-11：「不需要搞得像 disabled」）。 -->
                    <span class="hd-name">
                        <i class="hd-dot" :class="{ 'is-off': !d.online }" aria-hidden="true"></i>
                        <span class="hd-name-text">{{ d.name }}</span>
                    </span>
                    <span class="hd-meta">{{ d.folders }} 个目录 · {{ d.entries }} 条目</span>
                    <!-- 第三行由数据层拼好（在线=上次扫描 / 离线=上次插入），模板里不再分支 -->
                    <span v-if="d.timeLine" class="hd-meta hd-time">{{ d.timeLine }}</span>
                </span>
                <!-- 多个顶层 = 折角提示；点击折角可直接展开菜单，双击整卡同样可展开 -->
                <span v-if="d.tops.length > 1" class="hd-caret-btn" v-tip="{ text: '选择顶层目录' }"
                    @click.stop="onCaretClick($event, d)" @dblclick.stop>
                    <n-icon class="hd-caret" :size="14" :component="ChevronDownOutline" />
                </span>
            </button>
        </div>
    </div>

    <!-- 一块盘有**多个**顶层缓存目录时弹这个（业主 2026-11-11 裁决：不替他猜）。
         形制照「一个封面下有几个文件」那一层（Apple 纵向菜单、走 `ctx-menu.css`）——
         同一个界面里两套浮层语言只会让人多学一遍。 -->
    <n-popover :show="menu.visible" :x="menu.x" :y="menu.y" trigger="manual" placement="bottom-start"
        :show-arrow="false" @clickoutside="onOutside">
        <div class="ctx-menu" :class="{ 'ctx-menu--tops': menu.mode === 'tops' }" tabindex="-1" ref="menuBox" @keydown.stop="onMenuKeydown">
            <template v-if="menu.mode === 'tops'">
                <button v-for="(t, i) in menu.tops" :key="t.relPath || '__root__'" type="button" class="ctx-item"
                    :class="{ 'is-cursor': cursorOn && i === cursor }"
                    @mouseenter="hoverItem(i)" @click="pick(t)">
                    <n-icon :size="16" :component="FolderOutline" />
                    <span class="ctx-label">{{ t.relPath || '盘根' }}</span>
                    <span class="ctx-count">{{ t.count }}</span>
                </button>
            </template>
            <template v-else>
                <button v-for="(item, i) in ctxItems" :key="item.key" type="button" class="ctx-item"
                    :class="{ 'is-cursor': cursorOn && i === cursor }" :disabled="item.disabled"
                    @mouseenter="hoverItem(i)" @click="onCtxAction(item.key)">
                    <n-icon :size="16" :component="item.icon" />
                    <span class="ctx-label">{{ item.label }}</span>
                </button>
            </template>
        </div>
    </n-popover>

    <n-modal v-model:show="aliasModal.visible" preset="card" :title="aliasModal.disk?.label ? '修改硬盘别名' : '设置硬盘别名'"
        :bordered="false" class="hd-alias-modal" style="width: 360px">
        <div class="hd-alias-body">
            <div class="hd-alias-meta">
                <span>{{ aliasModal.disk?.online && aliasModal.disk?.drive ? `当前盘符 ${aliasModal.disk.drive}:` : '当前离线' }}</span>
                <span>序列号 {{ aliasModal.disk?.serial }}</span>
            </div>
            <n-input ref="aliasInputEl" v-model:value="aliasModal.draft" placeholder="输入硬盘别名（留空则恢复默认）"
                :maxlength="40" clearable @keydown.enter.prevent="saveAlias" />
        </div>
        <template #footer>
            <div class="hd-alias-footer">
                <n-button v-if="aliasModal.disk?.label" size="small" tertiary :disabled="aliasModal.saving"
                    @click="clearAlias">清空别名</n-button>
                <div class="hd-alias-spacer" />
                <n-button size="small" :disabled="aliasModal.saving" @click="aliasModal.visible = false">取消</n-button>
                <n-button size="small" type="primary" :loading="aliasModal.saving" @click="saveAlias">保存</n-button>
            </div>
        </template>
    </n-modal>
</template>

<script setup lang="ts">
/**
 * 首页盘列表（纯展示 + 本地浮层状态）。
 *
 * 数据由 `useHomeDisks` 取好之后通过 `disks` 传进来 —— 这个组件**不发请求**，
 * 它只负责"长什么样、点了去哪"。这样首页刷新时机（挂载 / 插拔盘 / 回到首页）
 * 只在页面里有一处决定，组件不需要知道。
 */
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch, type Component } from 'vue';
import { NButton, NIcon, NInput, NModal, NPopover } from 'naive-ui';
import { ChevronDownOutline, CloseCircleOutline, CreateOutline, FolderOpenOutline, FolderOutline } from '@vicons/ionicons5';
import useNotify from '@/hooks/useNotify';
import { isGridKeyBlocked } from '@/utils';
import { bindScrollDismiss } from '@/utils/dismissOnScroll';
import { setDiskLabel } from '@/api/disks';
import diskIcon from '@/assets/disk-hdd.svg';
import type { DiskTop, HomeDisk } from './useHomeDisks';
// 浮层内容被 n-popover teleport 到 body，scoped 够不到 ⇒ 复用右键菜单那份非 scoped 样式
import './ctx-menu.css';

const props = defineProps<{ disks: HomeDisk[] }>();
const emit = defineEmits<{
    (e: 'open', path: string): void;
    (e: 'renamed'): void;
}>();
const notify = useNotify();

const ariaOf = (d: HomeDisk) =>
    `${d.name}：${d.folders} 个缓存目录、${d.entries} 个条目${d.online ? '' : '（这块盘未插入）'}`;

const selectedKey = ref<string | null>(null);

/* ── 键盘：方向键在盘之间移动（2026-11-14 业主："首页不该用 tab 切换，应该用方向键"） ──
 *
 * 做法是 WAI-ARIA 的 **roving tabindex**：同一时刻只有一张卡 `tabindex=0`，其余 `-1`。
 *   · Tab  = **进入 / 离开**这一组盘（一次落点到"当前那块"，再按就出去）；
 *   · 方向键 = 组内换人；
 *   · Enter = 打开。
 * 原来每张卡都是可 Tab 的按钮 ⇒ 5 块盘得按 5 次 Tab 才能穿过去，而且 Tab 是"逐元素"
 * 不是"逐组" —— 资源管理器 / Finder / 任何 grid 控件都不这么做。
 *
 * ⚠️ 焦点即选中：`@focus` 同时写 `selectedKey`，只有这样"Tab 进来时"和"方向键移动后"
 *    看到的才是同一个高亮（Windows 的单选列表就是这个语义）。 */
const focusIdx = ref(0);
const gridEl = ref<HTMLDivElement | null>(null);

/**
 * 列数：`auto-fill` 算出来的实际列数**只能量**（窗口一宽一窄它就变），
 * 所以 ↑↓ 一次跨"一行的格数"，而不是跨 1 格。
 */
const colCount = () => {
    const el = gridEl.value;
    if (!el) return 1;
    const tpl = getComputedStyle(el).gridTemplateColumns;
    return tpl.split(/\s+/).filter(Boolean).length || 1;
};

/** 移动焦点。`from` 由按键那一张卡算出来，不读 `focusIdx` —— 少一层时序依赖 */
const moveFocus = (from: number, delta: number) => {
    const list = props.disks;
    const n = list.length;
    if (!n || !delta) return;
    const dir = Math.sign(delta);
    // 跳过不可用的卡：`disabled` 的 button 上 `focus()` 是**无效**的，
    // 落过去等于焦点凭空消失（比"跳过"难排查得多）
    let i = from + delta;
    while (i >= 0 && i < n && !list[i].tops.length) i += dir;
    if (i < 0 || i >= n) return;        // 到头就停，不环绕（与盘菜单同一条纪律）
    focusIdx.value = i;
    selectedKey.value = list[i].key;
    void nextTick(() => (gridEl.value?.children[i] as HTMLElement | undefined)?.focus());
};

const onCardFocus = (i: number) => {
    focusIdx.value = i;
    selectedKey.value = props.disks[i]?.key ?? null;
};

/**
 * 初始落点：指向**第一张可用的卡**。
 * 不做的话，若第 0 张恰好没有缓存记录（disabled），它的 `tabindex=0` 是无效的
 * ⇒ 整个盘列表在 Tab 序列里消失。
 */
watch(
    () => props.disks,
    (list) => {
        if (!list.length) return;
        if (list[focusIdx.value]?.tops.length) return;
        const i = list.findIndex((d) => d.tops.length);
        focusIdx.value = i < 0 ? 0 : i;
    },
    { immediate: true },
);

type MenuAction = 'open' | 'rename' | 'clear';
interface CtxMenuItem {
    key: MenuAction;
    label: string;
    icon: Component;
    disabled?: boolean;
}

const menu = ref<{
    visible: boolean;
    mode: 'tops' | 'ctx';
    x: number;
    y: number;
    tops: DiskTop[];
    disk: HomeDisk | null;
    key: string;
}>({
    visible: false, mode: 'tops', x: 0, y: 0, tops: [], disk: null, key: '',
});

const ctxItems = computed<CtxMenuItem[]>(() => {
    const d = menu.value.disk;
    if (!d) return [];
    const items: CtxMenuItem[] = [
        { key: 'open', label: '打开', icon: FolderOpenOutline, disabled: !d.tops.length },
        { key: 'rename', label: d.label ? '修改别名' : '设置别名', icon: CreateOutline },
    ];
    if (d.label) {
        items.push({ key: 'clear', label: '清空别名', icon: CloseCircleOutline });
    }
    return items;
});

const aliasModal = ref<{ visible: boolean; disk: HomeDisk | null; draft: string; saving: boolean }>({
    visible: false, disk: null, draft: '', saving: false,
});
const aliasInputEl = ref<{ focus?: () => void } | null>(null);
const cursor = ref(0);
/**
 * 高亮**只在实际交互之后出现**（业主 2026-11-11：浅色下这层的配色不对，参考右键菜单）。
 *
 * 右键菜单打开时**任何一行都不高亮**，而这一层原来一打开就把第 0 行涂上
 * `--ff-menu-hover` —— 浅色下那是 14% 黑压出来的**深灰块**，压在灰面上像"这项已被选中"，
 * 与右键菜单的观感差着一档。现在：鼠标移入 / 按方向键才亮，打开时干干净净。
 * `cursor` 仍从 0 起，所以**回车**照样能直接开第一项（看不见但可预期）。
 */
const cursorOn = ref(false);
const hoverItem = (i: number) => {
    cursor.value = i;
    cursorOn.value = true;
};
const menuBox = ref<HTMLDivElement | null>(null);

const closeMenu = () => {
    menu.value.visible = false;
    // ⚠️ 焦点必须还给 body：留在一个已隐藏的节点上时，`activeElement` 既不是 body
    // 也不是可见元素 ⇒ 网格方向键会被 `isGridKeyBlocked` 静默挡死（fileList 那层踩过）。
    (document.activeElement as HTMLElement | null)?.blur?.();
};

/**
 * 菜单打开期间：**任何滚动都收起它**。判据与右键菜单、多文件弹层共用 `utils/dismissOnScroll.ts`。
 * ⚠️ 下面那个 `clampIntoViewport` 只在打开那一帧把弹层平移回视口，滚轮一动卡片就跑了，
 *    而它仍然钉在旧坐标上。
 */
let unbindScroll: (() => void) | null = null;
watch(
    () => menu.value.visible,
    (open) => {
        if (open && !unbindScroll) {
            unbindScroll = bindScrollDismiss({
                inside: '.ctx-menu',
                active: () => menu.value.visible,
                close: closeMenu,
            });
        } else if (!open && unbindScroll) {
            unbindScroll();
            unbindScroll = null;
        }
    },
);
onBeforeUnmount(() => {
    unbindScroll?.();
    unbindScroll = null;
});

/**
 * 卡片数据一换就收起浮层。
 *
 * `menu.tops` 是**打开那一刻的切片**（见 `openMenu`），数据换了它不会跟着换 ——
 * 留着就是一列过期条目，点下去还会去打开一个已经不存在的目录。
 * 首页现在 F5 / 退回首页都会重取（见 index.vue 的 `atHome` watch），这条必须跟上。
 * ⚠️ 必须写在 `menu` / `closeMenu` 之后：上面那个 `immediate` 的 watch 在 setup 期就跑，
 *    挪到前面会撞上 TDZ（`menu` 还没初始化）。
 */
watch(() => props.disks, () => {
    if (menu.value.visible) closeMenu();
});

/**
 * 把弹层收进视口。
 * `:x/:y` 是**固定坐标**，manual 定位下 naive 不做翻转 ⇒ 靠窗口底部的那张卡
 * 从指针位置往下展开会顶出视口，最后一项被截掉。
 * ⚠️ 必须等 naive 自己写完定位再量（rAF 落在同一帧绘制前），所以不用 nextTick 代替。
 */
const clampIntoViewport = () => {
    const box = menuBox.value;
    if (!box) return;
    const r = box.getBoundingClientRect();
    const GAP = 8;
    const dy = r.bottom - (window.innerHeight - GAP);
    const dx = r.right - (window.innerWidth - GAP);
    const dTop = GAP - r.top;
    if (dy > 0) menu.value.y = Math.max(GAP, menu.value.y - dy);
    else if (dTop > 0) menu.value.y += dTop;
    if (dx > 0) menu.value.x = Math.max(GAP, menu.value.x - dx);
};

const openMenu = (e: MouseEvent | KeyboardEvent, d: HomeDisk, mode: 'tops' | 'ctx' = 'tops') => {
    /**
     * 键盘触发的 click（Tab 到卡片后按回车/空格）或 keydown **没有指针坐标**：`clientX/Y` 都是 0，
     * 菜单会跑到窗口左上角（clamp 之后是 8,8）。
     * 改用卡片本身的矩形做锚点（贴着它下沿展开）。
     */
    const cardEl = (e.target as HTMLElement | null)?.closest<HTMLElement>('.hd-card')
        ?? (e.currentTarget as HTMLElement | null);
    const rect = cardEl?.getBoundingClientRect?.();
    const isMouse = 'clientX' in e && typeof (e as MouseEvent).clientX === 'number'
        && ('detail' in e ? (e as MouseEvent).detail > 0 : true);
    const useRect = mode === 'tops' && !isMouse && !!rect;
    const me = e as MouseEvent;

    menu.value = {
        visible: true,
        mode,
        x: useRect ? Math.round(rect!.left) : (me.clientX || Math.round(rect?.left ?? 0)),
        y: useRect ? Math.round(rect!.bottom + 4) : (me.clientY || Math.round(rect?.bottom ?? 0) + 4),
        tops: d.tops,
        disk: d,
        key: d.key,
    };
    cursor.value = 0;
    cursorOn.value = false;          // 打开时不高亮任何一行（见 `cursorOn` 的注释）
    void nextTick(() => {
        menuBox.value?.focus();
        requestAnimationFrame(clampIntoViewport);
    });
};

const onCardContextMenu = (e: MouseEvent, d: HomeDisk) => {
    selectedKey.value = d.key;
    openMenu(e, d, 'ctx');
};

const openAliasModal = (d: HomeDisk) => {
    closeMenu();
    aliasModal.value = {
        visible: true,
        disk: d,
        draft: d.label,
        saving: false,
    };
    void nextTick(() => {
        aliasInputEl.value?.focus?.();
    });
};

const submitDiskLabel = async (d: HomeDisk, nextLabel: string) => {
    if (aliasModal.value.saving) return;
    aliasModal.value.saving = true;
    try {
        const clean = nextLabel.trim();
        await setDiskLabel(d.serial, clean);
        aliasModal.value.visible = false;
        notify('success', clean ? '已保存硬盘别名' : '已清空硬盘别名', clean ? `${d.serial} → ${clean}` : `序列号 ${d.serial}`);
        emit('renamed');
    } catch (err) {
        notify('error', '保存别名失败', String(err));
    } finally {
        aliasModal.value.saving = false;
    }
};

const saveAlias = () => {
    const d = aliasModal.value.disk;
    if (!d) return;
    void submitDiskLabel(d, aliasModal.value.draft);
};

const clearAlias = () => {
    const d = aliasModal.value.disk;
    if (!d) return;
    void submitDiskLabel(d, '');
};

const onCtxAction = (action: MenuAction) => {
    const d = menu.value.disk;
    if (!d) {
        closeMenu();
        return;
    }
    if (action === 'open') {
        closeMenu();
        if (d.tops.length === 1) {
            pick(d.tops[0]);
        } else if (d.tops.length > 1) {
            const cardEl = gridEl.value?.children[props.disks.findIndex(x => x.key === d.key)] as HTMLElement | undefined;
            const rect = cardEl?.getBoundingClientRect();
            menu.value = {
                visible: true,
                mode: 'tops',
                x: Math.round(rect?.left ?? menu.value.x),
                y: Math.round((rect?.bottom ?? menu.value.y) + 4),
                tops: d.tops,
                disk: d,
                key: d.key,
            };
            cursor.value = 0;
            cursorOn.value = false;
            void nextTick(() => {
                menuBox.value?.focus();
                requestAnimationFrame(clampIntoViewport);
            });
        }
        return;
    }
    if (action === 'rename') {
        openAliasModal(d);
        return;
    }
    if (action === 'clear') {
        closeMenu();
        void submitDiskLabel(d, '');
    }
};

const pick = (t: DiskTop) => {
    closeMenu();
    emit('open', t.path);
};

/** 打开一块盘：唯一顶层直接进；多顶层弹菜单选目录 */
const openDisk = (e: MouseEvent | KeyboardEvent, d: HomeDisk) => {
    if (!d.tops.length) return;
    if (d.tops.length === 1) {
        pick(d.tops[0]);
        return;
    }
    if (menu.value.visible && menu.value.key === d.key) {
        closeMenu();
        return;
    }
    openMenu(e, d);
};

/** 单击空白处：清掉选中态，收起菜单 */
const onBlankClick = (e: MouseEvent) => {
    const t = e.target as HTMLElement | null;
    if (!t?.closest('.hd-card')) {
        selectedKey.value = null;
        closeMenu();
    }
};

/**
 * 单击卡片：只选中、不高亮进入。
 * 遵循 Windows 资源管理器「此电脑」交互规范：单击选中，双击打开。
 */
const onCardClick = (e: MouseEvent, d: HomeDisk) => {
    selectedKey.value = d.key;
    // 键盘辅助驱动的 click（e.detail === 0）依然视为用户 Enter 打开
    if (e.detail === 0) {
        openDisk(e, d);
        return;
    }
    if (menu.value.visible && menu.value.key !== d.key) {
        closeMenu();
    }
};

/** 双击卡片：真正打开（唯一顶层直达，多顶层弹菜单） */
const onCardDblClick = (e: MouseEvent, d: HomeDisk) => {
    selectedKey.value = d.key;
    openDisk(e, d);
};

/**
 * 卡片上的键盘。方向键 = 组内换人（见 `moveFocus` 上方那段），Enter = 打开。
 *
 * ⚠️ 这里 `preventDefault` 是必须的：方向键在可聚焦元素上会触发**滚动**，
 *    不挡的话按 → 卡片没换、页面先横滚一下。
 */
const onCardKeydown = (e: KeyboardEvent, d: HomeDisk) => {
    const i = props.disks.findIndex((x) => x.key === d.key);
    if (i < 0) return;
    if (e.key === 'ArrowRight') {
        e.preventDefault();
        moveFocus(i, 1);
        return;
    }
    if (e.key === 'ArrowLeft') {
        e.preventDefault();
        moveFocus(i, -1);
        return;
    }
    if (e.key === 'ArrowDown') {
        e.preventDefault();
        moveFocus(i, colCount());
        return;
    }
    if (e.key === 'ArrowUp') {
        e.preventDefault();
        moveFocus(i, -colCount());
        return;
    }
    if (e.key === 'Enter') {
        e.preventDefault();
        selectedKey.value = d.key;
        openDisk(e, d);
    }
};

/* ── 不按 Tab 也能用方向键：焦点不在盘卡上时，按一下方向键直接「进组」 ──
 *
 * 业主 2026-11-26："我有时候不想用 Tab，能不能用方向键直接触发聚焦"。资源管理器就是这样：
 * 什么都不用点，按一下 ↓ 焦点就落到第一项。
 *
 * 三条判据全部复用既有实现，不新发明：
 *   · `isGridKeyBlocked`（utils）—— 输入框 / 下拉 / contenteditable 里方向键归它们自己；
 *     文件网格用的是**同一个函数**，"哪些键归列表"全站只有一处定义。
 *   · 事件必须落在 `body` 或盘卡区内 —— 顶栏 / 左轨 / 弹窗上按方向键归它们，
 *     被这里抢走会顺手 `preventDefault`，把人卡在原地。
 *   · 焦点已经在某张卡上 ⇒ **让位**给卡片自己的 `onCardKeydown`，否则一次按键跳两格。
 *
 * ⚠️ 第一下只「进组」不跨格（落在当前锚点，初始是第一张可用卡），再按才是移动。
 * ⚠️ `pageActive` 的存在原因同上页的 `onKeyup`：本组件在 KeepAlive 里，切到别的路由后
 *    window 上的监听仍然挂着 —— 不挡就会在清单页按 ↓ 去聚焦一张看不见的卡。
 */
const pageActive = ref(true);
onActivated(() => { pageActive.value = true; });
onDeactivated(() => { pageActive.value = false; });

const onWindowKeydown = (e: KeyboardEvent) => {
    if (!pageActive.value || menu.value.visible || aliasModal.value.visible) return;
    if (e.altKey || e.ctrlKey || e.metaKey) return;      // Alt+←/→ 是后退 / 前进
    if (isGridKeyBlocked(e)) return;
    const k = e.key;
    if (k !== 'ArrowUp' && k !== 'ArrowDown' && k !== 'ArrowLeft' && k !== 'ArrowRight') return;

    const t = e.target as HTMLElement | null;
    if (t && t !== document.body && !t.closest?.('.home-disks')) return;
    if ((document.activeElement as HTMLElement | null)?.closest?.('.hd-card')) return;

    const list = props.disks;
    const i = list[focusIdx.value]?.tops.length
        ? focusIdx.value
        : list.findIndex((d) => d.tops.length);          // 跳过没有缓存记录的卡
    if (i < 0) return;

    e.preventDefault();
    focusIdx.value = i;
    selectedKey.value = list[i].key;
    void nextTick(() => (gridEl.value?.children[i] as HTMLElement | undefined)?.focus());
};

onMounted(() => window.addEventListener('keydown', onWindowKeydown));
onBeforeUnmount(() => window.removeEventListener('keydown', onWindowKeydown));

/** 点击多顶层的折角按钮：直接展开/收起菜单 */
const onCaretClick = (e: MouseEvent, d: HomeDisk) => {
    selectedKey.value = d.key;
    if (!d.tops.length) return;
    if (menu.value.visible && menu.value.key === d.key) {
        closeMenu();
        return;
    }
    openMenu(e, d);
};

/**
 * 点外面收起菜单 —— 但**点卡片本身不算"外面"**：那张卡自己会 toggle（见 `onCardClick`）。
 * ⚠️ 少了这一条，capture 先关、click 又开，菜单永远关不掉。
 */
const onOutside = (e?: MouseEvent) => {
    const t = e?.target as HTMLElement | null;
    if (t?.closest?.('.hd-card')) return;
    closeMenu();
};

/**
 * 弹层内键盘。
 * 监听挂在容器上并 `.stop`（不进 window），焦点又在这一层里 ⇒ 与网格的方向键不打架。
 * ⚠️ 四个方向都收：这一层是纵向的，但用户手上的肌肉记忆来自网格（←→），
 *    只收 ↑↓ 等于让他在最熟的方向上按不动（fileList 那层同一条裁决）。
 * ⚠️ 到头不环绕 —— 这是"选哪个目录"的短列表，环绕会点错。
 */
const onMenuKeydown = (e: KeyboardEvent) => {
    const n = menu.value.mode === 'tops' ? menu.value.tops.length : ctxItems.value.length;
    if (!n) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
        e.preventDefault();
        cursor.value = Math.min(cursor.value + 1, n - 1);
        cursorOn.value = true;
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
        e.preventDefault();
        cursor.value = Math.max(cursor.value - 1, 0);
        cursorOn.value = true;
    } else if (e.key === 'Enter') {
        // 长按回车会连开同一个目录（fileList 那边实测 1 秒 33 次）
        if (e.repeat) return;
        if (menu.value.mode === 'tops') {
            const t = menu.value.tops[cursor.value];
            if (t) pick(t);
        } else {
            const item = ctxItems.value[cursor.value];
            if (item && !item.disabled) onCtxAction(item.key);
        }
        e.preventDefault();
    } else if (e.key === 'Escape') {
        closeMenu();
        e.preventDefault();
    }
};
</script>

<style scoped>
/* 首页根节点：父级 `.image-box` 是 grid（列数 = 密度档），这里必须跨满整行。
   ⚠️ 不设 `min-height`：首页是**内容**不是空态，居中留白会把盘推到屏幕中间。 */
.home-disks {
    grid-column: 1 / -1;
    width: 100%;
    padding-top: 2px;
}

.hd-grid {
    display: grid;
    /**
     * 卡宽 228 起；再窄「218 个目录 · 1471 条目」就要折行，两行 meta 会把卡片拉高、
     * 和旁边不等高 —— 探针量过的观感下限。
     *
     * ⚠️ 外层**不许**再设 `max-width`（2026-11-11 业主：「有空间为什么不用？应该和
     * 文件管理器一样吧」）。第一版给了个 1080px 上限，窗口一宽右边就空一大块 ——
     * 那不是"克制的留白"，那是没排满。资源管理器也是把内容铺满可视区，
     * 列数随宽度涨：`auto-fill` + `1fr` 自己就会算，不需要任何上限值。
     */
    grid-template-columns: repeat(auto-fill, minmax(228px, 1fr));
    gap: 12px;
}

.hd-card {
    position: relative;
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 11px 13px;
    border: 1px solid var(--ff-line);
    border-radius: var(--ff-radius-card);
    /* 玻璃板（与设置页卡片同一份材质）：这里保留 CSS 边框、不叠加 --ff-glass-shadow，
       因为 hover/选中的边框颜色是语义态，换成内阴影就没地方放蓝框了。 */
    background: var(--ff-glass-bg);
    color: var(--ff-text-1);
    font: inherit;
    text-align: left;
    cursor: pointer;
    user-select: none;
    -webkit-user-select: none;
    /* 只动底/边色：位移/缩放会让一排卡片在悬停时互相推挤。
       ⚠️ **不能过渡背景**：CSS 渐变不可插值，写 `transition: background-image` 只会在
       时长中点硬切一下，比不过渡更难受；两端只差 7 级明度，硬切看不出来。 */
    transition: border-color var(--ff-dur-hover) linear;
}

.hd-card:hover {
    background: var(--ff-glass-hover-bg);
    border-color: var(--ff-line-strong);
}

.hd-card:active {
    background: var(--ff-glass-hi-bg);
}

/* 选中状态：模拟文件管理器中点击选中的视觉高亮。
   ⚠️ 高亮**叠在玻璃上**（两层 background-image），不是把玻璃换成一片纯蓝 ——
   否则选中的那张卡会凭空变成另一种材质，跟旁边没选中的不是一套。 */
.hd-card.is-selected {
    background-image:
        linear-gradient(var(--ff-highlight-weak), var(--ff-highlight-weak)),
        var(--ff-glass-bg);
    border-color: var(--ff-highlight-line);
}

.hd-card.is-selected:hover {
    background-image:
        linear-gradient(var(--ff-highlight-weak), var(--ff-highlight-weak)),
        var(--ff-glass-hover-bg);
    border-color: var(--ff-highlight);
}

.hd-card:focus-visible {
    outline: 2px solid var(--ff-line-strong);
    outline-offset: 2px;
}

.hd-card.is-selected:focus-visible {
    outline: 2px solid var(--ff-highlight);
    outline-offset: 2px;
}

.hd-card:disabled {
    cursor: default;
}

/* 离线盘：**不降级成 disabled**（业主 2026-11-11）。
   只做一件事 —— 图标去彩（灯灭）。卡片底色、描边、文字、悬停全部与在线相同：
   "这块盘此刻不在"是物理状态，不是"这块内容不可用"。
   ⚠️ 仍然**只给一枚图标资产** + 滤镜：两枚资产迟早画得不一样。 */
.hd-card.is-off .hd-icon {
    filter: grayscale(1);
}

/* 有折角的卡多留 17px 右边距：折角是绝对定位、不占位，不留出来它就会压在
   meta 行最后几个字上（"上次扫描 11-08" 的日期正好在那） */
.hd-card.has-multi {
    padding-right: 30px;
}

.hd-icon {
    flex: 0 0 auto;
    /* 44×33：比正文那一摞（≈45px）矮，所以**不会撑高卡片** ——
       但它决定了这张卡"像不像一块硬盘"，40px 时指示灯和凹槽都开始糊。
       宽高比必须跟 viewBox（48×36）一致，否则硬盘会被拉扁。 */
    width: 44px;
    height: 33px;
    /* 拟物图自带描边，别再加投影：卡片本身是平的，一个投影就把语言拆成两套 */
    display: block;
}

.hd-text {
    display: flex;
    flex-direction: column;
    min-width: 0;
    gap: 2px;
}

.hd-name {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    font-size: 13px;
    font-weight: 500;
    line-height: 1.3;
}

/* 盘符 / 序列号都可能很长：只截这一行，meta 行不动（所以省略号挂在文字那一段上，
   不能挂在这个 flex 容器上 —— 挂了连状态点一起截掉） */
.hd-name-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

/* 状态点 6px：够看清颜色，又不抢标题。`flex: 0 0 auto` 保证长盘名不会把它压扁。 */
.hd-dot {
    flex: 0 0 auto;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--ff-status-ok);
}

.hd-dot.is-off {
    /* 灰而不是空：离线也要看得出"这块盘有身份，只是没插" */
    background: var(--ff-text-2);
    opacity: 0.8;
}

.hd-meta {
    font-size: 12px;
    color: var(--ff-text-2);
    line-height: 1.35;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.hd-time {
    color: var(--ff-text-3);
}

/* 「点下去会弹菜单」的折角按钮。绝对定位在右下角，不挤占第三行文本宽度 */
.hd-caret-btn {
    position: absolute;
    right: 4px;
    bottom: 4px;
    width: 24px;
    height: 24px;
    display: flex;
    align-items: center;
    justify-content: center;
    border-radius: var(--ff-radius-ctl, 4px);
    color: var(--ff-text-3);
    cursor: pointer;
    transition: background-color var(--ff-dur-hover) linear, color var(--ff-dur-hover) linear;
}

.hd-caret-btn:hover {
    background: var(--ff-ctl-on);
    color: var(--ff-text-1);
}

.hd-caret {
    pointer-events: none;
}

.hd-alias-body {
    display: flex;
    flex-direction: column;
    gap: 10px;
}

.hd-alias-meta {
    display: flex;
    justify-content: space-between;
    font-size: 12px;
    color: var(--ff-text-2);
}

.hd-alias-footer {
    display: flex;
    align-items: center;
    gap: 8px;
}

.hd-alias-spacer {
    flex: 1;
}

</style>
