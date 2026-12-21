/**
 * 某一屏的取数（目录 / 清单）—— **三个取数入口**与请求序号。
 *
 * 为什么收在一起：取数调用点原有 6 个（进入 / 返回 / 刷新 / apply 后 / 扫描收尾 / 换盘降级），
 * 每个都要判"这屏是目录还是清单" ⇒ 6 处分支，漏一处的症状是"面包屑已切、网格还是旧内容"。
 * 收到 `loadScreen` 这一个出口之后，第 7 个入口也忘不掉。
 *
 * ⚠️ 请求序号只在这里写：过期响应不许写 dataSource、也不许关 loading，
 *    否则最新那次还在飞、转圈却停了。页面读它只走 `getFetchSeq()`。
 * ⚠️ dataSource / searchText / loading / failKind 四个 ref 由页面持有（界面到处在读它们），
 *    这里只负责写 —— 单一写入点仍然是本模块。
 *    ⚠️ `searchText` 为什么也归这里写：它必须与 `dataSource` **同一拍**落地，见 `commit()`。
 */
import { useLoadingBar } from 'naive-ui';
import { getCurrentScope, onScopeDispose, toRaw } from 'vue';
import { ApiError } from '@/utils/request';
import { clearThumbReveal, expectThumbReveal } from '@/utils/thumbPipeline';
import { thumbUrl } from '@/utils/thumb';
import { fetchFolderThumbs, openFolder, revalidateFolder } from '@/api/browse';
import type { OverlayKind } from '@/components/Overlay/store';
import type { FolderThumbState, FolderThumbsResult, OpenMode, WiredFileInfo } from '../../../shared/contracts';
import { getPlaylistItems } from './playlist';
import type { PlaylistDetail } from './playlist';
import { HOME_PATH } from './useNavStack';

/** 与页面 `NavEntry` 同形（这里只读这四样，别把整个导航条目搬进来） */
export interface ScreenTarget {
    path: string;
    mode: OpenMode;
    pl?: { id: string };
    /** 这一屏自己的过滤词。**只在 `adoptSearch` 时被采用**（见 `ScreenLoadOpts`） */
    searchText?: string;
    /** 本次打开不写缓存（用户选择了仅打开不缓存） */
    noSave?: boolean;
}

/**
 * 换屏时"过滤词要变成什么"，连同"它此刻是什么"一起带上。
 *
 * `from` 是**发出这次换屏那一刻**输入框里的词：落地时要拿它确认用户在这段等待里
 * 没动过输入框 —— 视频抽帧时这段等待以秒计，他完全可能已经打了新词，那时的词
 * 是对着"他眼下看到的旧屏"打的，我们没有理由把它吞掉。
 */
interface SearchAdopt { from: string; to: string }

/** `fetchFolder` 的附加开关（原来第 3、4 个是位置参数；再加一个就没人读得懂调用了） */
export interface FetchOpts {
    /** 真去读盘、不用缓存（F5） */
    noCache?: boolean;
    /** 仅读盘渲染、不写入 NeDB 缓存（首次打开未缓存目录且用户选择不缓存） */
    noSave?: boolean;
    /** F5 刷新专用：仅当该目录原本已缓存时才更新缓存，未缓存目录刷新不偷偷建缓存 */
    saveIfCached?: boolean;
    /** Flat 平铺视图 */
    flat?: boolean;
    /** 换屏：过滤词与列表**同一拍**换掉。不传 = 同一屏重取（刷新 / apply / 换盘降级），词原样不动 */
    search?: SearchAdopt;
}

export interface ScreenLoadOpts {
    /** Flat 平铺视图（只有 `enterScreen` 会传） */
    flat?: boolean;
    /**
     * 这一屏**接管**过滤词：数据落地时与列表同一拍写入 `entry.searchText`。
     *
     * ⚠️ 只有「换屏」传（进入 / 返回）；刷新 / apply / 换盘降级是**同一屏重取**，不传
     *    —— 那几处让词跟着"原地重取"跳一下，等于把用户正在用的筛选抹掉。
     */
    adoptSearch?: boolean;
}

