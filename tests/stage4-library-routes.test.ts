/**
 * Stage 4 · Task 1：`/library/*` 端点
 *
 * 用假 req/res 直接调路由处理器（它们就是 `[path, handler]` 元组），
 * 盘表注入一份假的 —— 不碰真盘，也不启动 HTTP 服务。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initLibraryDb, closeLibraryDb } from '../electron/server/repos/libraryDb';
import { initCacheDb, closeCacheDb, insertCache, CACHE_VERSION } from '../electron/server/repos/cacheRepo';
import { refreshLocationIndex } from '../electron/server/services/locationIndex';
import {
    assignManualActors, getActorDetail, getWorkDetail, importActorAliases,
    resolveOrCreateActor, upsertWorkAndActors,
} from '../electron/server/repos/libraryRepo';
import { createLibraryRoutes } from '../electron/server/routes/library';
import { createRouteTable } from '../electron/server/routes/types';
import { locationPath } from '../electron/server/services/workMedia';
import type { WorkLocationRecord } from '../electron/server/repos/libraryRepo';

interface FakeRes {
    status: number;
    body: any;
    writeHead: (code: number) => void;
    end: (chunk?: string) => void;
}

function makeRoutes(drives: Array<{ serial: string; root: string }>) {
    const sendJson = ((res: any, body: unknown, status?: number) => {
        res.status = status ?? 200;
        res.body = body;
    }) as any;
    const router = createRouteTable(sendJson);
    router.register(createLibraryRoutes({
        dataDir: os.tmpdir(),
        drives: async () => drives,
        sendJson,
    }));
    return async (method: string, pathname: string, query: Record<string, string> = {}, body?: unknown) => {
        assert.ok(router.has(pathname), `路由不存在：${pathname}`);
        const res: FakeRes = { status: 0, body: null, writeHead: () => {}, end: () => {} };
        const params = new URLSearchParams(query);
        await router.dispatch({ method, params, body } as any, res as any, pathname);
        return res;
    };
}

/**
 * 这两个路由现在会走 `relocateStaleWorkLocations → buildWorkIndex → loadMeta`（读 cache.sqlite），
 * 所以临时目录里**两个库都要搭**。只搭资料库的话，第一次读缓存库就抛「缓存库尚未初始化」——
 * 那是环境缺口，不是断言失败，会盖住后面真正的回归。
 * 传的是临时目录 ⇒ 不碰 `~/.file-finder`；`NODE_ENV=test` 已挡住"模块加载即初始化真实库"。
 */
