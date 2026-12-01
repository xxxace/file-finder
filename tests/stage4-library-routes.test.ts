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
import { initLibraryDb, closeLibraryDb } from '../electron/server/libraryDb';
import { initCacheDb, closeCacheDb } from '../electron/server/nedb';
import {
    assignManualActors, getActorDetail, getWorkDetail, importActorAliases,
    resolveOrCreateActor, upsertWorkAndActors,
} from '../electron/server/libraryRepo';
import { createLibraryRoutes, locationPath } from '../electron/server/libraryRoutes';
import type { WorkLocationRecord } from '../electron/server/libraryRepo';

interface FakeRes {
    status: number;
    body: any;
    writeHead: (code: number) => void;
    end: (chunk?: string) => void;
}

function makeRoutes(drives: Array<{ serial: string; root: string }>) {
    const routes = createLibraryRoutes({
        dataDir: os.tmpdir(),
        drives: async () => drives,
        sendJson: ((res: any, body: unknown, status?: number) => {
            res.status = status ?? 200;
            res.body = body;
        }) as any,
    });
    const byPath = new Map(routes);
    return async (method: string, pathname: string, query: Record<string, string> = {}, body?: unknown) => {
        const handler = byPath.get(pathname);
        assert.ok(handler, `路由不存在：${pathname}`);
        const res: FakeRes = { status: 0, body: null, writeHead: () => {}, end: () => {} };
        const params = new URLSearchParams(query);
        await handler({ method, params, body } as any, res as any);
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

const LOC: WorkLocationRecord = { serial: 'AAA11111', relPath: '影片/TST-901', kind: 'work', lastSeenAt: 1 };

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
        assert.equal(all.body.actors.length >= 1, true);

        // 显式导入的别名也要能搜到同一位（不依赖内置种子表里恰好有哪几组）
        await importActorAliases([{ canonical: '演员乙', alias: '乙乙别名' }]);
        const byAlias = await call('GET', '/library/actors', { q: '乙乙别名' });
        assert.equal(byAlias.body.actors.length, 1);
        assert.equal(byAlias.body.actors[0].canonicalName, '演员乙');
        assert.equal(byAlias.body.actors[0].avatarThumb, null, '还没头像 ⇒ null，前端回落占位');
    });
});

test('/library/actor 返回离线锚点路径与跨盘作品', async () => {
    await withTempDb(async () => {
        const call = makeRoutes([{ serial: 'AAA11111', root: 'H:/' }, { serial: 'BBB22222', root: 'G:/' }]);
        await upsertWorkAndActors({
            workKey: 'TST-910', title: '作品十', actors: [{ name: '演员丙' }],
            metaSource: 'javbus', markMetaComplete: true,
        }, { serial: 'AAA11111', relPath: '影片/TST-910', kind: 'work' });
        await upsertWorkAndActors({
            workKey: 'TST-911', title: '作品十一', actors: [{ name: '演员丙' }],
            metaSource: 'javbus', markMetaComplete: true,
        }, { serial: 'BBB22222', relPath: 'other/TST-911', kind: 'work' });
        // 再加一部盘不在线的
        await upsertWorkAndActors({
            workKey: 'TST-912', title: '离线作品', actors: [{ name: '演员丙' }],
            metaSource: 'javbus', markMetaComplete: true,
        }, { serial: 'CCC33333', relPath: 'x/TST-912', kind: 'work' });

        const actorId = getWorkDetail('TST-910')!.actors[0].actorId;
        const res = await call('GET', '/library/actor', { id: actorId });
        assert.equal(res.body.code, 200);
        const works = res.body.actor.works as Array<{ workKey: string; locations: Array<{ path: string; online: boolean }> }>;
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
        assert.equal(res.body.movedWorks, 1);
        assert.ok(res.body.addedAliases >= 1);
        assert.equal(getActorDetail(from), null);
        assert.equal(getWorkDetail('TST-600')!.actors[0].actorId, to);
        assert.ok(res.body.actor.aliases.some((a: any) => a.aliasRaw === '旧艺名'));
    });
});

test('/library/work/actors 绑定手动演员后，该片从「待分配」里消失', async () => {
    await withTempDb(async () => {
        const call = makeRoutes([]);
        await upsertWorkAndActors({
            workKey: 'TST-500', title: '没演员', actors: [], metaSource: 'javbus', markMetaComplete: true,
        });
        const before = await call('GET', '/library/works/missing-actors');
        assert.deepEqual(before.body.works.map((w: any) => w.workKey), ['TST-500']);

        const res = await call('POST', '/library/work/actors', {}, {
            workKey: 'TST-500', newActorNames: ['临时演员'],
        });
        assert.equal(res.body.code, 200);
        assert.equal(res.body.actorIds.length, 1);
        assert.equal(res.body.work.actors[0].canonicalName, '临时演员');

        const after = await call('GET', '/library/works/missing-actors');
        assert.equal(after.body.works.length, 0);
    });
});

test('/library/work 支持按 key 与按 (serial, relPath) 两种定位；没入库返回 work:null', async () => {
    await withTempDb(async () => {
        const call = makeRoutes([{ serial: 'AAA11111', root: 'H:/' }]);
        await upsertWorkAndActors({
            workKey: 'W-1', title: '按位置找', metaSource: 'javbus', markMetaComplete: true,
        }, { serial: 'AAA11111', relPath: 'a/W-1', kind: 'work' });

        const byKey = await call('GET', '/library/work', { key: 'W-1' });
        assert.equal(byKey.body.work.workKey, 'W-1');
        assert.equal(byKey.body.work.locations[0].path, 'H:/a/W-1');

        const byLocation = await call('GET', '/library/work', { serial: 'AAA11111', relPath: 'a/W-1' });
        assert.equal(byLocation.body.work.workKey, 'W-1');

        // 渲染层手上是**绝对路径**（在线盘）或**只读锚点**（离线盘），不是盘内相对路径。
        // 2026-11-28 之前这里直接拿原串比对 ⇒ 预览资料栏永远是空的（点卡进不到详情）。
        const byFullPath = await call('GET', '/library/work', { serial: 'AAA11111', relPath: 'H:/a/W-1' });
        assert.equal(byFullPath.body.work?.workKey, 'W-1', '绝对路径要能定位到');
        const byAnchor = await call('GET', '/library/work', { serial: 'AAA11111', relPath: '#AAA11111/a/W-1' });
        assert.equal(byAnchor.body.work?.workKey, 'W-1', '只读锚点要能定位到');

        // 前端**只传完整路径**（不猜 serial）—— 盘符换 serial 由服务端用盘表做
        const byDiskPath = await call('GET', '/library/work', { path: 'H:/a/W-1' });
        assert.equal(byDiskPath.body.work?.workKey, 'W-1', '只给 ?path= 也要能定位');
        const byAnchorPath = await call('GET', '/library/work', { path: '#AAA11111/a/W-1' });
        assert.equal(byAnchorPath.body.work?.workKey, 'W-1', '只给锚点 ?path= 也要能定位');
        const byUnknownRoot = await call('GET', '/library/work', { path: 'Z:/a/W-1' });
        assert.equal(byUnknownRoot.body.code, 400, '盘表里没有的盘符 ⇒ 定位不到（不是崩）');

        const notInLibrary = await call('GET', '/library/work', { key: 'NOPE-1' });
        assert.equal(notInLibrary.body.code, 200);
        assert.equal(notInLibrary.body.work, null, '没入库不是错误，预览层据此走纯图片路径');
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
        assert.equal(res.body.total >= 1, true);
        assert.ok(res.body.jobId, '应当返回任务 id 供前端轮询');
    });
});
