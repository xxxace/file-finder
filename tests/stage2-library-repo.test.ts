import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initLibraryDb, closeLibraryDb, getLibraryDb } from '../electron/server/repos/libraryDb';
import {
    extractSiteActorKey,
    resolveOrCreateActor,
    upsertWorkAndActors,
    assignManualActors,
    renameActor,
    unlinkWorkActor,
    updateWorkMeta,
    upsertActorProfile,
    mergeActors,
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
} from '../electron/server/repos/libraryRepo';

import { normalizeActorName } from '../electron/server/assistant/lib/textNormalize';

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

test('补演员的番位接在现有之后 —— 补第 3 个人不该插到第一位去', async () => {
    await withTempDb(async () => {
        await upsertWorkAndActors({
            workKey: 'ABP-002',
            title: 'Two Scraped',
            actors: [
                { name: '一号', link: '/star/p1' },
                { name: '二号', link: '/star/p2' },
            ],
            metaSource: 'javbus',
            markMetaComplete: false,
        });

        await assignManualActors('ABP-002', [], ['三号']);

        const detail = getWorkDetail('ABP-002');
        assert.ok(detail);
        // 抓来的占 0/1；人工补的从 0 重来的话会跟「一号」并列，按名字排可能挤到最前
        assert.deepEqual(detail.actors.map((a) => a.canonicalName), ['一号', '二号', '三号']);
        assert.deepEqual(detail.actors.map((a) => a.roleOrder), [0, 1, 2]);
    });
});

test('renameActor：旧名留成别名、新名也进别名表；撞别人的写法就拒绝', async () => {
    await withTempDb(async () => {
        const a = resolveOrCreateActor('javbus', { name: '旧艺名', link: '/star/r1' });
        resolveOrCreateActor('javbus', { name: '另一位', link: '/star/r2' });

        const ok = await renameActor(a, '新艺名');
        assert.equal(ok.ok, true);

        // 旧写法仍能解析到她 —— 这是"改名不换人"的关键：站点下次还用旧名抓也不新增一条
        assert.equal(resolveOrCreateActor('javbus', { name: '旧艺名', link: '/star/r1' }), a);
        // 新写法同样解析到她
        assert.equal(resolveOrCreateActor('javbus', { name: '新艺名', link: '/star/r1' }), a);

        const taken = await renameActor(a, '另一位');
        assert.equal(taken.ok, false);
        assert.equal((taken as { reason: string }).reason, 'taken');
        // 被拒之后主名不能变
        const still = getActorDetail(a);
        assert.equal(still?.canonicalName, '新艺名');
    });
});

test('解绑记账：移除的演员重抓不再回来；手动绑回去自动销账', async () => {
    await withTempDb(async () => {
        await upsertWorkAndActors({
            workKey: 'EXC-001', title: 't', actors: [{ name: '她', link: '/star/x1' }],
            metaSource: 'javbus', markMetaComplete: true,
        });
        const she = getWorkDetail('EXC-001')!.actors[0].actorId;

        // 手动移除 → 记账
        await unlinkWorkActor('EXC-001', she);
        assert.deepEqual(getWorkDetail('EXC-001')!.actors, []);

        // 重抓（同一站点同一写法）→ 不再加回来
        await upsertWorkAndActors({
            workKey: 'EXC-001', title: 't', actors: [{ name: '她', link: '/star/x1' }],
            metaSource: 'javbus', markMetaComplete: true,
        });
        assert.deepEqual(getWorkDetail('EXC-001')!.actors, []);

        // 手动绑回去 → 销账，之后再重抓就正常收录
        await assignManualActors('EXC-001', [she]);
        assert.equal(getWorkDetail('EXC-001')!.actors.length, 1);
        await upsertWorkAndActors({
            workKey: 'EXC-001', title: 't', actors: [{ name: '她', link: '/star/x1' }],
            metaSource: 'javbus', markMetaComplete: true,
        });
        assert.equal(getWorkDetail('EXC-001')!.actors.length, 1);
    });
});