async function withTempDb(fn: () => Promise<void>): Promise<void> {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-stage4-routes-'));
    try {
        await initLibraryDb(tmpDir);
        await initCacheDb(tmpDir);
        await fn();
    } finally {
        await closeCacheDb();
        await closeLibraryDb();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

const LOC: WorkLocationRecord = { serial: 'AAA11111', relPath: '影片/TST-901', kind: 'work' };

/** 一篇目录缓存文档：dirs / names 一一对应，条目形态就是"作品目录 + 里面一个视频" */
const cacheDoc = (serial: string, relPath: string, dirs: string[], names: string[]) => ({
    v: CACHE_VERSION, serial, relPath, mode: 'cover' as const,
    count: dirs.length, create_at: '',
    data: dirs.map((d, i) => ({
        dir: d, name: names[i], isDirectory: false, type: 'work' as const, size: 1,
        files: [{ name: 'v', size: 1 }],
    })) as any,
});

/** 种下位置（写缓存）—— 位置不再由 upsert 传入，而是从缓存派生 */
async function seedLocations(docs: Array<ReturnType<typeof cacheDoc>>): Promise<void> {
    for (const doc of docs) await insertCache(doc);
    await refreshLocationIndex();
}

test('locationPath：在线盘给真实路径，离线盘给只读锚点', () => {
    const online = locationPath(LOC, new Map([['AAA11111', 'H:/']]));
    assert.deepEqual(online, { path: 'H:/影片/TST-901', online: true });

    const offline = locationPath(LOC, new Map());
    assert.deepEqual(offline, { path: '#AAA11111/影片/TST-901', online: false });

    // 盘符不带斜杠也要拼对
    const noSlash = locationPath(LOC, new Map([['AAA11111', 'H:']]));
    assert.equal(noSlash.path, 'H:/影片/TST-901');
});

test('/library/actors 支持按名字/别名搜索，并下发头像缩略图键', async () => {
    await withTempDb(async () => {
        const call = makeRoutes([]);
        await upsertWorkAndActors({
            workKey: 'TST-901', title: 't', actors: [{ name: '演员乙' }],
            metaSource: 'javbus', markMetaComplete: true,
        });
        const all = await call('GET', '/library/actors');
        assert.equal(all.body.code, 200);
        assert.equal(all.body.data.actors.length >= 1, true);

        // 显式导入的别名也要能搜到同一位（不依赖内置种子表里恰好有哪几组）
        await importActorAliases([{ canonical: '演员乙', alias: '乙乙别名' }]);
        const byAlias = await call('GET', '/library/actors', { q: '乙乙别名' });
        assert.equal(byAlias.body.data.actors.length, 1);
        assert.equal(byAlias.body.data.actors[0].canonicalName, '演员乙');
        assert.equal(byAlias.body.data.actors[0].avatarThumb, null, '还没头像 ⇒ null，前端回落占位');
    });
});

test('/library/actor 返回离线锚点路径与跨盘作品', async () => {
    await withTempDb(async () => {
        const call = makeRoutes([{ serial: 'AAA11111', root: 'H:/' }, { serial: 'BBB22222', root: 'G:/' }]);
        await upsertWorkAndActors({
            workKey: 'TST-910', title: '作品十', actors: [{ name: '演员丙' }],
            metaSource: 'javbus', markMetaComplete: true,
        });
        await upsertWorkAndActors({
            workKey: 'TST-911', title: '作品十一', actors: [{ name: '演员丙' }],
            metaSource: 'javbus', markMetaComplete: true,
        });
        // 再加一部盘不在线的
        await upsertWorkAndActors({
            workKey: 'TST-912', title: '离线作品', actors: [{ name: '演员丙' }],
            metaSource: 'javbus', markMetaComplete: true,
        });
        await seedLocations([
            cacheDoc('AAA11111', '影片', ['影片/TST-910'], ['TST-910']),
            cacheDoc('BBB22222', 'other', ['other/TST-911'], ['TST-911']),
            cacheDoc('CCC33333', 'x', ['x/TST-912'], ['TST-912']),
        ]);

        const actorId = getWorkDetail('TST-910')!.actors[0].actorId;
        const res = await call('GET', '/library/actor', { id: actorId });
        assert.equal(res.body.code, 200);
        const works = res.body.data.actor.works as Array<{ workKey: string; locations: Array<{ path: string; online: boolean }> }>;
        assert.equal(works.length, 3);

        const byKey = new Map(works.map(w => [w.workKey, w.locations[0]]));
        assert.equal(byKey.get('TST-910')?.path, 'H:/影片/TST-910');
        assert.equal(byKey.get('TST-910')?.online, true);
        assert.equal(byKey.get('TST-911')?.path, 'G:/other/TST-911');
        const offline = byKey.get('TST-912');
        assert.equal(offline?.path, '#CCC33333/x/TST-912');
        assert.equal(offline?.online, false);
    });
});

test('/library/actors/merge 把两个演员收成一个，作品与别名一起迁走', async () => {
    await withTempDb(async () => {
        const call = makeRoutes([]);
        const from = resolveOrCreateActor(null, { name: '旧艺名' });
        const to = resolveOrCreateActor(null, { name: '新艺名' });
        await upsertWorkAndActors({
            workKey: 'TST-600', title: 'merge', metaSource: 'manual', markMetaComplete: true,
        });
        await assignManualActors('TST-600', [from]);

        const res = await call('POST', '/library/actors/merge', {}, { fromActorId: from, toActorId: to });
        assert.equal(res.body.code, 200);
        assert.equal(res.body.data.movedWorks, 1);
        assert.ok(res.body.data.addedAliases >= 1);
        assert.equal(getActorDetail(from), null);
        assert.equal(getWorkDetail('TST-600')!.actors[0].actorId, to);
        assert.ok(res.body.data.actor.aliases.some((a: any) => a.aliasRaw === '旧艺名'));
    });
});

test('/library/work/actors 绑定手动演员后，该片从「待分配」里消失', async () => {
    await withTempDb(async () => {
        const call = makeRoutes([]);
        await upsertWorkAndActors({
            workKey: 'TST-500', title: '没演员', actors: [], metaSource: 'javbus', markMetaComplete: true,
        });
        const before = await call('GET', '/library/works/missing-actors');
        assert.deepEqual(before.body.data.works.map((w: any) => w.workKey), ['TST-500']);

        const res = await call('POST', '/library/work/actors', {}, {
            workKey: 'TST-500', newActorNames: ['临时演员'],
        });
        assert.equal(res.body.code, 200);
        assert.equal(res.body.data.actorIds.length, 1);
        assert.equal(res.body.data.work.actors[0].canonicalName, '临时演员');

        const after = await call('GET', '/library/works/missing-actors');
        assert.equal(after.body.data.works.length, 0);
    });
});

test('/library/work 支持按 key 与按 (serial, relPath) 两种定位；没入库返回 work:null', async () => {
    await withTempDb(async () => {
        const call = makeRoutes([{ serial: 'AAA11111', root: 'H:/' }]);
        await upsertWorkAndActors({
            workKey: 'TST-950', title: '按位置找', metaSource: 'javbus', markMetaComplete: true,
        });
        await seedLocations([cacheDoc('AAA11111', 'a', ['a/TST-950'], ['TST-950'])]);

        const byKey = await call('GET', '/library/work', { key: 'TST-950' });
        assert.equal(byKey.body.data.work.workKey, 'TST-950');
        assert.equal(byKey.body.data.work.locations[0].path, 'H:/a/TST-950');

        const byLocation = await call('GET', '/library/work', { serial: 'AAA11111', relPath: 'a/TST-950' });
        assert.equal(byLocation.body.data.work.workKey, 'TST-950');

        // 渲染层手上是**绝对路径**（在线盘）或**只读锚点**（离线盘），不是盘内相对路径。
        // 2026-11-28 之前这里直接拿原串比对 ⇒ 预览资料栏永远是空的（点卡进不到详情）。
        const byFullPath = await call('GET', '/library/work', { serial: 'AAA11111', relPath: 'H:/a/TST-950' });
        assert.equal(byFullPath.body.data.work?.workKey, 'TST-950', '绝对路径要能定位到');
        const byAnchor = await call('GET', '/library/work', { serial: 'AAA11111', relPath: '#AAA11111/a/TST-950' });
        assert.equal(byAnchor.body.data.work?.workKey, 'TST-950', '只读锚点要能定位到');

        // 前端**只传完整路径**（不猜 serial）—— 盘符换 serial 由服务端用盘表做
        const byDiskPath = await call('GET', '/library/work', { path: 'H:/a/TST-950' });
        assert.equal(byDiskPath.body.data.work?.workKey, 'TST-950', '只给 ?path= 也要能定位');
        const byAnchorPath = await call('GET', '/library/work', { path: '#AAA11111/a/TST-950' });
        assert.equal(byAnchorPath.body.data.work?.workKey, 'TST-950', '只给锚点 ?path= 也要能定位');
        const byUnknownRoot = await call('GET', '/library/work', { path: 'Z:/a/TST-950' });
        assert.equal(byUnknownRoot.body.code, 400, '盘表里没有的盘符 ⇒ 定位不到（不是崩）');

        const notInLibrary = await call('GET', '/library/work', { key: 'NOPE-1' });
        assert.equal(notInLibrary.body.code, 200);
        assert.equal(notInLibrary.body.data.work, null, '没入库不是错误，预览层据此走纯图片路径');
    });
});

/**
 * 同一部片在几块盘各存一份时，资料必须共享（2026-12-02 业主 BUG）。
 *
 * 判据：`works.work_key` 就是归一化番号、天然跨盘唯一；`work_locations` 只是**懒登记**
 * 的位置缓存（只有扫过/写过那块盘才有行）。位置表没登记 ≠ 没资料 —— 必须回落到番号去认。
 * 反面同样要守：认不出番号、或库里根本没这条，都不许凭空造资料。
 */
test('/library/work 按番号跨盘共享：位置只在盘 A，盘 B / 盘 C 也要看得到资料', async () => {
    await withTempDb(async () => {
        const call = makeRoutes([
            { serial: 'AAA11111', root: 'H:/' },
            { serial: 'BBB22222', root: 'G:/' },
            { serial: 'CCC33333', root: 'I:/' },
        ]);
        // 只在盘 A 扫进缓存（盘 B / 盘 C 缓存里没有这部片）
        await upsertWorkAndActors({
            workKey: 'TST-101', title: '跨盘共享', metaSource: 'javbus', markMetaComplete: true,
        });
        await seedLocations([
            cacheDoc('AAA11111', 'videos/演员', ['videos/演员/TST-101'], ['TST-101']),
        ]);

        const onA = await call('GET', '/library/work', { path: 'H:/videos/演员/TST-101' });
        assert.equal(onA.body.data.work?.workKey, 'TST-101');

        const onB = await call('GET', '/library/work', { path: 'G:/temp/演员/TST-101' });
        assert.equal(onB.body.data.work?.workKey, 'TST-101', '盘 B 没登记位置，也要共享到资料');

        const onC = await call('GET', '/library/work', { path: 'I:/新建/演员/TST-101' });
        assert.equal(onC.body.data.work?.workKey, 'TST-101', '盘 C 同上');

        // 用户点的常常是作品目录里那张封面图 ⇒ 逐级解析要落到作品目录
        const onCover = await call('GET', '/library/work', { path: 'G:/temp/演员/TST-101/TST-101.jpg' });
        assert.equal(onCover.body.data.work?.workKey, 'TST-101', '封面图路径也要能认到作品');

        // `?serial&relPath` 与 `?path=` 两条路不许一宽一窄
        const bySerial = await call('GET', '/library/work', { serial: 'BBB22222', relPath: 'temp/演员/TST-101' });
        assert.equal(bySerial.body.data.work?.workKey, 'TST-101');

        // 反例① 目录名不像番号（演员目录）⇒ 不许猜
        const notCode = await call('GET', '/library/work', { path: 'G:/temp/演员' });
        assert.equal(notCode.body.code, 400, '认不出番号 ⇒ 定位不到（与改动前一致）');
        assert.equal(notCode.body.data, undefined);

        // 反例② 番号没入库 ⇒ 维持原行为，不凭空造资料
        const unknownCode = await call('GET', '/library/work', { path: 'G:/temp/演员/TST-999' });
        assert.equal(unknownCode.body.code, 400, '库里没这个番号就定位不到（与改动前一致）');
        assert.equal(unknownCode.body.data, undefined);
    });
});

/**
 * 兜底命中必须**只读**（2026-12-02 自查到的副作用）。
 *
 * 场景：位置只登记在盘 A，盘 A 上目录已改名（缓存里旧名解析不出），盘 B 有同一部片。
 * 从盘 B 打开时按番号兜底命中 —— 此时若顺手跑"位置自愈"，会把盘 A 的真实位置删掉、
 * 改写成盘 B。**打开一下就把库改坏**，不能接受。
 * 同一个用例守住另一半：盘 A 自己改名时，自愈仍要纠得回来（同盘唯一优先）。
 */
test('按番号兜底只读：打开盘 B 不得改掉盘 A 的位置；盘内改名仍能自愈', async () => {
    await withTempDb(async () => {
        const call = makeRoutes([
            { serial: 'AAA11111', root: 'H:/' },
            { serial: 'BBB22222', root: 'G:/' },
        ]);
        const locRows = (key: string) =>
            getWorkDetail(key)!.locations.map(l => `${l.serial}:${l.relPath}`);

        await upsertWorkAndActors(
            { workKey: 'TST-102', title: '只读', metaSource: 'javbus', markMetaComplete: true },
        );
        await seedLocations([
            cacheDoc('AAA11111', 'videos/演员', ['videos/演员/TST-102'], ['TST-102']),
            cacheDoc('BBB22222', 'temp/演员', ['temp/演员/TST-102'], ['TST-102']),
        ]);

        const onB = await call('GET', '/library/work', { path: 'G:/temp/演员/TST-102' });
        assert.equal(onB.body.data.work?.workKey, 'TST-102');
        assert.deepEqual(
            locRows('TST-102').sort(),
            ['AAA11111:videos/演员/TST-102', 'BBB22222:temp/演员/TST-102'],
            '两块盘的副本都要在 —— 以前那张手写的表只记一份',
        );

        // 盘内改名：目录名仍认得出番号（TST-103 [中字] ⇒ TST-103）⇒ 派生位置自动跟过去
        await upsertWorkAndActors(
            { workKey: 'TST-103', title: '改名跟随', metaSource: 'javbus', markMetaComplete: true },
        );
        await seedLocations([
            cacheDoc('AAA11111', 'videos/演员', ['videos/演员/TST-103 [中字]'], ['TST-103 [中字]']),
        ]);
        assert.deepEqual(locRows('TST-103'), ['AAA11111:videos/演员/TST-103 [中字]'],
            '改了目录名，位置不用任何人写回 —— 重算即自愈');
    });
});

test('参数校验：缺 id / 缺 workKey / 非法 method 都明确报错，不抛异常', async () => {
    await withTempDb(async () => {
        const call = makeRoutes([]);
        assert.equal((await call('GET', '/library/actor')).body.code, 400);
        assert.equal((await call('GET', '/library/actor', { id: 'nope' })).body.code, 404);
        assert.equal((await call('POST', '/library/work/actors', {}, {})).body.code, 400);
        assert.equal((await call('GET', '/library/work/actors')).body.code, 405);
    });
});

test('/library/actors/avatars/fill 没头像的演员会起任务（本模块不联网）', async () => {
    await withTempDb(async () => {
        const call = makeRoutes([]);
        resolveOrCreateActor(null, { name: '缺头像的人' });
        const res = await call('POST', '/library/actors/avatars/fill', {}, {});
        assert.equal(res.body.code, 200);
        assert.equal(res.body.data.total >= 1, true);
        assert.ok(res.body.data.jobId, '应当返回任务 id 供前端轮询');
    });
});

/**
 * 移出 / 恢复演员墙（2026-12-02）。
 *
 * 守的是四条判据，不是四个按钮：
 * ① 墙上与已移出**正好互补**（同一判据两面，不许各写一套）；
 * ② 手动移出的排在抓来的男演员前面；
 * ③ 按男演员移出的那条，恢复时性别一并退回未定 —— 否则"恢复"是白点；
 * ④ 参数不对明确报 400，不抛异常。
 */
test('/library/actor/wall-hidden：移出与恢复互逆，墙上与已移出正好互补', async () => {
    await withTempDb(async () => {
        const call = makeRoutes([]);
        await upsertWorkAndActors({
            workKey: 'TST-920',
            title: '一部片',
            actors: [{ name: '女方甲' }, { name: '女方乙' }, { name: '男方丙', gender: 'male' }],
            metaSource: 'javbus',
            markMetaComplete: true,
        });
        const idOf = (name: string) =>
            getWorkDetail('TST-920')!.actors.find(a => a.canonicalName === name)!.actorId;
        // 库里带内置种子演员 ⇒ 断言只看这一部片的三个名字，不跟种子表比
        const MINE = new Set(['女方甲', '女方乙', '男方丙']);
        const mineOf = (res: any): string[] =>
            (res.body.data.actors as any[]).map(a => a.canonicalName).filter((n: string) => MINE.has(n));

        // ① 默认：男演员不上墙
        assert.deepEqual(mineOf(await call('GET', '/library/actors')).sort(), ['女方乙', '女方甲']);
        const hidden0 = await call('GET', '/library/actors', { scope: 'hidden' });
        assert.deepEqual(mineOf(hidden0), ['男方丙']);
        assert.equal(hidden0.body.data.actors.find((a: any) => a.canonicalName === '男方丙').onWall, false,
            '抓来的男演员同样算"不在墙上"');

        // ② 标为女演员并移出：一次请求落两个事实
        const hide = await call('POST', '/library/actor/wall-hidden', {}, { actorId: idOf('女方乙'), hidden: true, gender: 'female' });
        assert.equal(hide.body.code, 200);
        const detail = await call('GET', '/library/actor', { id: idOf('女方乙') });
        assert.equal(detail.body.data.actor.gender, 'female');
        assert.equal(detail.body.data.actor.onWall, false);

        assert.deepEqual(mineOf(await call('GET', '/library/actors', { scope: 'hidden' })), ['女方乙', '男方丙'],
            '手动移出的排在抓来的男演员前面');

        // ③ 恢复男演员：一并撤掉男性标记，否则他站在墙上却仍被排除
        await call('POST', '/library/actor/wall-hidden', {}, { actorId: idOf('男方丙'), hidden: false });
        const male = await call('GET', '/library/actor', { id: idOf('男方丙') });
        assert.equal(male.body.data.actor.gender, 'unknown');
        assert.equal(male.body.data.actor.onWall, true);

        // ①（再验一次）两边加起来正好是这三个人，且不重叠
        const wallNames = mineOf(await call('GET', '/library/actors')).sort();
        const hiddenNames = mineOf(await call('GET', '/library/actors', { scope: 'hidden' }));
        assert.deepEqual(wallNames, ['女方甲', '男方丙']);
        assert.deepEqual(hiddenNames, ['女方乙']);
        assert.equal(new Set([...wallNames, ...hiddenNames]).size, 3, '互补：不重不漏');

        // ④ 参数校验
        assert.equal((await call('POST', '/library/actor/wall-hidden', {}, { actorId: 'x' })).body.code, 400);
        assert.equal((await call('POST', '/library/actor/wall-hidden', {}, { hidden: true })).body.code, 400);
        assert.equal((await call('POST', '/library/actor/wall-hidden', {}, { actorId: 'x', hidden: true, gender: 'x' as any })).body.code, 400);
    });
});

test('POST /library/actor/profile：缺省 aliases/gender 保留原值、标签数组往返、非法入参 400', async () => {
    await withTempDb(async () => {
        const call = makeRoutes([]);
        const createRes = await call('POST', '/library/actor/profile', {}, {
            canonicalName: '路由演员甲',
            gender: 'female',
            aliases: ['甲别名'],
            bio: { tags: ['标签一', '标签二'] },
        });
        assert.equal(createRes.body.code, 200);
        const id = createRes.body.data.actorId;

        // 编辑仅改名，不传 aliases 与 gender ⇒ 不能清空已有别名，也不能把 gender 覆盖成 unknown
        const editRes = await call('POST', '/library/actor/profile', {}, {
            actorId: id,
            canonicalName: '路由演员乙',
        });
        assert.equal(editRes.body.code, 200);
        const detail = getActorDetail(id)!;
        assert.equal(detail.gender, 'female', '未传 gender 不得覆盖原值');
        assert.ok(detail.aliases.some(a => a.aliasRaw === '甲别名'), '未传 aliases 不得清空已有别名');
        assert.deepEqual(JSON.parse(detail.bioJson ?? '{}').tags, ['标签一', '标签二']);

        // 名字全是标点 ⇒ 400
        const badName = await call('POST', '/library/actor/profile', {}, { canonicalName: '---' });
        assert.equal(badName.status, 400);
        assert.equal(badName.body.code, 400);
    });
});

test('GET /library/works/not-in-library + POST /library/work/meta + unlink 完整闭环', async () => {
    await withTempDb(async () => {
        const call = makeRoutes([{ serial: 'AAA11111', root: 'H:/' }]);
        await seedLocations([
            cacheDoc('AAA11111', 'videos', ['videos/SSIS-001', 'videos/SSIS-002'], ['SSIS-001', 'SSIS-002']),
        ]);

        const list0 = await call('GET', '/library/works/not-in-library');
        assert.deepEqual(list0.body.data.works.map((w: any) => w.workKey), ['SSIS-001', 'SSIS-002']);

        // 非法 patch / 空 patch 必须 400
        assert.equal((await call('POST', '/library/work/meta', {}, { workKey: 'SSIS-001', patch: [] })).body.code, 400);
        assert.equal((await call('POST', '/library/work/meta', {}, { workKey: 'SSIS-001', patch: {} })).status, 400);
        assert.equal((await call('POST', '/library/work/meta', {}, { workKey: 'SSIS-001', patch: { tags: 'not-array' } })).body.code, 400);

        // 从 bare-file 路径兜底推番号并建档（含 releaseDate / duration）
        const createRes = await call('POST', '/library/work/meta', {}, {
            fromPath: 'H:/videos/SSIS-001.mp4',
            patch: { title: '手补标题', releaseDate: '2024-05-01', duration: '120 分钟', tags: ['独占'] },
        });
        assert.equal(createRes.body.code, 200);
        assert.equal(createRes.body.data.workKey, 'SSIS-001');
        assert.deepEqual(createRes.body.data.manualFields, ['title', 'releaseDate', 'duration', 'tags']);

        // 编辑已有作品的 releaseDate（映射 release_date 列）
        const editRes = await call('POST', '/library/work/meta', {}, {
            workKey: 'SSIS-001',
            patch: { releaseDate: '2024-06-15' },
        });
        assert.equal(editRes.body.code, 200);
        assert.equal(getWorkDetail('SSIS-001')!.releaseDate, '2024-06-15');
        assert.equal(getWorkDetail('SSIS-001')!.duration, '120 分钟');

        const list1 = await call('GET', '/library/works/not-in-library');
        assert.deepEqual(list1.body.data.works.map((w: any) => w.workKey), ['SSIS-002'], '建档后应从未入库列表消失');

        // 绑定演员后用 /library/work/actors/unlink 解除关联
        await call('POST', '/library/work/actors', {}, { workKey: 'SSIS-001', newActorNames: ['解绑测试员'] });
        const aid = getWorkDetail('SSIS-001')!.actors[0].actorId;
        const unlinkRes = await call('POST', '/library/work/actors/unlink', {}, { workKey: 'SSIS-001', actorId: aid });
        assert.equal(unlinkRes.body.code, 200);
        assert.equal(getWorkDetail('SSIS-001')!.actors.length, 0);
    });
});

test('locationIndex：构建过程中发生缓存写入时不会吞掉 dirty 标志', async () => {
    await withTempDb(async () => {
        await insertCache(cacheDoc('AAA11111', 'v', ['v/TST-001'], ['TST-001']));
        // 故意不 await refreshLocationIndex 直接并发写入新缓存，验证 ensureLocationsReady 不会丢掉第二条
        const p1 = refreshLocationIndex();
        await insertCache(cacheDoc('AAA11111', 'v2', ['v2/TST-002'], ['TST-002']));
        await p1;
        const call = makeRoutes([{ serial: 'AAA11111', root: 'H:/' }]);
        const res = await call('GET', '/library/works/not-in-library');
        const keys = res.body.data.works.map((w: any) => w.workKey);
        assert.ok(keys.includes('TST-001'));
        assert.ok(keys.includes('TST-002'), '并发写入的 TST-002 不能因旧构建清 dirty 而丢失');
    });
});
