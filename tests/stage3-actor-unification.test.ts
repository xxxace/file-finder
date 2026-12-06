/**
 * Stage 3 · Task 3：演员头像来源顺序 / 离线头像缓存 / 写盘分组与整理策略
 *
 * ⚠️ 这里不碰真盘：`runApply` 要一块在线盘 + getDrives，属于真机验收范围。
 * 单测盯的是**判据与结构**：来源顺序、汉字变体匹配、`avatar_sig` 落 bin、
 * `buildGroups` 的三种形态与 `OrganizePolicy` 开关。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { initLibraryDb, closeLibraryDb } from '../electron/server/repos/libraryDb';
import {
    assignManualActors, getActorDetail, resolveOrCreateActor, upsertWorkAndActors,
} from '../electron/server/repos/libraryRepo';
import { initBinStore, closeBinStoreForTest, hasBin, thumbNameOf } from '../electron/utils/binStore';
import { bindActorAvatar, matchActorAvatar, type ActorMatchDeps } from '../electron/server/assistant/pipelines/actorMatch';
import { buildGroups, DEFAULT_ORGANIZE_POLICY } from '../electron/server/assistant/pipelines/apply';
import type { GrabRow } from '../electron/server/assistant/pipelines/grab';
import type { SiteRule } from '../electron/server/assistant/stores/rules';

const STAR_RULE: SiteRule = {
    id: 'javbus-star',
    name: 'javbus 演员头像',
    enabled: true,
    transport: 'browser',
    detailUrl: 'https://www.javbus.com/searchstar/{q}',
    capabilities: ['actor-avatar'],
    fields: {},
    actorSearch: {
        listSelector: '.avatar-box',
        nameSelector: 'span',
        avatarSelector: 'img',
        avatarAttr: 'src|data-src',
        linkAttr: 'href',
        profileAvatar: { candidates: [{ kind: 'css', selector: '.avatar-box img', attr: 'src|data-src' }] },
    },
};

/** 一份"看起来像 JPEG"的字节：`toJpeg` 见到 FF D8 FF 就原样返回，不走 nativeImage */
function fakeJpeg(seed: string): Buffer {
    return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(seed)]);
}

