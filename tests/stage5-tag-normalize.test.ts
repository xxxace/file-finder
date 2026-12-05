import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initLibraryDb, closeLibraryDb, getLibraryDb } from '../electron/server/libraryDb';
import { buildTagTaxonomy, getTagTaxonomy, normalizeTagName } from '../electron/server/assistant/tagTaxonomy';
import { getWorkDetail, mergeLibrarySnapshot, upsertWorkAndActors } from '../electron/server/libraryRepo';
import type { LibraryBackupSnapshot } from '../electron/server/libraryRepo';

async function withTempDb(fn: () => Promise<void>): Promise<void> {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-tag-normalize-'));
    try {
        await initLibraryDb(tmpDir);
        await fn();
    } finally {
        await closeLibraryDb();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

function countWorkTags(workKey: string): number {
    const row = getLibraryDb()
        .prepare('SELECT COUNT(*) AS n FROM work_tags WHERE work_key = ?')
        .get(workKey) as { n: number };
    return Number(row.n);
}

const SAMPLE_TSV = [
    'javbus\t屁股\t屁股',
    'javbus\t美臀\t美臀',
    'javdb\t美臀\t屁股',
    'javbus\t美乳\t乳房',
    'javdb\t乳房\t乳房',
].join('\n');

test('词表：同一串文字跨站落到两个概念时，收编更多名字的那一组胜出', () => {
    const tax = buildTagTaxonomy(SAMPLE_TSV);
    // 「美臀」javbus 侧挂在「美臀」组、javdb 侧挂在「屁股」组；屁股组收了 2 个名字 ⇒ 归屁股
    assert.equal(tax.keyOf('美臀'), '屁股');
    assert.equal(tax.keyOf('屁股'), '屁股');
    assert.equal(tax.keyOf('美乳'), '乳房');
});

test('词表：显示名优先 javbus，再取更短的，结果与数据顺序无关', () => {
    const tax = buildTagTaxonomy(SAMPLE_TSV);
    assert.equal(tax.nameOf('屁股'), '屁股');
    assert.equal(tax.nameOf('乳房'), '美乳');
    // 两行的先后顺序换一下，结论必须一样
    const reversed = buildTagTaxonomy(SAMPLE_TSV.split('\n').reverse().join('\n'));
    assert.equal(reversed.nameOf('屁股'), '屁股');
    assert.equal(reversed.nameOf('乳房'), '美乳');
});

test('词表：真实词表能认出两站写法，词表外的名字原样独立成类型', () => {
    const tax = getTagTaxonomy();
    assert.equal(tax.keyOf('屁股'), tax.keyOf('美臀'));
    assert.equal(tax.nameOf(tax.keyOf('美臀')), '屁股');
    assert.equal(tax.keyOf('成熟的女人'), '熟女');
    assert.equal(tax.keyOf('巨乳'), '巨乳');
    assert.equal(tax.keyOf('某站自家活动标签'), '某站自家活动标签');
    assert.equal(tax.keyOf('   '), '');
    assert.equal(normalizeTagName('  4K  '), '4k');
});

test('upsertWorkAndActors：写 tags_json 的同时把归一结果落到三张表', async () => {
    await withTempDb(async () => {
        await upsertWorkAndActors({
            workKey: 'TAG-001',
            title: '归一测试',
            tags: ['美臀', '巨乳', '美臀'],
            metaSource: 'javbus',
            markMetaComplete: true,
        });

        const conn = getLibraryDb();
        const tagRows = conn
            .prepare('SELECT tag_key, name FROM tags ORDER BY tag_key')
            .all() as Array<{ tag_key: string; name: string }>;
        const keyOf = new Map(tagRows.map((r) => [r.tag_key, r.name]));
        assert.equal(keyOf.get('屁股'), '屁股', '美臀 归到 屁股');
        assert.equal(keyOf.get('巨乳'), '巨乳');

        const alias = conn
            .prepare("SELECT tag_key FROM tag_aliases WHERE alias_norm = '美臀'")
            .get() as { tag_key: string } | undefined;
        assert.equal(alias?.tag_key, '屁股', '原始串留在别名表里便于追溯');

        // 同一部片里两个原始串落到同一概念 ⇒ 只留一条；顺序保持站点给的次序
        assert.equal(countWorkTags('TAG-001'), 2);
        assert.deepEqual(getWorkDetail('TAG-001')!.tags, ['屁股', '巨乳']);
    });
});

test('getWorkDetail：tags 为空数组时清空归一结果，不残留上一版', async () => {
    await withTempDb(async () => {
        await upsertWorkAndActors({
            workKey: 'TAG-002',
            tags: ['巨乳', '4K'],
            metaSource: 'javbus',
            markMetaComplete: true,
        });
        assert.equal(countWorkTags('TAG-002'), 2);

        await upsertWorkAndActors({
            workKey: 'TAG-002',
            tags: [],
            metaSource: 'javbus',
            markMetaComplete: true,
        });
        assert.equal(countWorkTags('TAG-002'), 0);
        assert.deepEqual(getWorkDetail('TAG-002')!.tags, []);
    });
});

test('重开领域库：词表版本没变就不重算，改了版本则整体重算且不重复', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-tag-rebuild-'));
    try {
        await initLibraryDb(tmpDir);
        await upsertWorkAndActors({
            workKey: 'TAG-003',
            tags: ['美臀', '巨乳'],
            metaSource: 'javbus',
            markMetaComplete: true,
        });
        const before = getLibraryDb()
            .prepare('SELECT COUNT(*) AS n FROM work_tags')
            .get() as { n: number };
        const version = getLibraryDb()
            .prepare("SELECT value FROM library_meta WHERE key = 'tag_taxonomy_version'")
            .get() as { value: string } | undefined;
        assert.ok(version?.value, '词表版本要落 library_meta');

        // 同版本重开：不该动数据
        await initLibraryDb(tmpDir);
        const after = getLibraryDb()
            .prepare('SELECT COUNT(*) AS n FROM work_tags')
            .get() as { n: number };
        assert.equal(Number(after.n), Number(before.n));

        // 抹掉版本号 ⇒ 模拟词表更新：重算后行数不变（不重复、不丢）
        getLibraryDb().prepare('DELETE FROM library_meta').run();
        await initLibraryDb(tmpDir);
        const rebuilt = getLibraryDb()
            .prepare('SELECT COUNT(*) AS n FROM work_tags')
            .get() as { n: number };
        assert.equal(Number(rebuilt.n), Number(before.n));
        assert.deepEqual(getWorkDetail('TAG-003')!.tags, ['屁股', '巨乳']);
    } finally {
        await closeLibraryDb();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
});

test('快照合并：tags_json 变了，work_tags 跟着重算（唯一写入点，不留残渣）', async () => {
    await withTempDb(async () => {
        await upsertWorkAndActors({
            workKey: 'TAG-004',
            tags: ['巨乳'],
            metaSource: 'javbus',
            markMetaComplete: true,
        });

        const snapshot = {
            works: [
                {
                    work_key: 'TAG-004',
                    title: '快照标题',
                    release_date: null,
                    duration: null,
                    director: null,
                    studio: null,
                    series: null,
                    tags_json: JSON.stringify(['美臀', '4K']),
                    summary: null,
                    meta_source: 'javbus',
                    meta_updated_at: Date.now() + 1000,
                    created_at: Date.now(),
                },
            ],
            actors: [],
            actorAliases: [],
            actorSiteRefs: [],
            workActors: [],
            scrapeHits: [],
            workActorExclusions: [],
            actorMerges: [],
            actorAvatarCandidates: [],
        } as unknown as LibraryBackupSnapshot;

        await mergeLibrarySnapshot(snapshot);

        assert.deepEqual(getWorkDetail('TAG-004')!.tags, ['屁股', '4K'], '旧的巨乳要被新快照替换');
        assert.equal(countWorkTags('TAG-004'), 2);
    });
});