test('从零补：updateWorkMeta 对不存在的作品直接建行，提交过的字段全部锁定', async () => {
    await withTempDb(async () => {
        const out = await updateWorkMeta('MANUAL-001', { title: '手建标题', studio: '手建片商', tags: ['素人'] });
        assert.deepEqual(out.manualFields, ['title', 'studio', 'tags']);
        const detail = getWorkDetail('MANUAL-001');
        assert.ok(detail);
        assert.equal(detail.title, '手建标题');
        assert.equal(detail.metaSource, 'manual');
        assert.deepEqual(detail.tags, ['素人']);
    });
});

test('演员资料 upsert：新建上墙、撞名拒绝、编辑改名留别名', async () => {
    await withTempDb(async () => {
        const created = await upsertActorProfile({
            canonicalName: '手建演员', gender: 'female',
            bio: { birthday: '1995-04-01', hobby: '  旅行  ' },
        });
        assert.equal(created.ok, true);
        assert.equal(created.created, true);
        const detail = getActorDetail(created.actorId);
        assert.ok(detail);
        assert.equal(detail.gender, 'female');
        assert.deepEqual(detail.aliases.map(a => a.aliasRaw), ['手建演员']);

        // 撞别人的写法 ⇒ 拒绝（该去合并）
        const taken = await upsertActorProfile({ canonicalName: '手建演员' });
        assert.equal(taken.ok, false);
        assert.equal((taken as { reason: string }).reason, 'taken');

        // 编辑：改名 + bio 改一项 / 清一项，其余（生日）原样保留
        const edited = await upsertActorProfile({
            actorId: created.actorId,
            canonicalName: '改后的名字',
            gender: 'female',
            bio: { hobby: '', heightCm: '168' },
        });
        assert.equal(edited.ok, true);
        const after = getActorDetail(created.actorId)!;
        assert.equal(after.canonicalName, '改后的名字');
        assert.equal(after.aliases.some(a => a.aliasRaw === '手建演员'), true, '旧名留成别名');
        const bio = JSON.parse(after.bioJson ?? '{}');
        assert.equal(bio.birthday, '1995-04-01');
        assert.equal(bio.heightCm, '168');
        assert.equal(bio.hobby, undefined);
    });
});