async function withTempStore(fn: (dataDir: string) => Promise<void>): Promise<void> {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-stage3-actor-'));
    try {
        await initLibraryDb(tmpDir);
        await initBinStore(tmpDir);
        await fn(tmpDir);
    } finally {
        await closeBinStoreForTest();
        await closeLibraryDb();
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

test('来源顺序：已知站点主页优先，其次搜索列表，最后本地字典', async () => {
    await withTempStore(async (dataDir) => {
        const actorId = resolveOrCreateActor('javbus-star', {
            name: '爱花', link: 'https://www.javbus.com/star/aa1',
        });
        const urls: string[] = [];
        const deps: ActorMatchDeps = {
            extract: async (url) => {
                urls.push(url);
                if (url.includes('/star/aa1')) return { ok: true, data: { cover: 'https://ex.test/profile.jpg' } };
                return { ok: true, data: { items: [] } };
            },
            verify: async () => ({ ok: true, urlBad: false, why: '' }),
            gfriends: { find: () => ({ matchedName: '不该走到这里', avatarUrl: 'https://ex.test/g.jpg' }) },
        };

        const hit = await matchActorAvatar({
            name: '爱花', actorId, dataDir, rules: [STAR_RULE], deps,
        });
        assert.ok(hit);
        assert.equal(hit.avatarUrl, 'https://ex.test/profile.jpg');
        assert.equal(hit.siteId, 'javbus-star');
        assert.ok(urls[0].endsWith('/star/aa1'), `应直接打主页，实际：${urls[0]}`);
        assert.equal(urls.length, 1, '主页命中后不该再去搜索');
    });
});

test('来源顺序：没有主页锚点时走搜索列表，且按日文汉字变体搜（简体 → 繁体/日文）', async () => {
    await withTempStore(async (dataDir) => {
        const queries: string[] = [];
        const deps: ActorMatchDeps = {
            extract: async (url) => {
                queries.push(decodeURIComponent(url));
                // 站点上写的是「愛花」，用户库里写的是「爱花」
                return { ok: true, data: { items: [{ name: '愛花', avatarUrl: 'https://ex.test/ok8.jpg', link: '' }] } };
            },
            gfriends: { find: () => null },
        };
        const hit = await matchActorAvatar({
            name: '爱花', dataDir, rules: [STAR_RULE], deps,
        });
        assert.ok(hit, '汉字变体应能匹配上');
        assert.equal(hit.matchedName, '愛花');
        assert.equal(queries[0].includes('愛花'), true, `第一次就该用汉字变体搜，实际：${queries[0]}`);
    });
});

test('来源顺序：站点全不命中时回落本地字典（gfriends）', async () => {
    await withTempStore(async (dataDir) => {
        const deps: ActorMatchDeps = {
            extract: async () => ({ ok: true, data: { items: [] } }),
            gfriends: { find: () => ({ matchedName: '本地名', avatarUrl: 'https://ex.test/local.jpg' }) },
        };
        const hit = await matchActorAvatar({ name: '谁都不是', dataDir, rules: [STAR_RULE], deps });
        assert.ok(hit);
        assert.equal(hit.source, 'gfriends');
        assert.equal(hit.avatarUrl, 'https://ex.test/local.jpg');
    });
});

test('bindActorAvatar：头像进 bin.sqlite 并写回 avatar_sig（离线也能看见）', async () => {
    await withTempStore(async () => {
        const jpg = fakeJpeg('avatar-bytes');
        const { sig, actorId } = await bindActorAvatar('演员乙', jpg, { avatarUrl: 'https://ex.test/a.jpg' });
        assert.ok(sig);
        assert.match(sig!, /^[0-9a-f]{40}$/);
        assert.equal(hasBin(thumbNameOf(sig)!), true, 'bin 里必须有这张缩略图');

        assert.ok(actorId);
        const detail = getActorDetail(actorId!);
        assert.ok(detail);
        assert.equal(detail.avatarSig, sig);
        assert.equal(detail.avatarSource, 'disk');
        assert.equal(detail.avatarUrl, 'https://ex.test/a.jpg');
    });
});

// ── 写盘分组 ────────────────────────────────────────────────────────────────

function row(patch: Partial<GrabRow>): GrabRow {
    return {
        writeRel: '', query: '', hitSite: 'javbus', coverUrl: 'https://ex.test/c.jpg',
        title: null, status: 'ok', message: '',
        source: { kind: 'remote', url: 'https://ex.test/c.jpg' },
        ...patch,
    };
}

test('buildGroups：文件形态按 (层, 番号) 收拢，封面与文件夹同名', () => {
    const groups = buildGroups([
        row({ kind: 'file', writeRel: 'videos/TST-901.jpg', srcRel: 'videos/TST-901-cd1.mp4', query: 'TST-901' }),
        row({ kind: 'file', writeRel: 'videos/TST-901.jpg', srcRel: 'videos/TST-901-cd2.mp4', query: 'TST-901' }),
    ]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].kind, 'file');
    assert.equal(groups[0].coverWriteRel, 'videos/TST-901/TST-901.jpg');
    assert.equal(groups[0].folderRel, 'videos/TST-901');
    assert.deepEqual(groups[0].srcRels, ['videos/TST-901-cd1.mp4', 'videos/TST-901-cd2.mp4']);
});

test('OrganizePolicy：关掉 wrapFolder 就不建夹、封面写在同一层', () => {
    const groups = buildGroups(
        [row({ kind: 'file', writeRel: 'videos/TST-902.jpg', srcRel: 'videos/TST-902.mp4', query: 'TST-902' })],
        { ...DEFAULT_ORGANIZE_POLICY, wrapFolder: false },
    );
    assert.equal(groups.length, 1);
    assert.equal(groups[0].coverWriteRel, 'videos/TST-902.jpg');
    assert.equal(groups[0].folderRel, 'videos');
});

test('buildGroups：换封面与补封面是两种写法（一个覆盖、一个新建）', () => {
    const [cover] = buildGroups([row({ kind: 'cover', writeRel: 'A/TST-001.jpg', query: 'TST-001' })]);
    const [dir] = buildGroups([row({ kind: 'dir', writeRel: 'A/TST-002/TST-002.jpg', query: 'TST-002' })]);
    assert.equal(cover.overwrite, true, '换封面覆盖用户已有的文件 ⇒ 必须先备份');
    assert.equal(dir.overwrite, false, '补封面写新文件 ⇒ 无破坏');
});

test('buildGroups：演员头像走同一管道（kind:person，覆盖既有 avatar.jpg）', () => {
    const [person] = buildGroups([
        row({ kind: 'person', writeRel: '演员甲/avatar.jpg', name: '演员甲', query: '演员甲', coverUrl: 'https://ex.test/a.jpg' }),
    ]);
    assert.equal(person.kind, 'person');
    assert.equal(person.overwrite, true);
    assert.equal(person.personName, '演员甲');
});

test('buildGroups：抽帧行靠 source 取字节（不再看 coverUrl 是否为空）', () => {
    const [frame] = buildGroups([{
        ...row({ kind: 'dir', writeRel: 'A/TST-003/TST-003.jpg', query: 'TST-003' }),
        coverUrl: null,
        source: { kind: 'frame', frameFile: 'abc_a0_p5_s0_nxyz.jpg' },
    }]);
    assert.deepEqual(frame.source, { kind: 'frame', frameFile: 'abc_a0_p5_s0_nxyz.jpg' });
});

test('buildGroups：没有字节来源的行一律跳过（status 不是 ok 或 source 缺失）', () => {
    assert.equal(buildGroups([row({ status: 'no-match', source: undefined })]).length, 0);
    assert.equal(buildGroups([row({ source: undefined })]).length, 0);
});

test('写盘分组带 workKey 才会补资料（换封面/抽帧行不带）', () => {
    const [withKey] = buildGroups([row({ kind: 'dir', writeRel: 'A/TST-004/TST-004.jpg', query: 'TST-004', workKey: 'TST-004' })]);
    const [noKey] = buildGroups([row({ kind: 'cover', writeRel: 'A/TST-005.jpg', query: 'TST-005' })]);
    assert.equal(withKey.workKey, 'TST-004');
    assert.equal(noKey.workKey, undefined);
});

test('手动分配的演员不会被头像绑定覆盖（同一条 actor 记录）', async () => {
    await withTempStore(async () => {
        await upsertWorkAndActors({
            workKey: 'TST-006', title: 'x', metaSource: 'javbus', markMetaComplete: true,
        });
        const actorId = resolveOrCreateActor(null, { name: '演员乙' });
        await assignManualActors('TST-006', [actorId]);

        await bindActorAvatar('演员乙', fakeJpeg('x'));
        const detail = getActorDetail(actorId);
        assert.ok(detail);
        assert.equal(detail.canonicalName, '演员乙');
        assert.equal(detail.workCount, 1, '绑定头像不该动作品关系');
        // 同名字再次解析必须拿到同一个 actor（不是新建一条）
        assert.equal(resolveOrCreateActor(null, { name: '演员乙' }), actorId);
        assert.equal(detail.avatarSig?.length, 40);
        assert.equal(createHashProbe(detail.avatarSig!), 40);
    });
});

function createHashProbe(s: string): number {
    return crypto.createHash('sha1').update(s).digest('hex').length;
}
