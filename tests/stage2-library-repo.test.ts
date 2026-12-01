import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initLibraryDb, closeLibraryDb, getLibraryDb } from '../electron/server/libraryDb';
import {
    extractSiteActorKey,
    resolveOrCreateActor,
    upsertWorkAndActors,
    assignManualActors,
    mergeActors,
    syncWorkLocationPath,
    getWorkDetail,
    listActors,
    getActorDetail,
    listWorksMissingActors,
    importActorAliases,
    splitMergedActor,
    listAvatarCandidates,
    useAvatarCandidate,
    addActorAlias,
    updateActorAvatar,
    getScrapeHit,
    saveScrapeHit,
    markScrapeTombstone,
} from '../electron/server/libraryRepo';

import { normalizeActorName } from '../electron/server/assistant/textNormalize';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function withTempDb(fn: () => Promise<void>): Promise<void> {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-library-repo-'));
    try {
        await initLibraryDb(tmpDir);
        await fn();
    } finally {
        await closeLibraryDb();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

test('extractSiteActorKey normalizes full URLs and relative paths', () => {
    assert.equal(extractSiteActorKey('javbus', 'https://www.javbus.com/star/ok8'), '/star/ok8');
    assert.equal(extractSiteActorKey('javbus', '/star/ok8'), '/star/ok8');
    assert.equal(extractSiteActorKey('javbus', 'https://www.javbus.com/star/ok8/'), '/star/ok8');
    assert.equal(extractSiteActorKey(null, 'https://www.javbus.com/star/ok8'), null);
    assert.equal(extractSiteActorKey('javbus', null), null);
    assert.equal(extractSiteActorKey('javbus', '   '), null);
});

test('upsertWorkAndActors resolves actors by (siteId, externalKey) then alias_norm/kanji then creates UUID', async () => {
    await withTempDb(async () => {
        // 1. First scrape: "河北彩花" with full javbus URL
        await upsertWorkAndActors(
            {
                workKey: 'SSIS-100',
                title: 'Work 100',
                actors: [{ name: '河北彩花', link: 'https://www.javbus.com/star/ok8' }],
                metaSource: 'javbus',
                markMetaComplete: true,
            },
            { serial: 'VOL1', relPath: 'SSIS-100', kind: 'work' },
        );

        // 2. Second scrape: "河北彩伽" with relative link "/star/ok8" -> must resolve to same actor_id
        await upsertWorkAndActors({
            workKey: 'SSIS-101',
            title: 'Work 101',
            actors: [{ name: '河北彩伽', link: '/star/ok8' }],
            metaSource: 'javbus',
            markMetaComplete: true,
        });

        const work100 = getWorkDetail('SSIS-100');
        const work101 = getWorkDetail('SSIS-101');
        assert.ok(work100);
        assert.ok(work101);
        assert.equal(work100.actors.length, 1);
        assert.equal(work101.actors.length, 1);
        const actorId = work100.actors[0].actorId;
        assert.match(actorId, UUID_RE);
        assert.equal(work101.actors[0].actorId, actorId);

        const detail = getActorDetail(actorId);
        assert.ok(detail);
        const aliasRaws = detail.aliases.map((a) => a.aliasRaw);
        assert.ok(aliasRaws.includes('河北彩花'));
        assert.ok(aliasRaws.includes('河北彩伽'));

        // 3. Resolve by alias_norm including toKanjiVariant ("樱空桃" -> "桜空桃")
        const sakuraId = resolveOrCreateActor(null, { name: '桜空桃' });
        const sakuraSimplifiedId = resolveOrCreateActor(null, { name: '樱空桃' });
        assert.equal(sakuraSimplifiedId, sakuraId);

        // 4. Completely new actor gets a new UUID
        const freshId = resolveOrCreateActor('javbus', { name: '全新测试演员' });
        assert.match(freshId, UUID_RE);
        assert.notEqual(freshId, actorId);
        assert.notEqual(freshId, sakuraId);
    });
});

test('assignManualActors binds manual actor and subsequent scraped upsert preserves it', async () => {
    await withTempDb(async () => {
        await upsertWorkAndActors({
            workKey: 'ABP-001',
            title: 'Initial Work',
            actors: [{ name: 'ScrapedOne', link: '/star/s1' }],
            metaSource: 'javbus',
            markMetaComplete: false,
        });

        const assigned = await assignManualActors('ABP-001', [], ['ManualStar']);
        assert.equal(assigned.length, 1);
        const manualId = assigned[0];

        // Re-scrape with different scraped actor
        await upsertWorkAndActors({
            workKey: 'ABP-001',
            title: 'Updated Work',
            actors: [{ name: 'ScrapedTwo', link: '/star/s2' }],
            metaSource: 'javbus',
            markMetaComplete: true,
        });

        const detail = getWorkDetail('ABP-001');
        assert.ok(detail);
        const byId = new Map(detail.actors.map((a) => [a.actorId, a]));
        assert.equal(byId.get(manualId)?.source, 'manual');
        assert.equal(
            detail.actors.some((a) => a.canonicalName === 'ScrapedOne'),
            false,
            'Old scraped actor should be replaced',
        );
        assert.equal(
            detail.actors.some((a) => a.canonicalName === 'ScrapedTwo' && a.source === 'scraped'),
            true,
        );
    });
});

test('mergeActors transfers works with highest provenance, records manual alias, transfers site_refs, deletes source actor', async () => {
    await withTempDb(async () => {
        const actorA = resolveOrCreateActor('javbus', { name: 'ActorAlpha', link: '/star/a1' });
        const actorB = resolveOrCreateActor('javbus', { name: 'ActorBeta', link: '/star/b1' });

        // Work 1: A is scraped, B is manual -> after merge(B, A), A must be manual
        await upsertWorkAndActors({
            workKey: 'MRG-001',
            title: 'Shared Work',
            actors: [{ name: 'ActorAlpha', link: '/star/a1' }],
            metaSource: 'javbus',
            markMetaComplete: true,
        });
        await assignManualActors('MRG-001', [actorB]);

        // Work 2: only B is scraped -> after merge(B, A), A is linked
        await upsertWorkAndActors({
            workKey: 'MRG-002',
            title: 'Beta Only Work',
            actors: [{ name: 'ActorBeta', link: '/star/b1' }],
            metaSource: 'javbus',
            markMetaComplete: true,
        });

        const res = await mergeActors(actorB, actorA);
        assert.equal(res.movedWorks, 1);
        assert.ok(res.addedAliases >= 1);

        // B is deleted
        assert.equal(getActorDetail(actorB), null);

        // Work 1 has A with manual provenance
        const w1 = getWorkDetail('MRG-001');
        assert.ok(w1);
        assert.equal(w1.actors.length, 1);
        assert.equal(w1.actors[0].actorId, actorA);
        assert.equal(w1.actors[0].source, 'manual');

        // Work 2 has A
        const w2 = getWorkDetail('MRG-002');
        assert.ok(w2);
        assert.equal(w2.actors.length, 1);
        assert.equal(w2.actors[0].actorId, actorA);

        // A has ActorBeta as an alias from the merge (source = merge：可拆回的判据)
        const detailA = getActorDetail(actorA);
        assert.ok(detailA);
        const betaAlias = detailA.aliases.find((al) => al.aliasRaw === 'ActorBeta');
        assert.ok(betaAlias);
        assert.equal(betaAlias.source, 'merge');
        assert.ok(detailA.siteRefs.some((r) => r.siteId === 'javbus' && r.externalKey === '/star/b1'));
    });
});

test('syncWorkLocationPath updates tracked row and returns false without inserting untracked paths', async () => {
    await withTempDb(async () => {
        await upsertWorkAndActors(
            {
                workKey: 'LOC-001',
                title: 'Location Work',
                metaSource: 'local',
                markMetaComplete: false,
            },
            { serial: 'DISK1', relPath: 'old/path/LOC-001', kind: 'work' },
        );

        const updated = await syncWorkLocationPath('DISK1', 'old/path/LOC-001', 'new/path/LOC-001', 'bare-file');
        assert.equal(updated, true);

        const detail = getWorkDetail('LOC-001');
        assert.ok(detail);
        assert.equal(detail.locations.length, 1);
        assert.equal(detail.locations[0].relPath, 'new/path/LOC-001');
        assert.equal(detail.locations[0].kind, 'bare-file');

        const missing = await syncWorkLocationPath('DISK1', 'untracked/path', 'anywhere/else');
        assert.equal(missing, false);

        const db = getLibraryDb();
        const cnt = (
            db.prepare('SELECT COUNT(*) AS cnt FROM work_locations WHERE serial = ?').get('DISK1') as { cnt: number }
        ).cnt;
        assert.equal(cnt, 1);
    });
});

test('listWorksMissingActors returns works with 0 actors and excludes them after assignManualActors', async () => {
    await withTempDb(async () => {
        await upsertWorkAndActors({
            workKey: 'MISS-001',
            title: 'No Actor Work',
            actors: [],
            metaSource: 'local',
            markMetaComplete: false,
        });
        await upsertWorkAndActors({
            workKey: 'HAS-001',
            title: 'Has Actor Work',
            actors: [{ name: 'ExistingStar' }],
            metaSource: 'local',
            markMetaComplete: false,
        });

        const before = listWorksMissingActors();
        assert.deepEqual(
            before.map((w) => w.workKey),
            ['MISS-001'],
        );

        await assignManualActors('MISS-001', [], ['AddedStar']);
        const after = listWorksMissingActors();
        assert.equal(after.length, 0);
    });
});

test('getScrapeHit / saveScrapeHit / markScrapeTombstone round-trip cleanly', async () => {
    await withTempDb(async () => {
        assert.equal(getScrapeHit('HIT-001', 'cover'), null);

        await saveScrapeHit({
            workKey: 'HIT-001',
            fieldKind: 'cover',
            hitSite: 'javbus',
            coverUrl: 'https://ex/cover.jpg',
            payload: { title: 'Hit Title', actresses: ['A'] },
        });

        const active = getScrapeHit('HIT-001', 'cover');
        assert.ok(active);
        assert.equal(active.hitSite, 'javbus');
        assert.equal(active.coverUrl, 'https://ex/cover.jpg');
        assert.equal(active.tombstone, false);
        assert.deepEqual(active.payload, { title: 'Hit Title', actresses: ['A'] });

        await markScrapeTombstone('HIT-001', 'cover');
        const tomb = getScrapeHit('HIT-001', 'cover');
        assert.ok(tomb);
        assert.equal(tomb.tombstone, true);
        assert.equal(tomb.coverUrl, null);
    });
});

test('listActors, importActorAliases, and updateActorAvatar work end-to-end', async () => {
    await withTempDb(async () => {
        const imp = await importActorAliases([
            { canonical: '新垣结衣', alias: 'Gakki' },
            { canonical: '新垣结衣', alias: 'Yui Aragaki' },
        ]);
        assert.ok(imp.added >= 2);

        const matches = listActors({ q: 'Gakki' });
        assert.equal(matches.length, 1);
        const actorId = matches[0].actorId;

        await updateActorAvatar(actorId, {
            avatarUrl: 'https://ex/gakki.jpg',
            avatarSig: 'sig123',
            avatarSource: 'manual',
        });

        const detail = getActorDetail(actorId);
        assert.ok(detail);
        assert.equal(detail.avatarUrl, 'https://ex/gakki.jpg');
        assert.equal(detail.avatarSig, 'sig123');
        assert.equal(detail.avatarSource, 'manual');
    });
});

test('合并留账、可拆回：作品与别名各回各位', async () => {
    await withTempDb(async () => {
        await upsertWorkAndActors({
            workKey: 'W-A', title: 'A 的片', actors: [{ name: '甲演员' }],
            metaSource: 'javbus', markMetaComplete: true,
        });
        await upsertWorkAndActors({
            workKey: 'W-B', title: 'B 的片', actors: [{ name: '乙演员' }],
            metaSource: 'javbus', markMetaComplete: true,
        });
        const a = listActors({ q: '甲演员' })[0];
        const b = listActors({ q: '乙演员' })[0];

        await mergeActors(a.actorId, b.actorId);

        const merged = getActorDetail(b.actorId)!;
        assert.equal(merged.workCount, 2, '作品应该都到目标名下');
        const alias = merged.aliases.find((x) => x.aliasRaw === '甲演员');
        assert.ok(alias, '源名字应成为别名');
        assert.equal(alias!.source, 'merge', '别名来源必须是 merge —— 它是"能拆回"的唯一判据');

        const out = await splitMergedActor(b.actorId, normalizeActorName('甲演员'));
        assert.ok(out, '按账应该拆得回去');
        assert.equal(out!.movedWorks, 1);

        const back = getActorDetail(out!.actorId)!;
        assert.equal(back.canonicalName, '甲演员');
        assert.equal(back.workCount, 1, '账上的作品要还回去');
        assert.equal(getActorDetail(b.actorId)!.workCount, 1, '目标只留自己的片');

        assert.equal(await splitMergedActor(b.actorId, normalizeActorName('甲演员')), null, '账只销一次');
    });
});

test('addActorAlias 不会抢走别人的写法，也不会把失败当成功', async () => {
    await withTempDb(async () => {
        await importActorAliases([{ canonical: '丙演员', alias: '丙丙' }]);
        await importActorAliases([{ canonical: '丁演员', alias: '丁丁' }]);
        const d = listActors({ q: '丁演员' })[0];

        const taken = await addActorAlias(d.actorId, '丙丙');
        assert.equal(taken.ok, false);
        assert.equal(taken.reason, 'taken');
        assert.equal(taken.takenBy, '丙演员');

        assert.equal((await addActorAlias(d.actorId, '丁丁丁')).ok, true);
        const detail = getActorDetail(d.actorId)!;
        assert.ok(detail.aliases.some((x) => x.aliasRaw === '丁丁丁' && x.source === 'manual'));
    });
});

test('头像留档：合并/换头像都记住旧的那张，且只认候选表里的 sig', async () => {
    await withTempDb(async () => {
        await upsertWorkAndActors({
            workKey: 'AV-1', title: '甲', actors: [{ name: '甲演员' }],
            metaSource: 'javbus', markMetaComplete: true,
        });
        await upsertWorkAndActors({
            workKey: 'AV-2', title: '乙', actors: [{ name: '乙演员' }],
            metaSource: 'javbus', markMetaComplete: true,
        });
        const a = listActors({ q: '甲演员' })[0];
        const b = listActors({ q: '乙演员' })[0];
        await updateActorAvatar(a.actorId, { avatarSig: 'sigA', avatarSource: 'disk' });
        await updateActorAvatar(b.actorId, { avatarSig: 'sigB', avatarSource: 'javbus' });

        await mergeActors(a.actorId, b.actorId);
        const merged = getActorDetail(b.actorId)!;
        assert.equal(merged.avatarSig, 'sigB', '目标已有头像 ⇒ 不被覆盖');
        assert.ok(listAvatarCandidates(b.actorId).some((c) => c.sig === 'sigA'), '并进来的那张必须留档');

        assert.equal(await useAvatarCandidate(b.actorId, 'sigA'), true);
        assert.equal(getActorDetail(b.actorId)!.avatarSig, 'sigA');
        assert.ok(listAvatarCandidates(b.actorId).some((c) => c.sig === 'sigB'), '被换下的那张也要留档');

        assert.equal(await useAvatarCandidate(b.actorId, 'no-such-sig'), false, '陌生 sig 不许写');
    });
});
