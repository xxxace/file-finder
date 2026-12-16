import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { closeLibraryDb, initLibraryDb } from '../electron/server/repos/libraryDb';
import { getWorkDetail, upsertWorkAndActors } from '../electron/server/repos/libraryRepo';
import { isFullWork, mergeDrafts, toMergedWorkInput } from '../electron/server/assistant/scrape/merge';
import {
    normalizeCachedMetadata,
    normalizeReleaseDate,
    normDuration,
    sanitizeExtractedFields,
    toAbsoluteUrl,
} from '../electron/server/assistant/scrape/normalize';
import type { WorkDraft } from '../electron/server/assistant/scrape/types';

test('normDuration 兼容多语言格式且无法识别时保留原值', () => {
    assert.equal(normDuration('71 minute(s)'), '71 分钟');
    assert.equal(normDuration('100 min'), '100 分钟');
    assert.equal(normDuration('150 分鍾'), '150 分钟');
    assert.equal(normDuration('90 分钟'), '90 分钟');
    assert.equal(normDuration('02:15:00'), '02:15:00');
    assert.equal(normDuration('   '), undefined);
});

test('normalizeReleaseDate 与 toAbsoluteUrl 规范化输入', () => {
    assert.equal(normalizeReleaseDate('2024/1/5'), '2024-01-05');
    assert.equal(normalizeReleaseDate('2024年12月3日'), '2024-12-03');
    assert.equal(toAbsoluteUrl('//c0.jdbstatic.com/covers/ab/abc.jpg'), 'https://c0.jdbstatic.com/covers/ab/abc.jpg');
    assert.equal(toAbsoluteUrl('/covers/ab/abc.jpg', 'https://javdb.com'), 'https://javdb.com/covers/ab/abc.jpg');
    assert.equal(toAbsoluteUrl('data:image/png;base64,xxx', 'https://javdb.com'), undefined);
});

test('sanitizeExtractedFields 剥离 publisher/code 并规范化缓存旧记录', () => {
    const clean = sanitizeExtractedFields(
        {
            title: '  Title A  ',
            duration: '120 minute(s)',
            releaseDate: '2025/2/8',
            cover: '//c0.jdbstatic.com/covers/aa/aa123.jpg',
            publisher: 'ShouldNotLeak',
            code: 'AA-123',
            tags: ['Drama', 'Drama', 'Single'],
            actors: [{ name: 'Alice', link: '/actors/a1', gender: 'female' }],
        },
        { origin: 'https://javdb.com' },
    );

    assert.equal('publisher' in clean, false);
    assert.equal('code' in clean, false);
    assert.equal(clean.title, 'Title A');
    assert.equal(clean.duration, '120 分钟');
    assert.equal(clean.releaseDate, '2025-02-08');
    assert.equal(clean.cover, 'https://c0.jdbstatic.com/covers/aa/aa123.jpg');
    assert.deepEqual(clean.tags, ['Drama', 'Single']);

    const fromLegacyCache = normalizeCachedMetadata({
        title: 'Legacy',
        duration: '95 分鍾',
        releaseDate: '2022.4.9',
        publisher: 'OldPub',
    });
    assert.ok(fromLegacyCache);
    assert.equal(fromLegacyCache.duration, '95 分钟');
    assert.equal(fromLegacyCache.releaseDate, '2022-04-09');
    assert.equal('publisher' in fromLegacyCache, false);
});

test('mergeDrafts 按权重补空、去重聚合演员与标签并单次原子落库', async () => {
    const anonDraft: WorkDraft = {
        primarySite: 'javbus',
        publisher: null,
        fieldSources: { title: 'javbus', cover: 'javbus' },
        fields: {
            title: 'Sample Title',
            cover: 'https://javbus.test/cover.jpg',
            releaseDate: '2024/05/01',
            actors: [{ name: '河北彩花', gender: 'unknown' }],
            tags: ['A', 'B'],
            imgCount: 0,
            sampleSrcs: [],
        },
    };
    const javdbDraft: WorkDraft = {
        primarySite: 'javdb',
        publisher: 'S1 Pub',
        fieldSources: { duration: 'javdb', studio: 'javdb' },
        fields: {
            title: 'JavDB Title',
            duration: '120 minute(s)',
            director: 'Dir X',
            studio: 'S1',
            series: 'Series Y',
            actors: [
                { name: '河北彩花', link: '/actors/k1', gender: 'female' },
                { name: '男优B', link: '/actors/m1', gender: 'male' },
            ],
            tags: ['B', 'C'],
            imgCount: 0,
            sampleSrcs: [],
        },
    };

    const merged = mergeDrafts([javdbDraft, anonDraft], {
        providerWeights: { javbus: 100, javdb: 50 },
    });

    assert.equal(merged.primarySite, 'javbus');
    assert.equal(merged.fields.title, 'Sample Title');
    assert.equal(merged.fields.duration, '120 分钟');
    assert.equal(merged.fields.releaseDate, '2024-05-01');
    assert.equal(merged.fields.studio, 'S1');
    assert.equal(merged.publisher, 'S1 Pub');
    assert.equal('publisher' in merged.fields, false);
    assert.deepEqual(merged.fields.tags, ['A', 'B', 'C']);
    assert.equal(merged.fields.actors?.length, 2);
    assert.equal(merged.fields.actors?.[0].gender, 'female');
    assert.equal(merged.fields.actors?.[0].link, '/actors/k1');
    assert.equal(merged.actorSources[0].siteId, 'javdb');
    assert.equal(isFullWork(merged.fields), true);
    assert.equal(isFullWork({ ...merged.fields, series: undefined }), false);

    // 验证转换后的 input 写入 libraryRepo 时严格遵守 manual_fields_json 保护
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-merge-db-'));
    try {
        await initLibraryDb(tmpDir);
        await upsertWorkAndActors({
            workKey: 'SSIS-900',
            title: 'Hand Edited Title',
            metaSource: 'manual',
            markMetaComplete: false,
        });
        // 手动加锁 title
        const { getLibraryDb } = await import('../electron/server/repos/libraryDb');
        getLibraryDb()
            .prepare('UPDATE works SET manual_fields_json = ? WHERE work_key = ?')
            .run(JSON.stringify(['title']), 'SSIS-900');

        await upsertWorkAndActors(toMergedWorkInput('SSIS-900', merged));
        const detail = getWorkDetail('SSIS-900');
        assert.ok(detail);
        assert.equal(detail.title, 'Hand Edited Title');
        assert.equal(detail.duration, '120 分钟');
        assert.equal(detail.actors.length, 2);
    } finally {
        await closeLibraryDb();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});
