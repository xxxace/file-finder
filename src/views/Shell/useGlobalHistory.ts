/**
 * 全局历史引擎 —— 双轨隔离（左轨自由切页不压栈）+ 页内游标 + 跨页传送链 + 失活冻结快照。
 *
 * 核心不变量：
 * 1. 每条路由（`files` / `library` / 其余页）各自维护页内数组 + `cursor`；左轨切页仅切换 `activeRoute`，
 *    不压栈、不破坏任何一页的页内历史。
 * 2. 跨页传送（`pushPortal`）在来源节点与目标节点间建立双向 `portalFrom` / `portalTo` 边，
 *    允许 `A(files) → B(library) → C(files)` 这类同路由回环传送连续后退与对称前进。
 * 3. `shown` 守卫：只有已渲染落地的页面才允许拍快照，连按两次 `←` 时未落地屏绝不被前屏 DOM 覆盖。
 * 4. 失活冻结（`freezeSnapshot`）：`<KeepAlive>` 移出 DOM 时 Chromium 会把 `scrollTop` 归零，
 *    失活时冻结快照并阻止 `isFrozen` 期间读取实时 DOM，直至页面重新激活落地。
 */
import { computed, inject, provide, ref, type ComputedRef, type InjectionKey, type Ref } from 'vue';
import type { LibraryTab } from '../../../shared/contracts';
import type { NavEntry } from '@/views/FileFinder/useNavStack';
import type { RailKey } from './nav';

export type HistoryRouteKey = RailKey | 'library';

export interface LibraryHistoryPayload {
    tab: LibraryTab;
    filterJson: string;
    actorId?: string;
    scrapeJobId?: string;
    scrollY: number;
    cursorKey: string;
    loadedCount?: number;
}

export interface RouteHistoryPayload {
    routeName: HistoryRouteKey;
    path: string;
    title: string;
}

export type HistoryTarget =
    | { kind: 'files'; payload: NavEntry }
    | { kind: 'library'; payload: LibraryHistoryPayload }
    | { kind: 'route'; payload: RouteHistoryPayload };

export type HistorySnapshotPatch =
    | Partial<NavEntry>
    | Partial<LibraryHistoryPayload>
    | Partial<RouteHistoryPayload>;

export interface HistoryTrackDeps {
    /** 采集当前已渲染屏幕的实时快照（仅在 `shown && !isFrozen` 时调用） */
    snapshot?: () => HistorySnapshotPatch;
}

export interface HistoryStepResult {
    route: HistoryRouteKey;
    target: HistoryTarget;
    crossRoute: boolean;
}

interface NodeRef {
    route: HistoryRouteKey;
    nodeId: number;
}

interface HistoryNode {
    id: number;
    route: HistoryRouteKey;
    target: HistoryTarget;
    portalFrom?: NodeRef;
    portalTo?: NodeRef;
}

interface RouteTrack {
    entries: HistoryNode[];
    cursor: number;
    shown: boolean;
    isFrozen: boolean;
    frozenPatch: HistorySnapshotPatch | null;
    deps?: HistoryTrackDeps;
    pendingRestore: HistoryTarget | null;
}

function cloneTarget(target: HistoryTarget): HistoryTarget {
    if (target.kind === 'files') {
        const pl = target.payload.pl ? { ...target.payload.pl } : undefined;
        return {
            kind: 'files',
            payload: pl ? { ...target.payload, pl } : { ...target.payload },
        };
    }
    if (target.kind === 'library') {
        return {
            kind: 'library',
            payload: { ...target.payload },
        };
    }
    return {
        kind: 'route',
        payload: { ...target.payload },
    };
}

function createEmptyTrack(): RouteTrack {
    return {
        entries: [],
        cursor: -1,
        shown: false,
        isFrozen: false,
        frozenPatch: null,
        pendingRestore: null,
    };
}