test('手改过的作品字段不被重抓覆盖；解锁后才重新交给抓取', async () => {
    await withTempDb(async () => {
        await upsertWorkAndActors({
            workKey: 'EDIT-001', title: '站点标题', director: '站点导演',
            metaSource: 'javbus', markMetaComplete: true,
        });

        const out = await updateWorkMeta('EDIT-001', { title: '我改的标题' });
        assert.deepEqual(out.manualFields, ['title']);
        assert.equal(getWorkDetail('EDIT-001')?.title, '我改的标题');

        // 重抓：改过的 title 留着，没改过的 director 照常更新
        await upsertWorkAndActors({
            workKey: 'EDIT-001', title: '站点新标题', director: '站点新导演',
            metaSource: 'javbus', markMetaComplete: true,
        });
        const kept = getWorkDetail('EDIT-001');
        assert.equal(kept?.title, '我改的标题');
        assert.equal(kept?.director, '站点新导演');
        assert.deepEqual(kept?.manualFields, ['title']);

        // 点锁解除后，下一次抓取就能盖回来
        await updateWorkMeta('EDIT-001', {}, ['title']);
        assert.deepEqual(getWorkDetail('EDIT-001')?.manualFields, []);
        await upsertWorkAndActors({
            workKey: 'EDIT-001', title: '站点第三版', metaSource: 'javbus', markMetaComplete: true,
        });
        assert.equal(getWorkDetail('EDIT-001')?.title, '站点第三版');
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

test('演员资料 upsert 边界：标签数组、尺寸清 sizeRaw、别名冲突原子回滚、合并别名保护', async () => {
    await withTempDb(async () => {
        // 1) 新建：别名冲突必须拒绝且不建新行；tags 存成 string[]
        await importActorAliases([{ canonical: '占用者', alias: '撞车别名' }]);
        const badCreate = await upsertActorProfile({
            canonicalName: '新来的人',
            aliases: ['撞车别名'],
            bio: { tags: ['巨乳'] },
        });
        assert.equal(badCreate.ok, false);
        assert.equal((badCreate as { reason: string }).reason, 'taken');
        assert.equal(listActors({ q: '新来的人' }).length, 0, '别名冲突不得留下半截演员');

        const created = await upsertActorProfile({
            canonicalName: '主建演员',
            gender: 'female',
            aliases: ['手录别名'],
            bio: { tags: ['巨乳', '人妻'], sizeRaw: 'T160 / B88(F)', heightCm: '160' },
        });
        assert.equal(created.ok, true);
        if (!created.ok) throw new Error('expected ok');
        const bio0 = JSON.parse(getActorDetail(created.actorId)!.bioJson ?? '{}');
        assert.deepEqual(bio0.tags, ['巨乳', '人妻']);

        // 2) 编辑：同时改名 + 改简介 + 撞别人别名 ⇒ 必须整笔回滚，不能把主名/简介改坏
        const badEdit = await upsertActorProfile({
            actorId: created.actorId,
            canonicalName: '差点改成的名',
            gender: 'male',
            bio: { heightCm: '170' },
            aliases: ['撞车别名'],
        });
        assert.equal(badEdit.ok, false);
        const afterFail = getActorDetail(created.actorId)!;
        assert.equal(afterFail.canonicalName, '主建演员');
        assert.equal(afterFail.gender, 'female');
        assert.equal(JSON.parse(afterFail.bioJson ?? '{}').heightCm, '160');

        // 3) 编辑：改身高必须清掉抓取原文 sizeRaw；改名 + 改别名不得删掉旧主名；tags 清空则删 key
        const goodEdit = await upsertActorProfile({
            actorId: created.actorId,
            canonicalName: '主建改名后',
            bio: { heightCm: '165', tags: [] },
            aliases: ['新别名一'],
        });
        assert.equal(goodEdit.ok, true);
        const afterEdit = getActorDetail(created.actorId)!;
        const bio1 = JSON.parse(afterEdit.bioJson ?? '{}');
        assert.equal(bio1.heightCm, '165');
        assert.equal(bio1.sizeRaw, undefined, '改了尺寸必须清掉旧 sizeRaw');
        assert.equal(bio1.tags, undefined, '空数组 tags 应从 bio_json 清除');
        assert.ok(afterEdit.aliases.some(a => a.aliasRaw === '主建演员'), '改名同时改别名也要保住旧主名');
        assert.ok(afterEdit.aliases.some(a => a.aliasRaw === '新别名一'));

        // 4) 合并后的 source='merge' 别名不得被编辑资料误删，确保仍可拆出
        const victim = await upsertActorProfile({ canonicalName: '待合并乙', gender: 'female' });
        if (!victim.ok) throw new Error('expected ok');
        await mergeActors(victim.actorId, created.actorId);
        await upsertActorProfile({
            actorId: created.actorId,
            canonicalName: '主建改名后',
            aliases: ['只留这一个手写'],
        });
        const afterAliasEdit = getActorDetail(created.actorId)!;
        assert.ok(
            afterAliasEdit.aliases.some(a => a.aliasRaw === '待合并乙' && a.source === 'merge'),
            'merge 来源别名受保护，不得被同步删除',
        );
        const splitRes = await splitMergedActor(created.actorId, '待合并乙');
        assert.ok(splitRes, '保护住 merge 别名后仍可正常拆回');
    });
});

test('updateWorkMeta：空 patch 建行必须被拒绝', async () => {
    await withTempDb(async () => {
        const res = await updateWorkMeta('EMPTY-001', {});
        assert.equal(res.ok, false);
        assert.equal(res.reason, 'empty');
        assert.equal(getWorkDetail('EMPTY-001'), null);
    });
});
