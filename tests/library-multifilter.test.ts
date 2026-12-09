/**
 * Phase 2 · P2-T2：后端多维聚合检索单测。
 *
 * 覆盖：
 * - tags / actors 的 AND 与 OR
 * - years / studios / series / directors 单值维度 OR 与跨维度 AND
 * - bio_json 坏 JSON 容错、仅含 sizeRaw 老记录的罩杯（含全角 ｆ / Fカップ / 罩杯）与身高/三围命中
 * - tag.name / 别名双口径命中归一化 work_tags
 * - onlineOnly 与 missingActorsOnly 过滤
 * - q + pinyinActorIds 协同检索
 * - 两段水合切片与排序（空 release_date 排末尾）
 * - POST /library/actors/query 作品维度反查演员与 GET /library/facets 字典聚合
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initLibraryDb, closeLibraryDb, getLibraryDb } from '../electron/server/repos/libraryDb';
import { initCacheDb, closeCacheDb, insertCache, CACHE_VERSION } from '../electron/server/repos/cacheRepo';
import { refreshLocationIndex } from '../electron/server/services/locationIndex';
import { upsertWorkAndActors, upsertActorProfile } from '../electron/server/repos/libraryRepo';
import { parseActorBodyMetrics } from '../electron/server/repos/libraryQuery';
import { createLibraryRoutes } from '../electron/server/routes/library';
import { createRouteTable } from '../electron/server/routes/types';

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

async function withTempDb(fn: () => Promise<void>): Promise<void> {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-p2t2-multifilter-'));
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

const cacheDoc = (serial: string, relPath: string, dirs: string[], names: string[]) => ({
    v: CACHE_VERSION,
    serial,
    relPath,
    mode: 'cover' as const,
    count: dirs.length,
    create_at: '',
    data: dirs.map((d, i) => ({
        dir: d,
        name: names[i],
        isDirectory: false,
        type: 'work' as const,
        size: 1,
        files: [{ name: `${names[i]}.mp4`, size: 1 }],
    })) as any,
});

test('parseActorBodyMetrics：坏 JSON 容错 + sizeRaw 兜底 + 全半角罩杯归一', () => {
    assert.deepEqual(parseActorBodyMetrics(null), {
        heightCm: null,
        bustCm: null,
        waistCm: null,
        hipCm: null,
        cup: null,
    });
    assert.deepEqual(parseActorBodyMetrics('{invalid json'), {
        heightCm: null,
        bustCm: null,
        waistCm: null,
        hipCm: null,
        cup: null,
    });
    assert.deepEqual(
        parseActorBodyMetrics(JSON.stringify({ sizeRaw: 'T163 / B88(ｆカップ) / W58 / H86' })),
        {
            heightCm: 163,
            bustCm: 88,
            waistCm: 58,
            hipCm: 86,
            cup: 'F',
        },
    );
    assert.deepEqual(
        parseActorBodyMetrics(JSON.stringify({ sizeRaw: '158cm B84(Ｇ罩杯) W57 H85' })),
        {
            heightCm: 158,
            bustCm: 84,
            waistCm: 57,
            hipCm: 85,
            cup: 'G',
        },
    );
    assert.deepEqual(
        parseActorBodyMetrics(JSON.stringify({ heightCm: '166', bustCm: 90, waistCm: '59', hipCm: 88, cup: 'ｈ' })),
        {
            heightCm: 166,
            bustCm: 90,
            waistCm: 59,
            hipCm: 88,
            cup: 'H',
        },
    );
});

test('多维作品检索：tags/actors AND↔OR、单值维度 OR、双口径 tag.name、onlineOnly、missingActorsOnly 与排序', async () => {
    await withTempDb(async () => {
        const call = makeRoutes([{ serial: 'ON111', root: 'H:/' }]);

        await insertCache(cacheDoc('ON111', '影片', ['影片/WORK-001', '影片/WORK-002'], ['WORK-001', 'WORK-002']));
        await insertCache(cacheDoc('OFF222', '离线', ['离线/WORK-003', '离线/WORK-004'], ['WORK-003', 'WORK-004']));
        await refreshLocationIndex();

        await upsertWorkAndActors({
            workKey: 'WORK-001',
            title: '星光第一部',
            releaseDate: '2024-03-10',
            studio: 'S1',
            series: 'SerA',
            director: 'DirX',
            tags: ['美臀', '单体作品'],
            actors: [{ name: '三上悠亚' }, { name: '桥本有菜' }],
            metaSource: 'javbus',
            markMetaComplete: true,
        });
        await upsertWorkAndActors({
            workKey: 'WORK-002',
            title: '第二部无日期',
            releaseDate: null,
            studio: 'MOODYZ',
            series: 'SerB',
            director: 'DirY',
            tags: ['单体作品'],
            actors: [{ name: '三上悠亚' }],
            metaSource: 'javbus',
            markMetaComplete: true,
        });
        await upsertWorkAndActors({
            workKey: 'WORK-003',
            title: '离线作品',
            releaseDate: '2023-08-01',
            studio: 'S1',
            series: 'SerA',
            director: 'DirX',
            tags: ['美臀'],
            actors: [{ name: '桥本有菜' }],
            metaSource: 'javbus',
            markMetaComplete: true,
        });
        await upsertWorkAndActors({
            workKey: 'WORK-004',
            title: '缺演员作品',
            releaseDate: '2022-01-05',
            studio: 'IDEA',
            tags: ['企划'],
            actors: [],
            metaSource: 'javbus',
            markMetaComplete: true,
        });

        // 查出 actorId 与 tags 展示名
        const facetsRes = await call('GET', '/library/facets');
        assert.equal(facetsRes.status, 200);
        const facets = facetsRes.body.data;
        const mika = facets.actors.find((a: any) => a.canonicalName === '三上悠亚');
        const arina = facets.actors.find((a: any) => a.canonicalName === '桥本有菜');
        assert.ok(mika && arina);

        // 1. tags 双口径（传 tags 表展示名 / 别名都能命中 work_tags）+ AND/OR
        const tagAnd = await call('POST', '/library/works/query', {}, {
            filter: { tags: { values: ['美臀', '单体作品'], mode: 'all' } },
        });
        assert.deepEqual(tagAnd.body.data.items.map((x: any) => x.workKey), ['WORK-001']);

        const tagOr = await call('POST', '/library/works/query', {}, {
            filter: { tags: { values: ['美臀', '企划'], mode: 'any' } },
        });
        assert.deepEqual(tagOr.body.data.items.map((x: any) => x.workKey), ['WORK-001', 'WORK-003', 'WORK-004']);

        // 2. actors AND vs OR
        const actorAnd = await call('POST', '/library/works/query', {}, {
            filter: { actors: { values: [mika.actorId, arina.actorId], mode: 'all' } },
        });
        assert.deepEqual(actorAnd.body.data.items.map((x: any) => x.workKey), ['WORK-001']);

        const actorOr = await call('POST', '/library/works/query', {}, {
            filter: { actors: { values: [mika.actorId, arina.actorId], mode: 'any' } },
        });
        assert.equal(actorOr.body.data.total, 3);

        // 3. 年份 / 厂商 OR 语义 + 空 release_date 排末尾
        const studioOr = await call('POST', '/library/works/query', {}, {
            filter: { studios: ['S1', 'MOODYZ'] },
            sort: 'release_desc',
        });
        assert.deepEqual(
            studioOr.body.data.items.map((x: any) => x.workKey),
            ['WORK-001', 'WORK-003', 'WORK-002'],
        );

        const yearOr = await call('POST', '/library/works/query', {}, {
            filter: { years: ['2024', '2022'] },
        });
        assert.deepEqual(yearOr.body.data.items.map((x: any) => x.workKey), ['WORK-001', 'WORK-004']);

        // 4. onlineOnly
        const onlineOnly = await call('POST', '/library/works/query', {}, {
            filter: { onlineOnly: true },
        });
        assert.deepEqual(onlineOnly.body.data.items.map((x: any) => x.workKey), ['WORK-001', 'WORK-002']);
        assert.equal(onlineOnly.body.data.items[0].online, true);

        // 5. missingActorsOnly
        const missingOnly = await call('POST', '/library/works/query', {}, {
            filter: { missingActorsOnly: true },
        });
        assert.deepEqual(missingOnly.body.data.items.map((x: any) => x.workKey), ['WORK-004']);

        // 6. q + pinyinActorIds 协同检索
        const byPinyin = await call('POST', '/library/works/query', {}, {
            filter: { q: 'ssy', pinyinActorIds: [mika.actorId] },
        });
        assert.deepEqual(byPinyin.body.data.items.map((x: any) => x.workKey), ['WORK-001', 'WORK-002']);

        // 7. 分页切片
        const sliced = await call('POST', '/library/works/query', {}, {
            sort: 'work_key_asc',
            offset: 1,
            limit: 2,
        });
        assert.equal(sliced.body.data.total, 4);
        assert.deepEqual(sliced.body.data.items.map((x: any) => x.workKey), ['WORK-002', 'WORK-003']);
    });
});

test('身材过滤 + 坏 bio_json 容错 + 作品维度反查演员 + facets 统计', async () => {
    await withTempDb(async () => {
        const call = makeRoutes([]);

        await upsertWorkAndActors({
            workKey: 'BODY-001',
            title: '高个 F 杯',
            releaseDate: '2024-05-01',
            studio: 'S1',
            tags: ['单体作品'],
            actors: [{ name: '身材甲' }],
            metaSource: 'javbus',
            markMetaComplete: true,
        });
        await upsertWorkAndActors({
            workKey: 'BODY-002',
            title: '坏JSON演员作品',
            releaseDate: '2024-04-01',
            studio: 'MOODYZ',
            tags: ['企划'],
            actors: [{ name: '坏数据乙' }],
            metaSource: 'javbus',
            markMetaComplete: true,
        });
        await upsertActorProfile({
            canonicalName: '身材丙',
            gender: 'female',
            bio: { heightCm: '152', cup: 'C', bustCm: '82', waistCm: '56', hipCm: '83' },
        });

        const conn = getLibraryDb();
        // 老记录仅有 sizeRaw（全角 ｆ / カップ），以及另一行直接写死坏 JSON
        conn.prepare('UPDATE actors SET bio_json = ? WHERE canonical_name = ?')
            .run(JSON.stringify({ sizeRaw: 'T168 / B90(ｆカップ) / W59 / H88' }), '身材甲');
        conn.prepare('UPDATE actors SET bio_json = ? WHERE canonical_name = ?')
            .run('{broken-json-row', '坏数据乙');

        // 1. 全角 ｆ + 身高范围过滤作品，坏 JSON 行不得让 SQL/接口崩溃
        const worksByBody = await call('POST', '/library/works/query', {}, {
            filter: {
                actorBody: {
                    cups: ['F'],
                    heightCm: { min: 165, max: 175 },
                },
            },
        });
        assert.equal(worksByBody.status, 200);
        assert.deepEqual(worksByBody.body.data.items.map((x: any) => x.workKey), ['BODY-001']);

        // 2. 反向从厂商过滤演员
        const actorsByStudio = await call('POST', '/library/actors/query', {}, {
            scope: 'wall',
            filter: { studios: ['MOODYZ'] },
        });
        assert.equal(actorsByStudio.status, 200);
        assert.deepEqual(actorsByStudio.body.data.actors.map((a: any) => a.canonicalName), ['坏数据乙']);

        // 3. 演员自身身材过滤
        const actorsByCup = await call('POST', '/library/actors/query', {}, {
            scope: 'wall',
            filter: { actorBody: { cups: ['C'], heightCm: { max: 155 } } },
        });
        assert.deepEqual(actorsByCup.body.data.actors.map((a: any) => a.canonicalName), ['身材丙']);

        // 4. facets 含 sizeRaw 归一后的罩杯与范围
        const facetsRes = await call('GET', '/library/facets');
        assert.equal(facetsRes.status, 200);
        const facets = facetsRes.body.data;
        assert.deepEqual(facets.cups.map((c: any) => c.value), ['C', 'F']);
        assert.deepEqual(facets.ranges.heightCm, { min: 152, max: 168 });
    });
});

test('Stage 1 查询缓存：跳页复用且写库后自动失效', async () => {
    await withTempDb(async () => {
        const call = makeRoutes([]);

        await upsertWorkAndActors({
            workKey: 'CACHE-001',
            title: '第一部',
            releaseDate: '2024-01-01',
            metaSource: 'javbus',
            markMetaComplete: true,
        });
        await upsertWorkAndActors({
            workKey: 'CACHE-002',
            title: '第二部',
            releaseDate: '2024-02-01',
            metaSource: 'javbus',
            markMetaComplete: true,
        });

        const p0 = await call('POST', '/library/works/query', {}, { sort: 'work_key_asc', offset: 0, limit: 1 });
        assert.equal(p0.body.data.total, 2);
        assert.deepEqual(p0.body.data.items.map((x: any) => x.workKey), ['CACHE-001']);

        // 命中 Stage 1 缓存切取第二页
        const p1 = await call('POST', '/library/works/query', {}, { sort: 'work_key_asc', offset: 1, limit: 1 });
        assert.equal(p1.body.data.total, 2);
        assert.deepEqual(p1.body.data.items.map((x: any) => x.workKey), ['CACHE-002']);

        // 写入新作品后 total_changes() 递增，Stage 1 自动失效并返回最新 total=3
        await upsertWorkAndActors({
            workKey: 'CACHE-003',
            title: '第三部',
            releaseDate: '2024-03-01',
            metaSource: 'javbus',
            markMetaComplete: true,
        });

        const afterWrite = await call('POST', '/library/works/query', {}, { sort: 'work_key_asc', offset: 2, limit: 1 });
        assert.equal(afterWrite.body.data.total, 3);
        assert.deepEqual(afterWrite.body.data.items.map((x: any) => x.workKey), ['CACHE-003']);
    });
});