export interface GlobalHistory {
    activeRoute: Ref<HistoryRouteKey>;
    current: ComputedRef<HistoryTarget | undefined>;
    canBack: ComputedRef<boolean>;
    canForward: ComputedRef<boolean>;
    currentOf: (route: HistoryRouteKey) => HistoryTarget | undefined;
    /** 这个目的地当前这一屏的地址（仅 `kind:'route'` 的节点有），无则 undefined */
    entryPathOf: (route: HistoryRouteKey) => string | undefined;
    hasAny: (route: HistoryRouteKey) => boolean;
    canBackOf: (route: HistoryRouteKey) => boolean;
    canForwardOf: (route: HistoryRouteKey) => boolean;
    registerTrack: (route: HistoryRouteKey, deps: HistoryTrackDeps) => () => void;
    switchRoute: (route: HistoryRouteKey) => void;
    pushInPage: (route: HistoryRouteKey, target: HistoryTarget) => HistoryTarget;
    pushPortal: (
        fromRoute: HistoryRouteKey,
        fromTarget: HistoryTarget,
        toRoute: HistoryRouteKey,
        toTarget: HistoryTarget,
    ) => HistoryStepResult;
    /** 左轨切页建立跨页双向传送边，复用目标页当前驻留快照且不破坏各自页内历史 */
    pushRailPortal: (
        fromRoute: HistoryRouteKey,
        toRoute: HistoryRouteKey,
        options?: { fromTarget?: HistoryTarget; toTarget?: HistoryTarget },
    ) => HistoryStepResult | undefined;
    step: (delta: 1 | -1) => HistoryStepResult | undefined;
    /** 不动游标地问一句"这一步会落到哪个 target"（页面判断该不该交给历史时用） */
    peekBack: (route: HistoryRouteKey) => HistoryTarget | undefined;
    back: () => HistoryStepResult | undefined;
    forward: () => HistoryStepResult | undefined;
    markShown: (route?: HistoryRouteKey) => void;
    freezeSnapshot: (route: HistoryRouteKey, patch?: HistorySnapshotPatch) => void;
    unfreeze: (route?: HistoryRouteKey) => void;
    replaceCurrent: (route: HistoryRouteKey, patch: HistorySnapshotPatch) => void;
    /**
     * 把当前节点的 target **整体换掉**（kind 也换）。
     *
     * 场景：左轨进入某页时 Shell 只能给一个通用 `kind:'route'` 占位节点 —— 它不知道
     * 这一页 payload 的形状。页面落地后必须声明"这一屏的节点就是我"，且**不能新增节点**
     * （多一条就多吃一次后退）。
     */
    adoptCurrent: (route: HistoryRouteKey, target: HistoryTarget) => void;
    resetRoute: (route: HistoryRouteKey) => void;
    peekPending: (route: HistoryRouteKey) => HistoryTarget | undefined;
    consumePending: (route: HistoryRouteKey) => HistoryTarget | undefined;
}

/**
 * 历史节点自带的落点地址。
 *
 * 只有 `kind:'route'` 的节点带 path —— 有子路由的目的地（设置）在节点里记的是
 * "离开时停在哪一屏"，而不是它的入口。所有**导航落点**都必须先问它，
 * 拿 `RAIL_PATHS[route]` 直接顶替就会把 `/settings/cache` 拉回 `/settings`，
 * 再被 redirect 送到第一个面板（表现就是"后退回来丢了面板"）。
 *
 * 返回 undefined ⇒ 该节点没有地址（files / library 等），调用方用入口表兜底。
 */
export function targetPath(target: HistoryTarget): string | undefined {
    return target.kind === 'route' ? target.payload.path : undefined;
}

