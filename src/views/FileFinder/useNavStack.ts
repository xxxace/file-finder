/**
 * 文件页导航适配器 —— 复用壳层全局历史引擎 `useGlobalHistory` 的 `'files'` 轨道。
 *
 * 保留 `NavEntry` / `HOME_PATH` / `homeEntry` 与 `useNavStack` 既有接口，
 * 使得页内下钻、后退/前进、`shown` 防覆盖守卫与跨页传送链共用同一份状态机。
 */
import { computed } from 'vue';
import type { OpenMode } from '../../../shared/contracts';
import {
    createGlobalHistory,
    useGlobalHistory,
    type GlobalHistory,
    type HistoryStepResult,
} from '@/views/Shell/useGlobalHistory';

/**
 * 一屏的历史条目。
 *
 * ⚠️ 这三样原来分散在**三个地方**：`openStack` 的元素（`name`/`mode`/`scrollY`）、
 * `searchStack` 数组（搜索词），以及"两个数组长度必须差 1"这个**没有任何类型约束的隐式不变量**。
 * 合并成一个对象之后，"索引对齐错"在结构上不可能发生。
 *
 * **位置不进这里** —— 面包屑由 `ancestorsOf(currentPath)` 现算（纯函数）。
 * 位置可推导、历史不可推导，两者共用一个数组时，逐层下钻看不出问题，
 * **一旦跳转就必然分叉**（详见 `docs/DESIGN-NAV-2026-09-30.md` §2）。
 */
export interface NavEntry {
    path: string;
    /**
     * 三层入口（选根 / 网格下钻 / 缓存跳转）**一律用 `'cover'`**。
     * 保留这个字段是为了不动 `fetchFolder` 的签名 —— 服务端的 `folder`（无封面收敛）模式
     * 是真实存在的能力，删它是删能力，不是删死代码。
     */
    mode: OpenMode;
    /** 坐在这一屏时搜索框里的词 —— 返回 / 前进时恢复 */
    searchText: string;
    /** 离开这一屏时的滚动位置 —— 返回 / 前进时恢复 */
    scrollY: number;
    /**
     * 离开这一屏时选择器停在哪一格（keyOf 值）—— 返回 / 前进时恢复。
     * ⚠️ 存 key 不存坐标：坐标随布局 / 列数变，存坐标得跟着窗口宽度同步（会漏）。
     * ⚠️ key 不在这一屏里 ⇒ cursorItem 为 undefined、不画高亮，
     * 下一次方向键自动重新激活 —— 这条派生链已经在了（`useVirtualGridCursor` 文件头）。
     */
    cursorKey: string;
    /**
     * 坐在这一屏时是不是「平铺」视图（摊平当前目录下所有作品）。
     *
     * ⚠️ 它和 `searchText` / `scrollY` / `cursorKey` 是同一类东西 —— **"这一屏的样子"**，
     * 必须跟着条目走。只放在页面的 `isFlatView` ref 里的话，任何"到别处再回来"都会被
     * 目标屏的状态覆盖：从收藏双击进来（清单屏不支持平铺 ⇒ `false`），再一层层退回去，
     * 原来那几屏全变成非平铺了。
     */
    flat?: boolean;
    /**
     * 清单屏标识（2026-10-21 收藏分类）。非空 = 这一屏是某个清单的详情。
     *
     * 为什么不复用 `mode`：`OpenMode` 是**服务端缓存模式**的枚举（'cover' | 'folder'），
     * 清单不是一种缓存模式，混进去会污染那个类型、也会让 `fetchFolder` 的签名说谎。
     * path 同时写成 `@pl:<id>` —— 两者**同进同退**：取数按 `pl` 分派，
     * 面包屑/返回只认 path（nav 栈里流动的只有 path 一个字符串的既有纪律不变）。
     */
    pl?: { id: string; name: string };
    /** 本次打开用户选择了"仅打开不缓存"；后退/前进回到该历史条目时沿用，避免重复弹窗。 */
    noSave?: boolean;
}

