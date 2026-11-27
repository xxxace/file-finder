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
import { initLibraryDb, closeLibraryDb, getLibraryDb } from '../electron/server/libraryDb';
import { getWorkDetail, upsertWorkAndActors } from '../electron/server/libraryRepo';
import { runGrab } from '../electron/server/assistant/grab';
import type { GrabDeps, GrabRow } from '../electron/server/assistant/grab';
import { createJob } from '../electron/server/assistant/jobs';
import { evaluateMetadataDocs, type ScanTarget } from '../electron/server/assistant/scan';
import type { ExtractedFields, SiteRule } from '../electron/server/assistant/rules';
import type { FileInfo } from '../electron/server/index';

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
    mode: 'cover' | 'metadata' | 'face-replace',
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
    actors: [{ name: '演员甲', link: 'https://ex.test/star/a1' }],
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
        const rows = await runOnce('cover', FULL_FIELDS, [target('SSIS-001')]);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].status, 'ok');
        assert.deepEqual(rows[0].source, { kind: 'remote', url: 'https://ex.test/cover.jpg' });
        assert.equal(rows[0].workKey, 'SSIS-001');
        assert.equal(rows[0].metadata?.studio, '片商');

        const work = getWorkDetail('SSIS-001');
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

test('cover 模式：封面验不过就继续下一个站点，绝不记命中（沿用 bad-cover 语义）', async () => {
    await withTempDb(async () => {
        const rows = await runOnce('cover', FULL_FIELDS, [target('SSIS-002')], { coverOk: false });
        assert.equal(rows[0].status, 'bad-cover');
        assert.equal(getWorkDetail('SSIS-002'), null, '没命中就不该入库');
    });
});

test('metadata 模式：没有封面也算命中，更新 meta_updated_at 并记下盘上位置', async () => {
    await withTempDb(async () => {
        // 只有字段、没有封面：素人片/FC2 的真实形态
        const noCover: ExtractedFields = { ...FULL_FIELDS, cover: undefined };
        const rows = await runOnce('metadata', noCover, [target('FC2-PPV-123456', '素人/FC2-PPV-123456')], {
            serial: 'DISKX',
        });
        assert.equal(rows[0].status, 'ok');
        assert.equal(rows[0].source, undefined, '没有封面就没有字节来源');
        assert.equal(rows[0].coverUrl, null);

        const work = getWorkDetail('FC2-PPV-123456');
        assert.ok(work);
        assert.equal(work.director, '监督');
        assert.ok(work.metaUpdatedAt);
        assert.equal(work.locations.length, 1);
        assert.equal(work.locations[0].serial, 'DISKX');
        assert.equal(work.locations[0].relPath, '素人/FC2-PPV-123456');
    });
});

test('metadata 模式：只有标题（0 项详情）不算命中，不会浪费备用站点写一条空资料', async () => {
    await withTempDb(async () => {
        const onlyTitle: ExtractedFields = { title: '只有标题', imgCount: 0, sampleSrcs: [] };
        const rows = await runOnce('metadata', onlyTitle, [target('ABP-001')]);
        assert.equal(rows[0].status, 'no-match');
        assert.equal(getWorkDetail('ABP-001'), null);
    });
});

test('face-replace（换封面）绝不写库、绝不覆盖已有资料与手动演员', async () => {
    await withTempDb(async () => {
        // 先正常入库一次，并手工绑一位演员
        await upsertWorkAndActors({
            workKey: 'SSIS-003',
            title: '原始标题',
            studio: '原始片商',
            actors: [{ name: '抓取演员', link: 'https://ex.test/star/x1' }],
            metaSource: 'testsite',
            markMetaComplete: true,
        }, { serial: 'TESTSERIAL', relPath: 'SSIS-003', kind: 'work' });
        const before = getWorkDetail('SSIS-003');
        assert.ok(before);

        const rows = await runOnce('face-replace', { ...FULL_FIELDS, title: '换封面时抓到的标题' }, [target('SSIS-003')]);
        assert.equal(rows[0].status, 'ok', '换封面本身照常成功');

        const after = getWorkDetail('SSIS-003');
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
            { dir: 'SSIS-010', name: 'SSIS-010', isDirectory: false, ext: 'jpg', type: 'work' },
            { dir: 'IPX-020', name: 'IPX-020', isDirectory: false, ext: 'jpg', type: 'work' },
            { dir: '随手拍的合集', name: '随手拍的合集', isDirectory: false, ext: 'jpg', type: 'work' },
            { dir: 'IPX-021', name: 'IPX-021', isDirectory: true, ext: '', type: 'folder', sig: 'abc' },
            { dir: '', name: 'SSIS-099', isDirectory: false, ext: 'mp4', type: 'video' },
        ]],
    ] as unknown as Map<string, FileInfo[]>);

    // SSIS-010 已有完整资料 ⇒ 不收；IPX-020 没资料 ⇒ 收
    const known = new Map<string, number | null>([['SSIS-010', 1700000000000]]);
    const targets = evaluateMetadataDocs(docs, known);

    assert.deepEqual(targets.map(t => t.query), ['IPX-020']);
    assert.equal(targets[0].workRel, 'IPX-020');
    assert.equal(targets[0].writeRel, 'IPX-020/IPX-020.jpg');
});

test('scanMissingMetadata：meta_updated_at IS NULL 的老片也算"要补"', () => {
    const docs = new Map<string, FileInfo[]>([
        ['', [
            { dir: 'SSIS-011', name: 'SSIS-011', isDirectory: false, ext: 'jpg', type: 'work' },
        ]],
    ] as unknown as Map<string, FileInfo[]>);
    const known = new Map<string, number | null>([['SSIS-011', null]]);
    assert.equal(evaluateMetadataDocs(docs, known).length, 1);
});

test('重复补资料不会删掉 manual 演员（Review Focus #3）', async () => {
    await withTempDb(async () => {
        const db = getLibraryDb();
        // 先抓一次（scraped 演员）
        await runOnce('metadata', FULL_FIELDS, [target('SSIS-012')]);
        // 手工绑一位
        const { assignManualActors } = await import('../electron/server/libraryRepo');
        const [manualId] = await assignManualActors('SSIS-012', [], ['手工补的演员']);
        // 再抓一次（`force` 绕开命中缓存 —— 否则第二次会直接复用第一次的 payload）
        await runOnce('metadata', { ...FULL_FIELDS, title: '第二次标题' }, [target('SSIS-012')], { force: true });

        const work = getWorkDetail('SSIS-012');
        assert.ok(work);
        assert.equal(work.title, '第二次标题');
        const ids = work.actors.map(a => a.actorId);
        assert.ok(ids.includes(manualId), 'manual 关系必须留着');
        assert.equal(
            work.actors.find(a => a.actorId === manualId)?.source,
            'manual',
        );
        const cnt = (db.prepare('SELECT COUNT(*) AS c FROM work_actors WHERE work_key = ?').get('SSIS-012') as { c: number }).c;
        assert.equal(cnt, 2);
    });
});