export function createGlobalHistory(
    initialRoute: HistoryRouteKey = 'files',
    options?: { resolveDefaultTarget?: (route: HistoryRouteKey) => HistoryTarget },
): GlobalHistory {
    const activeRoute = ref<HistoryRouteKey>(initialRoute);
    const tracks = new Map<HistoryRouteKey, RouteTrack>();
    const version = ref(0);
    let nextNodeId = 1;

    const defaultTargetOf = (route: HistoryRouteKey): HistoryTarget => {
        if (options?.resolveDefaultTarget) return options.resolveDefaultTarget(route);
        return {
            kind: 'route',
            payload: {
                routeName: route,
                path: route === 'files' ? '/' : `/${route}`,
                title: route,
            },
        };
    };

    const touch = () => {
        version.value += 1;
    };

    const getOrCreateTrack = (route: HistoryRouteKey): RouteTrack => {
        let track = tracks.get(route);
        if (!track) {
            track = createEmptyTrack();
            tracks.set(route, track);
        }
        return track;
    };

    const currentNodeOf = (track: RouteTrack | undefined): HistoryNode | undefined => {
        if (!track || track.cursor < 0 || track.cursor >= track.entries.length) return undefined;
        return track.entries[track.cursor];
    };

    const findNodeIndex = (route: HistoryRouteKey, nodeId: number): number => {
        const track = tracks.get(route);
        if (!track) return -1;
        return track.entries.findIndex((n) => n.id === nodeId);
    };

    const unlinkNode = (node: HistoryNode) => {
        if (node.portalFrom) {
            const fromTrack = tracks.get(node.portalFrom.route);
            const fromIdx = fromTrack ? fromTrack.entries.findIndex((n) => n.id === node.portalFrom!.nodeId) : -1;
            if (fromTrack && fromIdx >= 0) {
                const fromNode = fromTrack.entries[fromIdx];
                if (fromNode.portalTo?.nodeId === node.id) fromNode.portalTo = undefined;
            }
            node.portalFrom = undefined;
        }
        if (node.portalTo) {
            const toTrack = tracks.get(node.portalTo.route);
            const toIdx = toTrack ? toTrack.entries.findIndex((n) => n.id === node.portalTo!.nodeId) : -1;
            if (toTrack && toIdx >= 0) {
                const toNode = toTrack.entries[toIdx];
                if (toNode.portalFrom?.nodeId === node.id) toNode.portalFrom = undefined;
            }
            node.portalTo = undefined;
        }
    };

    const unlinkForwardPortal = (node: HistoryNode) => {
        if (!node.portalTo) return;
        const toTrack = tracks.get(node.portalTo.route);
        const toIdx = toTrack ? toTrack.entries.findIndex((n) => n.id === node.portalTo!.nodeId) : -1;
        if (toTrack && toIdx >= 0) {
            const toNode = toTrack.entries[toIdx];
            if (toNode.portalFrom?.nodeId === node.id) toNode.portalFrom = undefined;
        }
        node.portalTo = undefined;
    };

    const truncateForward = (track: RouteTrack, keepIndex: number) => {
        if (keepIndex >= 0 && keepIndex < track.entries.length) {
            unlinkForwardPortal(track.entries[keepIndex]);
        }
        if (keepIndex + 1 < track.entries.length) {
            const removed = track.entries.splice(keepIndex + 1);
            for (const node of removed) unlinkNode(node);
        }
    };

    const snapshotTrack = (track: RouteTrack) => {
        const cur = currentNodeOf(track);
        if (!cur || !track.shown) return;
        if (track.isFrozen) {
            if (track.frozenPatch) Object.assign(cur.target.payload, track.frozenPatch);
            return;
        }
        const patch = track.deps?.snapshot?.();
        if (patch) Object.assign(cur.target.payload, patch);
    };

    const resolveMoveTarget = (
        route: HistoryRouteKey,
        delta: 1 | -1,
    ): { track: RouteTrack; index: number; node: HistoryNode } | undefined => {
        const track = tracks.get(route);
        const cur = currentNodeOf(track);
        if (!track || !cur) return undefined;

        if (delta === -1) {
            if (cur.portalFrom) {
                const targetTrack = tracks.get(cur.portalFrom.route);
                const idx = findNodeIndex(cur.portalFrom.route, cur.portalFrom.nodeId);
                if (targetTrack && idx >= 0) {
                    return { track: targetTrack, index: idx, node: targetTrack.entries[idx] };
                }
                return undefined;
            }
            if (track.cursor > 0) {
                const idx = track.cursor - 1;
                return { track, index: idx, node: track.entries[idx] };
            }
            return undefined;
        }

        if (cur.portalTo) {
            const targetTrack = tracks.get(cur.portalTo.route);
            const idx = findNodeIndex(cur.portalTo.route, cur.portalTo.nodeId);
            if (targetTrack && idx >= 0) {
                return { track: targetTrack, index: idx, node: targetTrack.entries[idx] };
            }
            return undefined;
        }
        if (track.cursor >= 0 && track.cursor + 1 < track.entries.length) {
            const idx = track.cursor + 1;
            const nextNode = track.entries[idx];
            // 带 portalFrom 的节点属于另一次跨页传送链起点，不能通过同页普通前进误入
            if (nextNode.portalFrom) return undefined;
            return { track, index: idx, node: nextNode };
        }
        return undefined;
    };

    const current = computed<HistoryTarget | undefined>(() => {
        void version.value;
        return currentNodeOf(tracks.get(activeRoute.value))?.target;
    });

    const canBack = computed(() => {
        void version.value;
        return resolveMoveTarget(activeRoute.value, -1) !== undefined;
    });

    const canForward = computed(() => {
        void version.value;
        return resolveMoveTarget(activeRoute.value, 1) !== undefined;
    });

    const currentOf = (route: HistoryRouteKey): HistoryTarget | undefined => {
        void version.value;
        return currentNodeOf(tracks.get(route))?.target;
    };

    /**
     * 这个目的地**此刻**的地址 —— 只有 `kind:'route'` 的节点才有。
     *
     * 为什么左轨不能永远跳 `RAIL_PATHS[key]`：有子路由的目的地（设置）上次停在哪个面板，
     * 只有节点 payload 知道。`RAIL_PATHS` 是"目的地的入口"，节点里的 path 是"这一屏的地址"。
     * 返回 undefined = 没有可用的历史地址，调用方回落到 `RAIL_PATHS`。
     */
    const entryPathOf = (route: HistoryRouteKey): string | undefined => {
        const target = currentOf(route);
        return target ? targetPath(target) : undefined;
    };

    const hasAny = (route: HistoryRouteKey): boolean => {
        void version.value;
        return (tracks.get(route)?.entries.length ?? 0) > 0;
    };

    const canBackOf = (route: HistoryRouteKey): boolean => {
        void version.value;
        return resolveMoveTarget(route, -1) !== undefined;
    };

    const canForwardOf = (route: HistoryRouteKey): boolean => {
        void version.value;
        return resolveMoveTarget(route, 1) !== undefined;
    };

    const registerTrack = (route: HistoryRouteKey, deps: HistoryTrackDeps) => {
        const track = getOrCreateTrack(route);
        track.deps = deps;
        return () => {
            if (track.deps === deps) track.deps = undefined;
        };
    };

    const switchRoute = (route: HistoryRouteKey) => {
        if (activeRoute.value === route) return;
        activeRoute.value = route;
        touch();
    };

    const pushInPage = (route: HistoryRouteKey, target: HistoryTarget): HistoryTarget => {
        const track = getOrCreateTrack(route);
        snapshotTrack(track);
        truncateForward(track, track.cursor);
        const stored = cloneTarget(target);
        const node: HistoryNode = {
            id: nextNodeId++,
            route,
            target: stored,
        };
        track.entries.push(node);
        track.cursor = track.entries.length - 1;
        track.shown = false;
        track.isFrozen = false;
        track.frozenPatch = null;
        touch();
        return stored;
    };

    const pushPortal = (
        fromRoute: HistoryRouteKey,
        fromTarget: HistoryTarget,
        toRoute: HistoryRouteKey,
        toTarget: HistoryTarget,
    ): HistoryStepResult => {
        const fromTrack = getOrCreateTrack(fromRoute);
        let fromNode = currentNodeOf(fromTrack);

        if (fromNode) {
            /**
             * ⚠️ 来源页**能自己拍快照**时以它为准，调用方传的 payload 只当兜底。
             *
             * 调用方是从历史节点里抄一份 payload 再传进来的 —— 那份 `flat` / `searchText`
             * 是"进入这一屏时"的值，而用户在这一屏上刚改过的状态（切平铺、改搜索、滚动）
             * 只活在页面的 ref 里，还没进节点。拿旧 payload 覆盖 = 把这一屏的状态丢掉。
             *
             * 更关键：紧接着这一轨就被冻结（`isFrozen = true`），`onBeforeRouteLeave`
             * 再来拍快照会被拒收 —— **这里就是唯一一次**能写下"离开那一刻"的机会。
             *
             * 不注册 `snapshot` 的页（缓存记录 / 3D 漫游 / 手气不错）才退回用调用方的
             * payload：它们的节点本就是 `kind:'route'` 占位，覆盖无损。
             */
            const canSelfSnapshot = Boolean(fromTrack.deps?.snapshot);
            const placeholder = fromTarget.kind === 'route' && fromNode.target.kind !== 'route';
            if (fromTrack.shown && !fromTrack.isFrozen) {
                if (canSelfSnapshot || placeholder || fromTarget === fromNode.target) snapshotTrack(fromTrack);
                else fromNode.target = cloneTarget(fromTarget);
            }
            truncateForward(fromTrack, fromTrack.cursor);
            fromTrack.isFrozen = true;
        } else {
            fromNode = {
                id: nextNodeId++,
                route: fromRoute,
                target: cloneTarget(fromTarget),
            };
            fromTrack.entries.push(fromNode);
            fromTrack.cursor = 0;
            fromTrack.shown = true;
            fromTrack.isFrozen = true;
        }

        const toTrack = getOrCreateTrack(toRoute);

        const storedTo = cloneTarget(toTarget);
        const toNode: HistoryNode = {
            id: nextNodeId++,
            route: toRoute,
            target: storedTo,
            portalFrom: { route: fromRoute, nodeId: fromNode.id },
        };
        toTrack.entries.push(toNode);
        toTrack.cursor = toTrack.entries.length - 1;
        toTrack.shown = false;
        toTrack.isFrozen = false;
        toTrack.frozenPatch = null;

        fromNode.portalTo = { route: toRoute, nodeId: toNode.id };
        activeRoute.value = toRoute;
        toTrack.pendingRestore = cloneTarget(storedTo);
        touch();

        return {
            route: toRoute,
            target: cloneTarget(storedTo),
            crossRoute: fromRoute !== toRoute,
        };
    };

    const pushRailPortal = (
        fromRoute: HistoryRouteKey,
        toRoute: HistoryRouteKey,
        railOpts?: { fromTarget?: HistoryTarget; toTarget?: HistoryTarget },
    ): HistoryStepResult | undefined => {
        if (fromRoute === toRoute) return undefined;

        const fromTrack = getOrCreateTrack(fromRoute);
        let fromNode = currentNodeOf(fromTrack);

        if (fromNode) {
            if (fromTrack.shown && !fromTrack.isFrozen) {
                snapshotTrack(fromTrack);
            }
            if (!railOpts?.toTarget && fromNode.portalTo?.route === toRoute) {
                return step(1);
            }
            truncateForward(fromTrack, fromTrack.cursor);
            fromTrack.isFrozen = true;
        } else {
            fromNode = {
                id: nextNodeId++,
                route: fromRoute,
                target: cloneTarget(railOpts?.fromTarget ?? defaultTargetOf(fromRoute)),
            };
            fromTrack.entries.push(fromNode);
            fromTrack.cursor = 0;
            fromTrack.shown = true;
            fromTrack.isFrozen = true;
        }

        const toTrack = getOrCreateTrack(toRoute);
        const existingTo = currentNodeOf(toTrack);
        const storedTo = cloneTarget(railOpts?.toTarget ?? existingTo?.target ?? defaultTargetOf(toRoute));
        const toNode: HistoryNode = {
            id: nextNodeId++,
            route: toRoute,
            target: storedTo,
            portalFrom: { route: fromRoute, nodeId: fromNode.id },
        };
        toTrack.entries.push(toNode);
        toTrack.cursor = toTrack.entries.length - 1;
        toTrack.shown = false;
        toTrack.isFrozen = false;
        toTrack.frozenPatch = null;
        // 已有 KeepAlive 驻留快照时交由页面按当前态唤醒，避免不必要的重新拉取
        toTrack.pendingRestore = railOpts?.toTarget ? cloneTarget(storedTo) : null;

        fromNode.portalTo = { route: toRoute, nodeId: toNode.id };
        activeRoute.value = toRoute;
        touch();

        return {
            route: toRoute,
            target: cloneTarget(storedTo),
            crossRoute: true,
        };
    };

    const step = (delta: 1 | -1): HistoryStepResult | undefined => {
        const prevRoute = activeRoute.value;
        const resolved = resolveMoveTarget(prevRoute, delta);
        if (!resolved) return undefined;

        const fromTrack = getOrCreateTrack(prevRoute);
        snapshotTrack(fromTrack);

        const crossRoute = resolved.node.route !== prevRoute;
        if (crossRoute) {
            fromTrack.isFrozen = true;
        }

        resolved.track.cursor = resolved.index;
        resolved.track.shown = false;
        resolved.track.isFrozen = false;
        resolved.track.frozenPatch = null;
        activeRoute.value = resolved.node.route;

        const resultTarget = cloneTarget(resolved.node.target);
        resolved.track.pendingRestore = resultTarget;
        touch();

        return {
            route: resolved.node.route,
            target: cloneTarget(resultTarget),
            crossRoute,
        };
    };

    const back = () => step(-1);
    const forward = () => step(1);

    const peekBack = (route: HistoryRouteKey): HistoryTarget | undefined => {
        void version.value;
        const resolved = resolveMoveTarget(route, -1);
        return resolved ? cloneTarget(resolved.node.target) : undefined;
    };

    const markShown = (route: HistoryRouteKey = activeRoute.value) => {
        const track = getOrCreateTrack(route);
        track.shown = true;
        track.isFrozen = false;
        track.frozenPatch = null;
    };

    const freezeSnapshot = (route: HistoryRouteKey, patch?: HistorySnapshotPatch) => {
        const track = getOrCreateTrack(route);
        // 未落地屏或已冻结屏不得再次覆盖快照（防止 KeepAlive 移出 DOM 后传入 scrollTop=0）
        if (!track.shown || track.isFrozen) return;
        const cur = currentNodeOf(track);
        const resolved = patch ?? track.deps?.snapshot?.();
        if (resolved) {
            track.frozenPatch = { ...resolved };
            if (cur) Object.assign(cur.target.payload, resolved);
        }
        track.isFrozen = true;
        touch();
    };

    const unfreeze = (route: HistoryRouteKey = activeRoute.value) => {
        const track = getOrCreateTrack(route);
        track.isFrozen = false;
        track.frozenPatch = null;
    };

    const replaceCurrent = (route: HistoryRouteKey, patch: HistorySnapshotPatch) => {
        const track = tracks.get(route);
        const cur = currentNodeOf(track);
        if (!cur) return;
        /**
         * ⚠️ 必须先克隆出**新的 target 对象**再挂回去，不能原地 `Object.assign(cur.target.payload, patch)`。
         * `nav.current` / `currentOf()` 这类 computed 靠 `version` 失效重算，但它们返回的是同一个
         * payload 引用；原地改字段后重算结果 `===` 旧值，Vue 不会向下游传播 ⇒ `currentPath`、
         * `readOnlyLevel`、面包屑、`watch(currentPath)` 全部停留在旧值（只读锚点升实时时地址栏/
         * 横幅不变就是这条）。换新引用才能真正触发下游。
         */
        const next = cloneTarget(cur.target);
        Object.assign(next.payload, patch);
        cur.target = next;
        touch();
    };

    const adoptCurrent = (route: HistoryRouteKey, target: HistoryTarget) => {
        const track = getOrCreateTrack(route);
        const cur = currentNodeOf(track);
        if (cur) {
            // 只换 target，节点本身的 id / portal 连线不动（它们是"这次传送"的事实）
            cur.target = cloneTarget(target);
        } else {
            const node: HistoryNode = { id: nextNodeId++, route, target: cloneTarget(target) };
            track.entries.push(node);
            track.cursor = track.entries.length - 1;
            track.shown = false;
            track.isFrozen = false;
            track.frozenPatch = null;
        }
        touch();
    };

    const resetRoute = (route: HistoryRouteKey) => {
        const track = tracks.get(route);
        if (!track) return;
        for (const node of track.entries) unlinkNode(node);
        track.entries = [];
        track.cursor = -1;
        track.shown = false;
        track.isFrozen = false;
        track.frozenPatch = null;
        track.pendingRestore = null;
        touch();
    };

    const peekPending = (route: HistoryRouteKey): HistoryTarget | undefined => {
        void version.value;
        const pending = tracks.get(route)?.pendingRestore;
        return pending ? cloneTarget(pending) : undefined;
    };

    const consumePending = (route: HistoryRouteKey): HistoryTarget | undefined => {
        const track = tracks.get(route);
        if (!track?.pendingRestore) return undefined;
        const out = cloneTarget(track.pendingRestore);
        track.pendingRestore = null;
        touch();
        return out;
    };

    return {
        activeRoute,
        current,
        canBack,
        canForward,
        currentOf,
        entryPathOf,
        hasAny,
        canBackOf,
        canForwardOf,
        registerTrack,
        switchRoute,
        pushInPage,
        pushPortal,
        pushRailPortal,
        step,
        back,
        forward,
        peekBack,
        markShown,
        freezeSnapshot,
        unfreeze,
        replaceCurrent,
        adoptCurrent,
        resetRoute,
        peekPending,
        consumePending,
    };
}

const GLOBAL_HISTORY_KEY: InjectionKey<GlobalHistory> = Symbol('ff-global-history');

export function provideGlobalHistory(
    initialRoute: HistoryRouteKey = 'files',
    options?: { resolveDefaultTarget?: (route: HistoryRouteKey) => HistoryTarget },
): GlobalHistory {
    const instance = createGlobalHistory(initialRoute, options);
    provide(GLOBAL_HISTORY_KEY, instance);
    return instance;
}

export function useGlobalHistory(): GlobalHistory {
    const ctx = inject(GLOBAL_HISTORY_KEY, null);
    if (!ctx) {
        throw new Error('useGlobalHistory() called without provideGlobalHistory() in Shell.');
    }
    return ctx;
}

export { GLOBAL_HISTORY_KEY };
