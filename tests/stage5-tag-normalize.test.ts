import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initLibraryDb, closeLibraryDb, getLibraryDb } from '../electron/server/repos/libraryDb';
import { buildTagTaxonomy, getTagTaxonomy, normalizeTagName, TAG_TAXONOMY_VERSION } from '../electron/server/assistant/lib/tagTaxonomy';
import { rebuildWorkTagsInConn } from '../electron/server/repos/libraryTags';
import { getWorkDetail, mergeLibrarySnapshot, upsertWorkAndActors } from '../electron/server/repos/libraryRepo';
import type { LibraryBackupSnapshot } from '../electron/server/repos/libraryRepo';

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

test('直连导入的作品：版本号没变也要补算（只写 tags_json、没有 work_tags）', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-tag-direct-'));
    try {
        await initLibraryDb(tmpDir);
        const conn = getLibraryDb();

        // 模拟抓取直连落库：版本号早已写住（当年库是空的），这里只补 works 行
        conn.prepare(`
            INSERT INTO library_meta (key, value) VALUES ('tag_taxonomy_version', ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
        `).run(TAG_TAXONOMY_VERSION);

        const insertWork = conn.prepare(
            'INSERT INTO works (work_key, title, tags_json, created_at) VALUES (?, ?, ?, ?)',
        );
        const now = Date.now();
        insertWork.run('DIRECT-001', '直连一', JSON.stringify(['美臀', '巨乳']), now);
        insertWork.run('DIRECT-002', '直连二', JSON.stringify(['巨乳']), now);
        insertWork.run('DIRECT-003', '直连三', JSON.stringify(['中出']), now);
        // 有行没类型：投影不出任何 work_tags，不能算"缺口"
        insertWork.run('DIRECT-004', '直连四', '[]', now);

        assert.equal(countWorkTags('DIRECT-001'), 0, '前提：直连导入没写 work_tags');

        // 重开领域库（版本号没变）⇒ 只因为"有 tags_json 的作品多于有 work_tags 的作品"才重算
        await initLibraryDb(tmpDir);

        assert.equal(countWorkTags('DIRECT-001'), 2);
        assert.equal(countWorkTags('DIRECT-002'), 1);
        assert.equal(countWorkTags('DIRECT-003'), 1);
        assert.equal(countWorkTags('DIRECT-004'), 0);
        assert.deepEqual(getWorkDetail('DIRECT-001')!.tags, ['屁股', '巨乳']);

        const again = rebuildWorkTagsInConn(getLibraryDb());
        assert.equal(again.skipped, true, "'[]' 不是缺口，补完就该跳过，否则每次启动都整体重算");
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