/** 离开一屏时要记下的几样 */
export type NavSnapshot = Pick<NavEntry, 'scrollY' | 'searchText' | 'cursorKey' | 'flat'>;

/**
 * 首页（空白区盘列表）在导航栈里的**哨兵地址**（2026-11-11 业主要求）。
 *
 * 为什么它必须是一条真正的导航条目、而不是"栈空"这个状态：
 * 业主原话「默认常驻空白首页在导航历史中，这样子我可以通过上一屏回到空白页」——
 * "回到首页"是一次**导航**，它必须和别的屏一样可后退/可前进。
 * 而原来 `index = -1 ⟺ 空数组` 这套模型里，"回到首页"只能 `reset()`：
 * 数组一清，前进方向就没了 ⇒ 从首页再点"前进"回不到刚才那一屏。
 * ⇒ 首页占 index 0，任何一屏的 `canBack` 天然为真，前进尾巴也还在。
 *
 * ⚠️ 它是**哨兵**，不是磁盘上的路径：取数、面包屑、扫描、刷新都要认这个前缀并让路
 *    （唯一分派点在 `useScreenData.loadScreen` 与页面里的 `atHome`）。
 * ⚠️ 前缀带 `@`：与真实盘符 / UNC / 只读锚点 `#` / 清单 `@pl:` 都不冲突。
 */
export const HOME_PATH = '@home';

/** 首页那一屏的导航条目。内容字段全空 —— 首页没有滚动位、没有选择器、没有过滤词 */
export const homeEntry = (): NavEntry => ({
    path: HOME_PATH, mode: 'cover', searchText: '', scrollY: 0, cursorKey: '',
});

export interface NavStackDeps {
    /**
     * 取"这一屏现在的样子"。
     *
     * ⚠️ **必须是函数**，不能传值：三样里的 `scrollY` 要读容器 DOM、另两样是页面的 ref，
     *    而本模块在页面里被创建的位置比那两个 ref 的声明**更靠前**（声明顺序由界面需要决定，
     *    不该为了导航模型去倒排）⇒ 传值会当场 TDZ。函数在"离开那一刻"才求值。
     */
    snapshot: () => NavSnapshot;
    history?: GlobalHistory;
}

function resolveHistory(explicit?: GlobalHistory): GlobalHistory {
    if (explicit) return explicit;
    try {
        return useGlobalHistory();
    } catch {
        return createGlobalHistory('files');
    }
}

export function useNavStack(deps: NavStackDeps) {
    const history = resolveHistory(deps.history);
    history.registerTrack('files', { snapshot: deps.snapshot });

    const current = computed<NavEntry | undefined>(() => {
        const t = history.currentOf('files');
        return t?.kind === 'files' ? t.payload : undefined;
    });
    const hasAny = computed(() => history.hasAny('files'));
    const canBack = computed(() => history.canBackOf('files'));
    const canForward = computed(() => history.canForwardOf('files'));

    const markShown = () => {
        history.markShown('files');
    };

    const push = (entry: NavEntry): NavEntry => {
        const stored = history.pushInPage('files', { kind: 'files', payload: entry });
        return stored.kind === 'files' ? stored.payload : entry;
    };

    const step = (delta: 1 | -1): HistoryStepResult | undefined => history.step(delta);

    const replaceCurrent = (patch: Partial<NavEntry>) => {
        history.replaceCurrent('files', patch);
    };

    const reset = () => {
        history.resetRoute('files');
    };

    const freeze = (patch?: Partial<NavSnapshot>) => {
        history.freezeSnapshot('files', patch);
    };

    const unfreeze = () => {
        history.unfreeze('files');
    };

    return {
        history,
        current,
        hasAny,
        canBack,
        canForward,
        push,
        step,
        replaceCurrent,
        reset,
        markShown,
        freeze,
        unfreeze,
    };
}
