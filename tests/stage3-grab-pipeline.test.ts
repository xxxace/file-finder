/**
 * Stage 3 · Task 2：抓取模式分流 / 落库权限 / 补资料扫描
 *
 * 只替换两条边（站内抽取、封面字节判据），其余全跑真实实现：
 * 模式分流、`library.sqlite` 写入、命中缓存、job 进度都走生产代码。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initLibraryDb, closeLibraryDb, getLibraryDb } from '../electron/server/repos/libraryDb';
import { getWorkDetail, upsertWorkAndActors } from '../electron/server/repos/libraryRepo';
import { runGrab } from '../electron/server/assistant/pipelines/grab';
import type { GrabDeps, GrabRow } from '../electron/server/assistant/pipelines/grab';
import { createJob } from '../electron/server/assistant/stores/jobs';
import { evaluateMetadataDocs, type ScanTarget } from '../electron/server/assistant/pipelines/scan';
import type { ExtractedFields, SiteRule } from '../electron/server/assistant/stores/rules';
import type { FileInfo } from '../shared/contracts';

const RULE: SiteRule = {
    id: 'testsite',
    name: 'testsite',
    enabled: true,
    transport: 'browser',
    detailUrl: 'https://ex.test/{q}',
    capabilities: ['cover', 'metadata'],
    fields: {},
};

function target(workKey: string, dir = workKey): ScanTarget {
    return {
        kind: 'dir',
        dir: '',
        name: workKey,
        writeRel: `${dir}/${workKey}.jpg`,
        query: workKey,
        workRel: dir,
    };
}

async function withTempDb(fn: () => Promise<void>): Promise<void> {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-stage3-grab-'));
    try {
        await initLibraryDb(tmpDir);
        await fn();
    } finally {
        await closeLibraryDb();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

/** 用一份固定的"页面字段"跑一次抓取 */
async function runOnce(
    mode: 'cover' | 'face-replace',
    fields: ExtractedFields,
    targets: ScanTarget[],
    opts: { coverOk?: boolean; serial?: string; force?: boolean } = {},
): Promise<GrabRow[]> {
    const deps: GrabDeps = {
        extract: async () => ({ ok: true, data: fields, finalUrl: 'https://ex.test/detail' }),
        verify: async () => ({ ok: opts.coverOk !== false, urlBad: false, why: '测试替身' }),
    };
    const job = createJob<GrabRow>('grab', targets.length);
    await runGrab(targets, [RULE], job, os.tmpdir(), {
        mode,
        deps,
        force: opts.force === true,
        serial: opts.serial ?? 'TESTSERIAL',
    });
    return job.rows;
}

const FULL_FIELDS: ExtractedFields = {
    cover: 'https://ex.test/cover.jpg',
    title: '完整标题',
    actors: [{ name: '演员甲', link: 'https://ex.test/star/aa5' }],
    releaseDate: '2020/5/1',
    duration: '120分鐘',
    director: '监督',
    studio: '片商',
    series: '系列',
    tags: ['标签一', '标签二'],
    summary: '简介',
    imgCount: 1,
    sampleSrcs: [],
};

test('cover 模式：命中封面即 ok，并顺带把 10 字段与演员关系写入领域库', async () => {
    await withTempDb(async () => {
        const rows = await runOnce('cover', FULL_FIELDS, [target('TST-901')]);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].status, 'ok');
        assert.deepEqual(rows[0].source, { kind: 'remote', url: 'https://ex.test/cover.jpg' });
        assert.equal(rows[0].workKey, 'TST-901');
        assert.equal(rows[0].metadata?.studio, '片商');

        const work = getWorkDetail('TST-901');
        assert.ok(work, '补封面顺带入库');
        assert.equal(work.title, '完整标题');
        assert.equal(work.studio, '片商');
        assert.equal(work.releaseDate, '2020-05-01', '发行日期要归一化成 YYYY-MM-DD');
        assert.deepEqual(work.tags, ['标签一', '标签二']);
        assert.equal(work.actors.length, 1);
        assert.equal(work.actors[0].canonicalName, '演员甲');
        assert.ok(work.metaUpdatedAt, '字段齐 ⇒ 标记资料完整');
    });
});

test('cover 模式：封面验不过直接记为 bad-cover，绝不记命中也不继续传递下一站', async () => {
    await withTempDb(async () => {
        const rows = await runOnce('cover', FULL_FIELDS, [target('TST-902')], { coverOk: false });
        assert.equal(rows[0].status, 'bad-cover');
        assert.equal(getWorkDetail('TST-902'), null, '没命中就不该入库');
    });
});

test('face-replace（换封面）绝不写库、绝不覆盖已有资料与手动演员', async () => {
    await withTempDb(async () => {
        // 先正常入库一次，并手工绑一位演员
        await upsertWorkAndActors({
            workKey: 'TST-903',
            title: '原始标题',
            studio: '原始片商',
            actors: [{ name: '抓取演员', link: 'https://ex.test/star/aa4' }],
            metaSource: 'testsite',
            markMetaComplete: true,
        }, { serial: 'TESTSERIAL', relPath: 'TST-903', kind: 'work' });
        const before = getWorkDetail('TST-903');
        assert.ok(before);

        const rows = await runOnce('face-replace', { ...FULL_FIELDS, title: '换封面时抓到的标题' }, [target('TST-903')]);
        assert.equal(rows[0].status, 'ok', '换封面本身照常成功');

        const after = getWorkDetail('TST-903');
        assert.ok(after);
        assert.equal(after.title, before.title, '标题一个字都不能变');
        assert.equal(after.studio, before.studio);
        assert.deepEqual(
            after.actors.map(a => a.canonicalName),
            before.actors.map(a => a.canonicalName),
            '演员关系一个字都不能变',
        );
    });
});