export interface ScreenDataDeps {
    notify: (type: OverlayKind, title?: string, message?: string) => void;
    dataSource: { value: WiredFileInfo[] };
    loading: { value: boolean };
    failKind: { value: string };
    /** 过滤词。写入见 `commit()` —— **不要**在任何导航入口提前写它 */
    searchText: { value: string };
    /**
     * Flat 平铺视图。本模块**只读**它（开关与"能不能开"都归页面）。
     * ⚠️ 2026-11-10 起任意层级都能开 ⇒ 这里不再有"换到非根目录要自动复位"那一步；
     *    原来那个 `/isCacheRoot` 探针（每次取数多一次往返）也随之删掉。
     */
    isFlatView: { value: boolean };
    /** 后端核对返回该目录是否已写入永久缓存，供地址栏状态同步 */
    onCacheStateSync?: (path: string, mode: OpenMode, cached: boolean) => void;
    /** 导航/历史恢复接管 searchText 时包裹赋值，让页面区分“接管旧词”与“用户搜新词” */
    withSearchAdopt?: (fn: () => void) => void;
}

export function useScreenData(deps: ScreenDataDeps) {
    const loadingBar = useLoadingBar();

    /**
     * 能被横幅接住的失败分类。**新增一种失败时只改这一处** ——
     * 原来那个 `err.kind === 'offline' || err.kind === 'unreadable'` 的条件写在 fetchFolder 里，
     * 多一种分类就要在那儿再加一个 `||`（漏了就是"失败了却什么都不说"）。
     */
    const BANNER_KINDS = ['offline', 'unreadable', 'notCached', 'notFound'];
    /**
     * 请求序号：只有最新一次请求的响应能写进 dataSource。
     * ⚠️ 判断放在唯一写入点，别在各导航入口各补 loading 守卫 —— 新增入口会漏、全局锁还会冻住整个导航。
     */
    let fetchSeq = 0;

    /**
     * 一屏数据的落点 —— `dataSource` 与 `searchText` 在**同一个同步块**里写完。
     *
     * ⚠️⚠️ 为什么必须同一拍（业主 2026-11-10 报「过滤凭空失效、整份数据闪一下」）：
     *   `fileList = computed(filterByName(dataSource, searchText))`。
     *   导航时若**先把词清掉**、数据随后才到，中间那段（接口慢就几百毫秒，含视频抽帧时
     *   以秒计）渲染的是「**上一屏的整份数据 + 空关键词**」⇒ 过滤凭空失效、几百个格子
     *   刷地铺满，然后才换成新屏。这跟"接口快慢"无关 —— 那段时间**必然存在**，
     *   只是抽帧把它拉长到肉眼可辨。
     *   两个写落在同一拍 ⇒ Vue 按组件批一层 ⇒ 只渲染一次（新数据 + 新词），
     *   中间态**在结构上不存在**。⇒ 所以词不归导航层写，只归这里写。
     */
    const commit = (data: WiredFileInfo[], search?: SearchAdopt) => {
        // 用户在这段等待里改过词 ⇒ 那是他对着**眼下这屏**打的，别覆盖
        if (search && deps.searchText.value === search.from) {
            const write = () => { deps.searchText.value = search.to; };
            if (deps.withSearchAdopt) deps.withSearchAdopt(write);
            else write();
        }
        deps.dataSource.value = data;
    };

    /**
     * 快速扫描后的「逐张补图」轮询（见 server/services/renditionQueue.ts）。
     * 只在返回条目里有 `thumbPending` 时启动；只贴新出的图，不动滚动/选中/搜索词/loading。
     * 停止：换屏/刷新（stopThumbPoll）、pending 归 0、服务端 stalled、连续失败 3 次、组件销毁。
     */
    const THUMB_POLL_MS = 1000;
    let thumbRun = 0;
    let thumbTimer: ReturnType<typeof setTimeout> | null = null;
    /**
     * 最近一次「只贴缩略图」写出的数组。轮询每秒都会换 `dataSource`，
     * 但它**不是换层**：index.vue 靠这个引用区分「真换屏（要溶解入场）」与
     * 「补图打补丁（不许动整块网格）」—— 否则每秒触发一次 `dissolveGrid` 就是满屏闪。
     */
    let lastThumbPatch: WiredFileInfo[] | null = null;
    // ⚠️ 必须 toRaw：ref 存进原始数组、读出来的是 reactive 代理，直接 === 永远不相等
    //（第一版就栽在这 —— 补丁仍被判成换屏，整屏每秒闪一次）
    const isThumbPatch = (arr: WiredFileInfo[] | null | undefined) =>
        arr != null && lastThumbPatch != null && toRaw(arr) === lastThumbPatch;

    const stopThumbPoll = () => {
        thumbRun += 1;
        if (thumbTimer !== null) {
            clearTimeout(thumbTimer);
            thumbTimer = null;
        }
        clearThumbReveal();
    };

    /** 只替换状态真变了的条目对象（v-memo 按 item 引用命中，没变的行不重渲染） */
    const applyThumbStates = (states: FolderThumbState[]) => {
        if (!states.length) return;
        const byKey = new Map<string, FolderThumbState>();
        for (const st of states) byKey.set(`${st.dir}/${st.name}`, st);
        let changed = false;
        const next = deps.dataSource.value.map((it) => {
            const st = byKey.get(`${it.dir}/${it.name}`);
            if (!st) return it;
            const pending = st.thumbPending === true;
            if (it.thumb === st.thumb && it.preview === st.preview
                && Boolean(it.previewReady) === Boolean(st.previewReady)
                && Boolean(it.thumbPending) === pending) {
                return it;
            }
            changed = true;
            // 只有「之前在补图队列里、这次刚补出封面」的条目才需要显影过渡；
            // 缓存目录打开时本来就带 thumb 的条目不会走这里。
            if (it.thumbPending === true && !pending && st.thumb) {
                expectThumbReveal(thumbUrl(st.thumb));
            }
            const out: WiredFileInfo = {
                ...it,
                thumb: st.thumb,
                preview: st.preview,
                previewReady: st.previewReady === true,
            };
            if (pending) out.thumbPending = true;
            else delete out.thumbPending;
            return out;
        });
        if (changed) {
            lastThumbPatch = next;
            commit(next);
        }
    };

    const filesListSame = (a?: WiredFileInfo['files'], b?: WiredFileInfo['files']) => {
        if (a === b) return true;
        if (!a || !b || a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) {
            if (a[i].name !== b[i].name || a[i].size !== b[i].size) return false;
        }
        return true;
    };

    const itemContentSame = (a: WiredFileInfo, b: WiredFileInfo) =>
        a.type === b.type
        && a.isDirectory === b.isDirectory
        && a.ext === b.ext
        && a.size === b.size
        && a.folderRole === b.folderRole
        && a.thumb === b.thumb
        && a.preview === b.preview
        && Boolean(a.previewReady) === Boolean(b.previewReady)
        && Boolean(a.thumbPending) === Boolean(b.thumbPending)
        && filesListSame(a.files, b.files);

    /**
     * 增量核对命中变更时原地贴补列表：复用未变条目的对象引用（`v-memo` 不重绘未变卡片），
     * 并标成 `lastThumbPatch` 避免触发全屏溶解闪烁。
     */
    const applyIncrementalItems = (
        incoming: WiredFileInfo[],
        target: { path: string; mode: OpenMode; flat: boolean },
    ) => {
        const oldByKey = new Map<string, WiredFileInfo>();
        for (const it of deps.dataSource.value) oldByKey.set(`${it.dir}/${it.name}`, it);

        const next = incoming.map((it) => {
            const old = oldByKey.get(`${it.dir}/${it.name}`);
            if (old && itemContentSame(old, it)) return old;
            if (old?.thumbPending === true && !it.thumbPending && it.thumb) {
                expectThumbReveal(thumbUrl(it.thumb));
            }
            return it;
        });

        lastThumbPatch = next;
        commit(next);
        if (!target.path.startsWith('#') && next.some((it) => it.thumbPending)) {
            if (thumbTimer === null) startThumbPoll(target);
        }
    };

    /** 对当前会话临时目录向后端做一次轻量增量核对；切屏过快导致序号过期时静默丢弃 */
    const revalidateFolderView = async (
        path: string,
        mode: OpenMode,
        opts: { force?: boolean; deep?: boolean; expectedSeq?: number } = {},
    ) => {
        const seq = opts.expectedSeq ?? fetchSeq;
        if (!path || path.startsWith('#') || deps.isFlatView.value) return;
        let res;
        try {
            res = await revalidateFolder({ path, mode, force: opts.force, deep: opts.deep });
        } catch {
            return;
        }
        if (seq !== fetchSeq) return;
        if (typeof res.cached === 'boolean') {
            deps.onCacheStateSync?.(path, mode, res.cached);
        }
        if (res.missing) {
            stopThumbPoll();
            deps.failKind.value = 'notFound';
            commit([]);
            return;
        }
        if (res.changed && res.items) {
            applyIncrementalItems(res.items, { path, mode, flat: false });
        }
    };

    const startThumbPoll = (target: { path: string; mode: OpenMode; flat: boolean }) => {
        stopThumbPoll();
        const run = thumbRun;
        const tick = async (fails: number) => {
            if (run !== thumbRun) return;
            let res: FolderThumbsResult;
            try {
                res = await fetchFolderThumbs(target);
            } catch {
                if (run !== thumbRun) return;
                if (fails + 1 < 3) {
                    thumbTimer = setTimeout(() => { thumbTimer = null; void tick(fails + 1); }, THUMB_POLL_MS * 2);
                }
                return;
            }
            if (run !== thumbRun) return;
            if (res.items?.length) applyThumbStates(res.items);
            if ((res.pending ?? 0) > 0 && !res.stalled) {
                thumbTimer = setTimeout(() => { thumbTimer = null; void tick(0); }, THUMB_POLL_MS);
            }
        };
        thumbTimer = setTimeout(() => { thumbTimer = null; void tick(0); }, THUMB_POLL_MS);
    };

    if (getCurrentScope()) onScopeDispose(stopThumbPoll);

    const fetchFolder = (path: string, mode: OpenMode, opts: FetchOpts = {}) => {
        const seq = ++fetchSeq;
        stopThumbPoll();
        deps.loading.value = true;
        deps.failKind.value = '';
        loadingBar.start();
        const flatNow = opts.flat ?? deps.isFlatView.value;

        // 必须 return：调用方要等数据真的落地才能做后面的事（恢复滚动位置）
        return openFolder({
            path,
            mode,
            noCache: opts.noCache,
            noSave: opts.noSave,
            saveIfCached: opts.saveIfCached,
            flat: flatNow,
        }).then((data) => {
            // 过期响应：已经不是最新那次请求了 —— 什么都不做。
            // `loadingBar` 的收尾也要跳过，否则它会替最新那次提前收尾
            if (seq !== fetchSeq) return;
            commit(data, opts.search);
            loadingBar.finish();
            // 快速扫描：列表已到、图在后台补 → 起轮询逐张贴回（只读屏：锚点不是盘上路径，不轮询）
            if (!path.startsWith('#') && data.some(it => it.thumbPending)) {
                startThumbPoll({ path, mode, flat: flatNow });
            }
            // 会话复用的未缓存目录：秒开渲染后异步核对一次磁盘差异（冷扫/F5 在后端已置 needsRevalidate=false，零额外读盘）
            if (opts.noSave && !opts.noCache && !flatNow && !path.startsWith('#')) {
                void revalidateFolderView(path, mode, { expectedSeq: seq });
            }
        }).catch(err => {
            if (seq !== fetchSeq) return;
            console.error('[openFolder] 请求失败:', err);
            // 只认服务端在 `BANNER_KINDS` 里明确给的那几种分类；其余（网络断、服务没起来、
            // 路径非法）统一算「其他失败」—— 不显示横幅，靠那条 toast 就够了
            deps.failKind.value = err instanceof ApiError && BANNER_KINDS.includes(err.kind)
                ? err.kind
                : 'other';
            loadingBar.error();
            if (deps.failKind.value === 'notFound') {
                // 走同一条落地：这一屏已经不存在了，词也不该留成"这一屏的"
                commit([], opts.search);
            }
            // 取数失败**必须说出来**：原来只有顶部进度条闪一下红，而 dataSource 会保留
            // 上一个目录的列表 —— 面包屑已经切到新目录、格子里却是旧内容，
            // 用户没有任何线索。这里不清空 dataSource（网络抖一下不该丢掉整个列表），
            // 所以那条提示是用户区分「这是新内容」和「这还是旧内容」的唯一依据。
            deps.notify('error', '打开失败', String(err));
        }).finally(() => {
            // 同理：过期请求不许关 loading，否则最新那次还在飞、转圈却停了
            if (seq === fetchSeq) deps.loading.value = false;
        });
    }

    /**
     * 清单屏取数（2026-10-21 收藏分类）。
     *
     * 与 `fetchFolder` **共用 `fetchSeq`**（模块级序号）⇒「目录 → 清单 → 目录」
     * 连点切换时，过期响应写不进来 —— 防的是"面包屑已切到清单、网格里还是目录"。
     * 数据来自系统盘的 playlists.json（服务端逐条判盘在不在，在线给实时路径、
     * 离线给锚点）⇒ **零读盘**。错误形状与 fetchFolder 逐字同构（failKind + 同一条 toast）。
     */
    const fetchPlaylistItems = (id: string, search?: SearchAdopt) => {
        const seq = ++fetchSeq;
        stopThumbPoll();
        deps.loading.value = true;
        deps.failKind.value = '';
        loadingBar.start();

        return getPlaylistItems(id).then((data: PlaylistDetail) => {
            if (seq !== fetchSeq) return;
            commit(data.items ?? [], search);
            loadingBar.finish();
        }).catch(err => {
            if (seq !== fetchSeq) return;
            console.error('[playlistItems] 请求失败:', err);
            deps.failKind.value = 'other';
            loadingBar.error();
            deps.notify('error', '打开失败', String(err));
        }).finally(() => {
            if (seq === fetchSeq) deps.loading.value = false;
        });
    };

    /**
     * 首页那一屏（见 `useNavStack.ts` 的 `HOME_PATH`）。
     *
     * 它**没有数据源** —— 首页画的是盘列表，而盘列表归 `useHomeDisks` 管
     * （那里零读盘、只认 `/getDisks` 的内存聚合）。所以这里只做三件事：
     * 让列表清空（`fileList` 因此为空 ⇒ 网格不会留着上一屏的卡片）、
     * 与列表**同一拍**把词清掉（同 `commit` 的纪律）、把还在飞的请求作废。
     *
     * ⚠️ 不 `notify` / 不 `loadingBar.error`：进首页不是失败，是导航。
     * ⚠️ `loading = false`：上一屏的请求已被序号作废，转圈必须当场停 ——
     *    否则首页顶上会一直转一条永远不结束的进度条。
     */
    const showHome = (search?: SearchAdopt) => {
        ++fetchSeq;
        stopThumbPoll();
        deps.loading.value = false;
        deps.failKind.value = '';
        commit([], search);
        loadingBar.finish();
        return Promise.resolve();
    };

    /**
     * 加载某一屏的**唯一出口**：目录屏走 `fetchFolder`，清单屏走 `fetchPlaylistItems`，
     * **首页走 `showHome`**（没有取数，只是把列表清空）。
     *
     * 为什么必须收成一个口：取数调用点原有 6 个（进入 / 返回 / 刷新 / apply 后 /
     * 扫描收尾 / 换盘降级），逐点加 `if (entry.pl)` 就是 6 处分支 —— 漏一处的症状是
     * "面包屑显示清单、网格里还是目录内容"，而那正是项目明令禁止的**补丁形态**。
     * 责任收在唯一出口之后，第 7 个入口也忘不掉。
     * （onRefresh 有 playlistLevel 守卫、永不到清单屏；onDisksChanged 自己已按屏型分派。）
     */
    const loadScreen = (entry: ScreenTarget, opts: ScreenLoadOpts = {}) => {
        // 换屏才携带词（同一拍落地的那个值，见 commit）；同一屏重取不带 ⇒ 词原样不动
        const search = opts.adoptSearch
            ? { from: deps.searchText.value, to: entry.searchText ?? '' }
            : undefined;
        // 首页是哨兵屏（见 `HOME_PATH`）：**不取数**，但必须走同一条"落地"路径 ——
        // 递增序号让还在飞的那次请求闭嘴（否则它回来会把列表又填上，首页下面冒出上一屏的卡片）
        if (entry.path === HOME_PATH) return showHome(search);
        if (entry.pl) return fetchPlaylistItems(entry.pl.id, search);
        return fetchFolder(entry.path, entry.mode, { flat: opts.flat, noSave: entry.noSave, search });
    };



    return {
        fetchFolder,
        fetchPlaylistItems,
        loadScreen,
        revalidateFolderView,
        getFetchSeq: () => fetchSeq,
        isThumbPatch,
    };
}
