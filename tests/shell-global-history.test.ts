/**
 * 全局历史引擎（`src/views/Shell/useGlobalHistory.ts`）的状态机判据。
 *
 * 覆盖：
 * 1. 同页游标进退与分支截断
 * 2. `shown=false` 连按两次 `←` 不被未落地 DOM 覆盖快照
 * 3. `onDeactivated` 冻结快照不被 Chromium `<KeepAlive>` `scrollTop=0` 归零
 * 4. 左轨切页隔离（不压栈、不串页）
 * 5. 跨页传送 `A(files) → B(library) → C(files)` 连续回退与对称前进
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { ref } from 'vue';
import type { NavEntry } from '../src/views/FileFinder/useNavStack';
import {
    createGlobalHistory,
    type HistoryRouteKey,
    type HistoryTarget,
    type LibraryHistoryPayload,
} from '../src/views/Shell/useGlobalHistory';
import { createShellHeaderContext } from '../src/views/Shell/useShellHeader';

const fileTarget = (
    path: string,
    patch: Partial<NavEntry> = {},
): HistoryTarget => ({
    kind: 'files',
    payload: {
        path,
        mode: 'cover',
        searchText: '',
        scrollY: 0,
        cursorKey: '',
        ...patch,
    },
});

const libraryTarget = (
    filterJson: string,
    patch: Partial<LibraryHistoryPayload> = {},
): HistoryTarget => ({
    kind: 'library',
    payload: {
        tab: 'works',
        filterJson,
        scrollY: 0,
        cursorKey: '',
        loadedCount: 50,
        ...patch,
    },
});

const routeTarget = (
    routeName: 'tunnel' | 'playlists' | 'cache',
    path: string,
    title: string,
): HistoryTarget => ({
    kind: 'route',
    payload: { routeName, path, title },
});

test('同页游标进退：保留各自快照并在中间分支时截断前进尾巴', () => {
    const history = createGlobalHistory('files');
    let domSnap = { scrollY: 0, searchText: '', cursorKey: '' };
    history.registerTrack('files', { snapshot: () => domSnap });

    history.pushInPage('files', fileTarget('D:/a'));
    history.markShown('files');
    domSnap = { scrollY: 120, searchText: 'sa', cursorKey: 'k1' };

    history.pushInPage('files', fileTarget('D:/a/b'));
    history.markShown('files');
    domSnap = { scrollY: 340, searchText: 'sb', cursorKey: 'k2' };

    history.pushInPage('files', fileTarget('D:/a/b/c'));
    history.markShown('files');
    domSnap = { scrollY: 560, searchText: 'sc', cursorKey: 'k3' };

    assert.equal(history.canBack.value, true);
    assert.equal(history.canForward.value, false);

    // 后退到 b，离开 c 时保存 c 的 560
    const back1 = history.step(-1);
    assert.equal(back1?.route, 'files');
    assert.equal(back1?.target.kind, 'files');
    if (back1?.target.kind === 'files') {
        assert.equal(back1.target.payload.path, 'D:/a/b');
        assert.equal(back1.target.payload.scrollY, 340);
        assert.equal(back1.target.payload.searchText, 'sb');
        assert.equal(back1.target.payload.cursorKey, 'k2');
    }
    history.markShown('files');
    domSnap = { scrollY: 380, searchText: 'sb2', cursorKey: 'k2b' };

    // 前进回 c，验证 c 保存了 560，且 b 保存了 380
    const fwd1 = history.step(1);
    assert.equal(fwd1?.target.kind, 'files');
    if (fwd1?.target.kind === 'files') {
        assert.equal(fwd1.target.payload.path, 'D:/a/b/c');
        assert.equal(fwd1.target.payload.scrollY, 560);
        assert.equal(fwd1.target.payload.searchText, 'sc');
    }
    history.markShown('files');

    // 再退回 b，从 b 分支进 d，c 的前进尾巴应被截断
    history.step(-1);
    history.markShown('files');
    history.pushInPage('files', fileTarget('D:/a/b/d'));
    history.markShown('files');

    assert.equal(history.canForward.value, false);
    assert.equal(history.step(1), undefined);

    const backToB = history.step(-1);
    assert.equal(backToB?.target.kind, 'files');
    if (backToB?.target.kind === 'files') {
        assert.equal(backToB.target.payload.path, 'D:/a/b');
        assert.equal(backToB.target.payload.scrollY, 380);
        assert.equal(backToB.target.payload.searchText, 'sb2');
    }
});

test('shown=false 连按两次 ←：未渲染屏绝不被前一屏的 DOM 状态覆盖', () => {
    const history = createGlobalHistory('files');
    let domSnap = { scrollY: 0, searchText: '', cursorKey: '' };
    history.registerTrack('files', { snapshot: () => domSnap });

    history.pushInPage('files', fileTarget('D:/a'));
    history.markShown('files');
    domSnap = { scrollY: 100, searchText: 'a', cursorKey: 'ka' };

    history.pushInPage('files', fileTarget('D:/b'));
    history.markShown('files');
    domSnap = { scrollY: 250, searchText: 'b', cursorKey: 'kb' };

    history.pushInPage('files', fileTarget('D:/c'));
    history.markShown('files');
    domSnap = { scrollY: 600, searchText: 'c', cursorKey: 'kc' };

    // 从 C 快速连按两次 ←：第一次退到 B 时异步数据未落地（未调 markShown），DOM 仍停在 C(600)
    const toB = history.step(-1);
    assert.equal(toB?.target.kind, 'files');
    if (toB?.target.kind === 'files') assert.equal(toB.target.payload.path, 'D:/b');

    // 不调 markShown，立刻第二次 step(-1) 退到 A
    const toA = history.step(-1);
    assert.equal(toA?.target.kind, 'files');
    if (toA?.target.kind === 'files') assert.equal(toA.target.payload.path, 'D:/a');

    // A 落地后前进一步回 B，验证 B 仍保留原始 250/'b'/'kb'，没被 C 的 600 污染
    history.markShown('files');
    const backToB = history.step(1);
    assert.equal(backToB?.target.kind, 'files');
    if (backToB?.target.kind === 'files') {
        assert.equal(backToB.target.payload.path, 'D:/b');
        assert.equal(backToB.target.payload.scrollY, 250);
        assert.equal(backToB.target.payload.searchText, 'b');
        assert.equal(backToB.target.payload.cursorKey, 'kb');
    }
});

test('onDeactivated 冻结快照不被 Chromium 移出 DOM 后的 scrollTop=0 归零', () => {
    const history = createGlobalHistory('files');
    let domScrollY = 420;
    let domSearch = 'tag';
    let domCursor = 'k9';
    history.registerTrack('files', {
        snapshot: () => ({ scrollY: domScrollY, searchText: domSearch, cursorKey: domCursor }),
    });

    history.pushInPage('files', fileTarget('D:/root'));
    history.markShown('files');
    history.pushInPage('files', fileTarget('D:/root/sub'));
    history.markShown('files');

    // 失活前冻结真实 scrollY=420
    history.freezeSnapshot('files', { scrollY: 420, searchText: 'tag', cursorKey: 'k9' });

    // 模拟 KeepAlive 移出 DOM 后 Chromium 将 scrollTop 归零
    domScrollY = 0;

    // 哪怕重复触发一次带 0 的 freezeSnapshot（如晚到的钩子），也不得覆盖已冻结的 420
    history.freezeSnapshot('files', { scrollY: 0 });

    // 左轨切去别的页再切回
    history.switchRoute('playlists');
    history.switchRoute('files');

    const curBeforeStep = history.current.value;
    assert.equal(curBeforeStep?.kind, 'files');
    if (curBeforeStep?.kind === 'files') {
        assert.equal(curBeforeStep.payload.scrollY, 420);
    }

    // 在冻结态下执行 step(-1) 离开 sub，sub 的快照仍应保持 420，不得采样成 0
    history.step(-1);
    history.markShown('files');
    const backToSub = history.step(1);
    assert.equal(backToSub?.target.kind, 'files');
    if (backToSub?.target.kind === 'files') {
        assert.equal(backToSub.target.payload.scrollY, 420);
        assert.equal(backToSub.target.payload.searchText, 'tag');
        assert.equal(backToSub.target.payload.cursorKey, 'k9');
    }

    // 激活并恢复 DOM 后 unfreeze，重新恢复实时采样
    history.markShown('files');
    history.unfreeze('files');
    domScrollY = 700;
    history.step(-1);
    history.markShown('files');
    const backAgain = history.step(1);
    if (backAgain?.target.kind === 'files') {
        assert.equal(backAgain.target.payload.scrollY, 700);
    }
});

test('左轨切页隔离：切页不压栈，各页页内 ← / → 互不串台', () => {
    const history = createGlobalHistory('files');

    history.pushInPage('files', fileTarget('D:/f0'));
    history.markShown('files');
    history.pushInPage('files', fileTarget('D:/f1'));
    history.markShown('files');

    history.switchRoute('library');
    assert.equal(history.canBack.value, false);
    assert.equal(history.step(-1), undefined);

    history.pushInPage('library', libraryTarget('{"q":"a"}'));
    history.markShown('library');
    history.pushInPage('library', libraryTarget('{"q":"b"}'));
    history.markShown('library');
    assert.equal(history.canBack.value, true);

    // 左轨切到 playlists（未压栈）
    history.switchRoute('playlists');
    assert.equal(history.canBack.value, false);
    assert.equal(history.step(-1), undefined);

    // 切回 library，只能退回 L0，不能退回 files
    history.switchRoute('library');
    const libBack = history.step(-1);
    assert.equal(libBack?.route, 'library');
    assert.equal(history.canBack.value, false);
    assert.equal(history.step(-1), undefined);

    // 切回 files，files 仍在 f1，只退回 f0
    history.switchRoute('files');
    assert.equal(history.canBack.value, true);
    const fileBack = history.step(-1);
    assert.equal(fileBack?.route, 'files');
    if (fileBack?.target.kind === 'files') {
        assert.equal(fileBack.target.payload.path, 'D:/f0');
    }
    assert.equal(history.canBack.value, false);
});

test('跨页传送 A(files) → B(library) → C(files) 连续回退与对称前进', () => {
    const history = createGlobalHistory('files');

    // A(files): A0 -> A1
    history.pushInPage('files', fileTarget('D:/A0'));
    history.markShown('files');
    history.pushInPage('files', fileTarget('D:/A1', { scrollY: 180 }));
    history.markShown('files');

    // 传送 A1(files) -> B0(library)
    const p1 = history.pushPortal(
        'files',
        fileTarget('D:/A1', { scrollY: 180, cursorKey: 'actor-card' }),
        'library',
        libraryTarget('{"actors":{"values":["a1"],"mode":"all"}}'),
    );
    assert.equal(p1.route, 'library');
    assert.equal(p1.crossRoute, true);
    assert.equal(history.activeRoute.value, 'library');
    history.markShown('library');

    // B(library) 页内再推进 B1
    history.pushInPage(
        'library',
        libraryTarget('{"series":["S1"]}', { scrollY: 90, cursorKey: 'w9' }),
    );
    history.markShown('library');

    // 传送 B1(library) -> C0(files)
    const p2 = history.pushPortal(
        'library',
        libraryTarget('{"series":["S1"]}', { scrollY: 260, cursorKey: 'w9' }),
        'files',
        fileTarget('D:/C0', { cursorKey: 'target-work' }),
    );
    assert.equal(p2.route, 'files');
    assert.equal(p2.crossRoute, true);
    assert.equal(history.activeRoute.value, 'files');
    history.markShown('files');

    // 连续回退：C0 -> B1 -> B0 -> A1 -> A0 -> undefined
    const s1 = history.step(-1);
    assert.equal(s1?.route, 'library');
    assert.equal(s1?.crossRoute, true);
    assert.equal(s1?.target.kind, 'library');
    if (s1?.target.kind === 'library') {
        assert.equal(s1.target.payload.filterJson, '{"series":["S1"]}');
        assert.equal(s1.target.payload.scrollY, 260);
    }
    history.markShown('library');

    const s2 = history.step(-1);
    assert.equal(s2?.route, 'library');
    assert.equal(s2?.crossRoute, false);
    if (s2?.target.kind === 'library') {
        assert.equal(s2.target.payload.filterJson, '{"actors":{"values":["a1"],"mode":"all"}}');
    }
    history.markShown('library');

    const s3 = history.step(-1);
    assert.equal(s3?.route, 'files');
    assert.equal(s3?.crossRoute, true);
    if (s3?.target.kind === 'files') {
        assert.equal(s3.target.payload.path, 'D:/A1');
        assert.equal(s3.target.payload.scrollY, 180);
        assert.equal(s3.target.payload.cursorKey, 'actor-card');
    }
    history.markShown('files');

    const s4 = history.step(-1);
    assert.equal(s4?.route, 'files');
    assert.equal(s4?.crossRoute, false);
    if (s4?.target.kind === 'files') {
        assert.equal(s4.target.payload.path, 'D:/A0');
    }
    history.markShown('files');

    assert.equal(history.canBack.value, false);
    assert.equal(history.step(-1), undefined);

    // 对称连续前进：A0 -> A1 -> B0 -> B1 -> C0
    const f1 = history.step(1);
    assert.equal(f1?.route, 'files');
    if (f1?.target.kind === 'files') assert.equal(f1.target.payload.path, 'D:/A1');

    const f2 = history.step(1);
    assert.equal(f2?.route, 'library');
    if (f2?.target.kind === 'library') {
        assert.equal(f2.target.payload.filterJson, '{"actors":{"values":["a1"],"mode":"all"}}');
    }

    const f3 = history.step(1);
    assert.equal(f3?.route, 'library');
    if (f3?.target.kind === 'library') {
        assert.equal(f3.target.payload.filterJson, '{"series":["S1"]}');
    }

    const f4 = history.step(1);
    assert.equal(f4?.route, 'files');
    if (f4?.target.kind === 'files') assert.equal(f4.target.payload.path, 'D:/C0');

    assert.equal(history.canForward.value, false);
    assert.equal(history.step(1), undefined);
});

test('空历史起点页（如 tunnel）发起跨页传送后支持退回源页', () => {
    const history = createGlobalHistory('tunnel');
    assert.equal(history.canBack.value, false);

    history.pushPortal(
        'tunnel',
        routeTarget('tunnel', '/tunnel', '3D 漫游'),
        'files',
        fileTarget('D:/picked'),
    );
    assert.equal(history.activeRoute.value, 'files');
    assert.equal(history.canBack.value, true);

    const back = history.step(-1);
    assert.equal(back?.route, 'tunnel');
    assert.equal(back?.crossRoute, true);
    assert.equal(back?.target.kind, 'route');
    if (back?.target.kind === 'route') {
        assert.equal(back.target.payload.path, '/tunnel');
    }
    assert.equal(history.canBack.value, false);
});

test('useShellHeader 同步门控：isOwner 互斥切换与 registerHeader 元数据解析', () => {
    const activeRoute = ref<HistoryRouteKey>('files');
    const header = createShellHeaderContext(activeRoute, {
        files: '文件',
        playlists: '收藏',
        tunnel: '3D 漫游',
    });

    const isFilesOwner = header.isOwner('files');
    const isPlaylistsOwner = header.isOwner('playlists');
    const isTunnelOwner = header.isOwner('tunnel');

    assert.equal(isFilesOwner.value, true);
    assert.equal(isPlaylistsOwner.value, false);
    assert.equal(header.title.value, '文件');

    const count = ref(3);
    const refreshing = ref(false);
    let refreshed = 0;
    header.registerHeader('playlists', {
        title: '我的收藏',
        subtitle: () => `${count.value} 个收藏夹`,
        onRefresh: () => { refreshed += 1; },
        refreshing,
    });

    header.registerHeader('tunnel', {
        title: '3D 漫游',
        headerMode: 'immersive',
        onBackShortcut: () => true,
    });

    activeRoute.value = 'playlists';
    assert.equal(isFilesOwner.value, false);
    assert.equal(isPlaylistsOwner.value, true);
    assert.equal(isTunnelOwner.value, false);
    assert.equal(header.title.value, '我的收藏');
    assert.equal(header.subtitle.value, '3 个收藏夹');
    assert.equal(header.isImmersive.value, false);
    assert.equal(header.hasRefresh.value, true);
    assert.equal(header.refreshAllowed.value, true);
    assert.equal(header.canRefresh.value, true);

    count.value = 5;
    assert.equal(header.subtitle.value, '5 个收藏夹');

    header.triggerRefresh();
    assert.equal(refreshed, 1);

    refreshing.value = true;
    // refreshing 期间保持 refreshAllowed=true 避免 UI 短请求闪灰，但 canRefresh=false 阻止重复触发
    assert.equal(header.refreshAllowed.value, true);
    assert.equal(header.canRefresh.value, false);
    header.triggerRefresh();
    assert.equal(refreshed, 1);

    activeRoute.value = 'tunnel';
    assert.equal(isPlaylistsOwner.value, false);
    assert.equal(isTunnelOwner.value, true);
    assert.equal(header.isImmersive.value, true);
    assert.equal(header.consumeBackShortcut(), true);
});

test('左轨跨页全局往返：全站 7 页连续后退/前进并保留页内游标与设置子面板', () => {
    const history = createGlobalHistory('files');

    // files 页内推进到 D:/dirA
    history.pushInPage('files', fileTarget('D:/home'));
    history.markShown('files');
    history.pushInPage('files', fileTarget('D:/dirA', { scrollY: 220 }));
    history.markShown('files');

    // 通过左轨依次访问 library -> playlists -> cache -> tunnel -> lucky -> settings
    const routeSeq: HistoryRouteKey[] = ['library', 'playlists', 'cache', 'tunnel', 'lucky', 'settings'];
    let prev: HistoryRouteKey = 'files';
    for (const next of routeSeq) {
        const res = history.pushRailPortal(prev, next);
        assert.equal(res?.route, next);
        assert.equal(res?.crossRoute, true);
        history.markShown(next);
        prev = next;
    }

    // 模拟 Settings/index.vue：注册 snapshot，仅在从 general 切到 rules 时压页内节点
    let settingsPanel = 'general';
    history.registerTrack('settings', { snapshot: () => ({ panel: settingsPanel }) });
    history.pushInPage('settings', { kind: 'settings', payload: { panel: 'rules' } });
    settingsPanel = 'rules';
    history.markShown('settings');

    // 从 settings(rules) 退回 settings(general)，再一路退回 lucky -> ... -> D:/home
    const back1 = history.step(-1);
    assert.equal(back1?.route, 'settings');
    assert.equal(back1?.crossRoute, false);
    if (back1?.target.kind === 'route') {
        assert.equal((back1.target.payload as { panel?: string }).panel, 'general');
    }
    history.markShown('settings');

    const backSteps: HistoryRouteKey[] = [];
    while (history.canBack.value) {
        const stepRes = history.step(-1);
        assert.ok(stepRes);
        backSteps.push(stepRes.route);
        history.markShown(stepRes.route);
    }

    assert.deepEqual(backSteps, [
        'lucky',
        'tunnel',
        'cache',
        'playlists',
        'library',
        'files',    // D:/dirA
        'files',    // D:/home
    ]);

    // 从 files(D:/home) 一路前进回到 settings(rules)
    const forwardSteps: HistoryRouteKey[] = [];
    while (history.canForward.value) {
        const stepRes = history.step(1);
        assert.ok(stepRes);
        forwardSteps.push(stepRes.route);
        history.markShown(stepRes.route);
    }
    assert.equal(forwardSteps[0], 'files');
    assert.equal(forwardSteps[forwardSteps.length - 1], 'settings');
});

test('pushRailPortal 防冗余去重与目标页当前态复用', () => {
    const history = createGlobalHistory('files');
    let filesScroll = 140;
    history.registerTrack('files', { snapshot: () => ({ scrollY: filesScroll }) });
    history.pushInPage('files', fileTarget('D:/work'));
    history.markShown('files');

    // files -> playlists，然后 [←] 退回 files，再左轨点 playlists 应复用原有前进边不重复堆节点
    history.pushRailPortal('files', 'playlists');
    history.markShown('playlists');
    const back = history.step(-1);
    assert.equal(back?.route, 'files');
    if (back?.target.kind === 'files') assert.equal(back.target.payload.scrollY, 140);
    history.markShown('files');

    const replay = history.pushRailPortal('files', 'playlists');
    assert.equal(replay?.route, 'playlists');
    assert.equal(replay?.crossRoute, true);
    history.markShown('playlists');

    // playlists -> files 应该只退一次回到 files，而不是两次
    const backAgain = history.step(-1);
    assert.equal(backAgain?.route, 'files');
    assert.equal(history.canBack.value, false);
});


/**
 * 回归：左轨首次进入片库时，轨道上只有 Shell 塞的通用 `kind:'route'` 占位节点。
 * 占位节点不认识片库 payload 的形状，`snapshotTrack` 却照样把字段 merge 到它的 payload 上；
 * 而恢复端只认 `kind:'library'` ⇒ 会表现为"回来不还原 + 前进后退没反应"。
 * 本页必须保证当前节点是本页 kind，并把占位节点上已记下的位置继承过来。
 */