test('scanMissingMetadata：只收"有脸 + 认得出番号 + 资料不全"的作品，认不出番号的不报', () => {
    const docs = new Map<string, FileInfo[]>([
        ['', [
            { dir: 'TST-910', name: 'TST-910', isDirectory: false, ext: 'jpg', type: 'work' },
            { dir: 'TST-720', name: 'TST-720', isDirectory: false, ext: 'jpg', type: 'work' },
            { dir: '随手拍的合集', name: '随手拍的合集', isDirectory: false, ext: 'jpg', type: 'work' },
            { dir: 'TST-721', name: 'TST-721', isDirectory: true, ext: '', type: 'folder', sig: 'abc' },
            { dir: '', name: 'TST-999', isDirectory: false, ext: 'mp4', type: 'video' },
        ]],
    ] as unknown as Map<string, FileInfo[]>);

    // TST-910 已有完整资料 ⇒ 不收；TST-720 没资料 ⇒ 收
    const known = new Map<string, number | null>([['TST-910', 1700000000000]]);
    const targets = evaluateMetadataDocs(docs, known);

    assert.deepEqual(targets.map(t => t.query), ['TST-720']);
    assert.equal(targets[0].workRel, 'TST-720');
    assert.equal(targets[0].writeRel, 'TST-720/TST-720.jpg');
});

test('scanMissingMetadata：meta_updated_at IS NULL 的老片也算"要补"', () => {
    const docs = new Map<string, FileInfo[]>([
        ['', [
            { dir: 'TST-911', name: 'TST-911', isDirectory: false, ext: 'jpg', type: 'work' },
        ]],
    ] as unknown as Map<string, FileInfo[]>);
    const known = new Map<string, number | null>([['TST-911', null]]);
    assert.equal(evaluateMetadataDocs(docs, known).length, 1);
});

test('重复抓封面入库不会删掉 manual 演员（Review Focus #3）', async () => {
    await withTempDb(async () => {
        const db = getLibraryDb();
        // 先抓一次（scraped 演员）
        await runOnce('cover', FULL_FIELDS, [target('TST-912')]);
        // 手工绑一位
        const { assignManualActors } = await import('../electron/server/repos/libraryRepo');
        const [manualId] = await assignManualActors('TST-912', [], ['手工补的演员']);
        // 再抓一次（`force` 绕开命中缓存 —— 否则第二次会直接复用第一次的 payload）
        await runOnce('cover', { ...FULL_FIELDS, title: '第二次标题' }, [target('TST-912')], { force: true });

        const work = getWorkDetail('TST-912');
        assert.ok(work);
        assert.equal(work.title, '第二次标题');
        const ids = work.actors.map(a => a.actorId);
        assert.ok(ids.includes(manualId), 'manual 关系必须留着');
        assert.equal(
            work.actors.find(a => a.actorId === manualId)?.source,
            'manual',
        );
        const cnt = (db.prepare('SELECT COUNT(*) AS c FROM work_actors WHERE work_key = ?').get('TST-912') as { c: number }).c;
        assert.equal(cnt, 2);
    });
});

test('单站执行：多个已启用站点时只打单个站点（优先 javbus），失败不传递下一站', async () => {
    await withTempDb(async () => {
        const tried: string[] = [];
        const otherSite: SiteRule = { ...RULE, id: 'other-site', name: 'other-site' };
        const javbusSite: SiteRule = { ...RULE, id: 'javbus', name: 'javbus' };
        const thirdSite: SiteRule = { ...RULE, id: 'third-site', name: 'third-site' };
        const deps: GrabDeps = {
            extract: async (rule) => {
                tried.push(rule.id);
                return { ok: false, err: 'http', httpStatus: 404 };
            },
        };

        const job = createJob<GrabRow>('grab', 1);
        await runGrab([target('TST-951')], [otherSite, javbusSite, thirdSite], job, os.tmpdir(), {
            mode: 'cover',
            deps,
            force: true,
        });

        assert.deepEqual(tried, ['javbus']);
        assert.equal(job.rows.length, 1);
        assert.equal(job.rows[0].status, 'no-match');
        assert.equal(job.rows[0].hitSite, null);
    });
});

test('单站执行：非 javbus 的多个启用站点也只试第一个，失败直接结束', async () => {
    await withTempDb(async () => {
        const tried: string[] = [];
        const siteA: SiteRule = { ...RULE, id: 'site-a', name: 'site-a' };
        const siteB: SiteRule = { ...RULE, id: 'site-b', name: 'site-b' };
        const deps: GrabDeps = {
            extract: async (rule) => {
                tried.push(rule.id);
                if (rule.id === 'site-b') {
                    return { ok: true, data: FULL_FIELDS, finalUrl: 'https://ex.test/b' };
                }
                return { ok: false, err: 'http', httpStatus: 404 };
            },
        };

        const job = createJob<GrabRow>('grab', 1);
        await runGrab([target('TST-952')], [siteA, siteB], job, os.tmpdir(), {
            mode: 'cover',
            deps,
            force: true,
        });

        assert.deepEqual(tried, ['site-a']);
        assert.equal(job.rows.length, 1);
        assert.equal(job.rows[0].status, 'no-match');
    });
});