test('片库轨道占位节点被本页节点接管后，往返仍取回 library payload', () => {
    const history = createGlobalHistory('library', {
        resolveDefaultTarget: (route) => ({
            kind: 'route',
            payload: { routeName: route, path: `/${route}`, title: route },
        }),
    });

    // 左轨进入：轨道为空 ⇒ Shell 塞通用 route 占位节点
    history.pushRailPortal('files', 'library');
    history.markShown('library');
    const placeholder = history.currentOf('library');
    assert.equal(placeholder?.kind, 'route');

    // 占位节点上被快照 merge 进了真实位置（这就是"字段在、kind 不对"）
    let scroll = 43856;
    history.registerTrack('library', { snapshot: () => ({ scrollY: scroll, cursorKey: 'TST-1274' }) });
    history.pushRailPortal('library', 'files');
    history.markShown('files');
    history.pushRailPortal('files', 'library');
    history.markShown('library');
    const carried = history.currentOf('library') as { payload: { scrollY?: number } };
    assert.equal(carried.payload.scrollY, 43856);

    // 页面侧接管：把位置继承进一个本页 kind 的节点
    history.pushInPage('library', {
        kind: 'library',
        payload: {
            tab: 'works',
            filterJson: '{}',
            scrollY: 43856,
            cursorKey: 'TST-1274',
        },
    });
    history.markShown('library');

    // 之后任意往返，取回的都是 library kind
    scroll = 50000;
    history.pushRailPortal('library', 'files');
    history.markShown('files');
    history.pushRailPortal('files', 'library');
    history.markShown('library');
    const back = history.currentOf('library');
    assert.equal(back?.kind, 'library');
    assert.equal((back as { payload: { scrollY: number } }).payload.scrollY, 50000);
});

test('peekBack 只问不移动游标（页面判断该不该把这一步交给历史）', () => {
    const history = createGlobalHistory('library');
    history.pushInPage('library', {
        kind: 'library',
        payload: { tab: 'works', filterJson: '{}', scrollY: 0, cursorKey: '' },
    });
    history.markShown('library');
    history.pushInPage('library', {
        kind: 'library',
        payload: { tab: 'works', filterJson: '{}', scrollY: 900, cursorKey: 'k2', actorId: 'a2' },
    });
    history.markShown('library');

    const peek = history.peekBack('library');
    assert.equal(peek?.kind, 'library');
    assert.equal((peek as { payload: { scrollY: number } }).payload.scrollY, 0);
    // 游标不许动：peek 之后 current 仍是主页那条
    const still = history.currentOf('library');
    assert.equal((still as { payload: { actorId?: string } }).payload.actorId, 'a2');
});
