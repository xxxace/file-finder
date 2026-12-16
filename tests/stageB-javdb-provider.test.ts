import test from 'node:test';
import assert from 'node:assert/strict';
import {
    bs4GetText,
    buildJavdbCandidates,
    createJavdbHttpProvider,
    parseJavdbDetailHtml,
    parseJavdbSearchHtml,
    pickJavdbSearchHit,
    toSearchQuery,
} from '../electron/server/assistant/scrape/providers/javdb';
import { getScrapeProvider, resolveScrapeProviders } from '../electron/server/assistant/scrape/providers';
import { ParseError, type ScrapeContext } from '../electron/server/assistant/scrape/types';
import { load } from 'cheerio';

function makeCtx(log: string[] = []): ScrapeContext {
    const ctl = new AbortController();
    return {
        jobId: 'test-job',
        workKey: 'TEST-1',
        getSignal: () => ctl.signal,
        isPausedOrCancelled: () => false,
        emitEvent: () => undefined,
        sleepGap: async (range) => {
            log.push(`sleep:${range[0]}-${range[1]}`);
        },
        markNetworkUsed: () => {
            log.push('net');
        },
    };
}

test('toSearchQuery 与 buildJavdbCandidates 构造最多 2 个候选词', () => {
    assert.equal(toSearchQuery(' fc2-ppv-123456 '), 'FC2-123456');
    assert.equal(toSearchQuery('fc2ppv_778899'), 'FC2-778899');
    assert.deepEqual(buildJavdbCandidates('SSIS-001'), ['SSIS-001', 'SSIS-1']);
    assert.deepEqual(buildJavdbCandidates('ABC-123'), ['ABC-123']);
    assert.deepEqual(buildJavdbCandidates('   '), []);
});

test('parseJavdbSearchHtml 按 /v/{id} 严格去重，避免同片重复卡片误判 ambiguous', () => {
    const html = `
      <div class="movie-list">
        <div class="item">
          <a href="/v/AbC12" title="Title A"><div class="video-title"><strong>SSIS-001</strong></div></a>
        </div>
        <div class="item">
          <a href="/v/AbC12?f=dup" title="Title A"><div class="video-title"><strong>SSIS-001</strong></div></a>
        </div>
      </div>
    `;
    const parsed = parseJavdbSearchHtml(html);
    assert.equal(parsed.hasContainer, true);
    assert.equal(parsed.items.length, 1);
    assert.equal(parsed.items[0].id, 'AbC12');

    const picked = pickJavdbSearchHit(parsed.items, 'SSIS-001', 'exact');
    assert.equal(picked.reason, 'ok');
    assert.equal(picked.hit?.id, 'AbC12');
});

test('JavdbHttpProvider：候选① ambiguous 立即短路；候选①未中走候选② loose 匹配；绝不 hits[0] 兜底', async () => {
    // 1. 候选① ambiguous 短路（不查候选②）
    const calls1: string[] = [];
    const log1: string[] = [];
    const providerAmbig = createJavdbHttpProvider({
        fetchHtmlFn: async (url) => {
            calls1.push(url);
            return {
                status: 200,
                url,
                html: `
                  <div class="movie-list">
                    <div class="item"><a href="/v/id1" title="A"><div class="video-title"><strong>SSIS-001</strong></div></a></div>
                    <div class="item"><a href="/v/id2" title="B"><div class="video-title"><strong>SSIS-001</strong></div></a></div>
                  </div>
                `,
            };
        },
    });
    const out1 = await providerAmbig.fetchWork('SSIS-001', makeCtx(log1));
    assert.equal(out1.ok, false);
    if (!out1.ok) assert.equal(out1.terminalReason, 'ambiguous');
    assert.equal(calls1.length, 1, 'ambiguous must short-circuit without candidate 2');

    // 2. 候选①未中 → 睡眠 candidateGap → 候选② loose 命中 → 睡眠 detailGap → 详情页
    const calls2: string[] = [];
    const log2: string[] = [];
    const providerLoose = createJavdbHttpProvider({
        fetchHtmlFn: async (url) => {
            calls2.push(url);
            if (url.includes('q=SSIS-001')) {
                return {
                    status: 200,
                    url,
                    html: '<div class="movie-list"><div class="item"><a href="/v/other" title="X"><div class="video-title"><strong>SSIS-999</strong></div></a></div></div>',
                };
            }
            if (url.includes('q=SSIS-1')) {
                return {
                    status: 200,
                    url,
                    html: '<div class="movie-list"><div class="item"><a href="/v/hit9" title="Hit"><div class="video-title"><strong>SSIS-001</strong></div></a></div></div>',
                };
            }
            return {
                status: 200,
                url,
                html: `
                  <h2 class="title is-4">
                    <strong>SSIS-001</strong>
                    <strong class="current-title">Real Title</strong>
                  </h2>
                  <div class="movie-panel-info">
                    <div class="panel-block"><strong>Released Date:</strong><span class="value">2024/03/05</span></div>
                    <div class="panel-block"><strong>Duration:</strong><span class="value">120 minute(s)</span></div>
                    <div class="panel-block"><strong>Publisher:</strong><span class="value">S1 Pub</span></div>
                  </div>
                `,
            };
        },
    });
    const out2 = await providerLoose.fetchWork('SSIS-001', makeCtx(log2));
    assert.equal(out2.ok, true);
    assert.equal(calls2.length, 3);
    assert.deepEqual(
        log2.filter((x) => x.startsWith('sleep:')),
        ['sleep:4000-10000', 'sleep:4000-10000'],
    );
    if (out2.ok) {
        assert.equal(out2.draft.fields.title, 'Real Title');
        assert.equal(out2.draft.fields.duration, '120 分钟');
        assert.equal(out2.draft.fields.releaseDate, '2024-03-05');
        assert.equal(out2.draft.publisher, 'S1 Pub');
        assert.equal('publisher' in out2.draft.fields, false);
        assert.equal('code' in out2.draft.fields, false);
        assert.equal(out2.draft.rawArchive?.publisher, 'S1 Pub');
        assert.equal(out2.draft.rawArchive?.code, 'SSIS-001');
    }

    // 3. 候选①②均未匹配，绝不拿 hits[0] 兜底 -> not_found
    const providerNoMatch = createJavdbHttpProvider({
        fetchHtmlFn: async (url) => ({
            status: 200,
            url,
            html: '<div class="movie-list"><div class="item"><a href="/v/wrong1" title="Wrong"><div class="video-title"><strong>OTHER-888</strong></div></a></div></div>',
        }),
    });
    const out3 = await providerNoMatch.fetchWork('ABC-123', makeCtx());
    assert.equal(out3.ok, false);
    if (!out3.ok) assert.equal(out3.terminalReason, 'not_found');
});

test('parseJavdbDetailHtml：!current-title 防护、bs4GetText 防粘连、演员性别推断与相对封面', () => {
    const $ = load('<div><a>A</a><a>B</a></div>');
    assert.equal(bs4GetText($, $('div')), 'A B');

    // 无独立番号 strong 时不把标题塞进 code
    const detailNoCode = parseJavdbDetailHtml(
        `
          <html>
            <head><meta property="og:image" content="//c0.jdbstatic.com/covers/xy/xy123.jpg" /></head>
            <body>
              <h2 class="title is-4"><strong class="current-title">Only Title</strong></h2>
              <div class="movie-panel-info">
                <div class="panel-block">
                  <strong>Actor(s):</strong>
                  <a href="/actors/f1" class="actor-female">女优甲</a>
                  <a href="/actors/m1">男优乙</a>
                </div>
                <div class="panel-block">
                  <strong>Tags:</strong>
                  <a href="/tags?c=1">单体</a><a href="/tags?c=2">剧情</a>
                </div>
              </div>
            </body>
          </html>
        `,
        'xy123',
    );
    assert.equal(detailNoCode.code, '');
    assert.equal(detailNoCode.title, 'Only Title');
    assert.equal(detailNoCode.cover, 'https://c0.jdbstatic.com/covers/xy/xy123.jpg');
    assert.deepEqual(detailNoCode.actors, [
        { name: '女优甲', link: '/actors/f1', gender: 'female' },
        { name: '男优乙', link: '/actors/m1', gender: 'male' },
    ]);
    assert.deepEqual(detailNoCode.tags, ['单体', '剧情']);

    // 块内无 female 时保留 unknown，或依据 sibling ♀/♂ 判定
    const detailUnknown = parseJavdbDetailHtml(
        `
          <h2 class="title is-4"><strong class="current-title">Title 2</strong></h2>
          <div class="movie-panel-info">
            <div class="panel-block">
              <strong>演員:</strong>
              <a href="/actors/u1">素人A</a>
              <a href="/actors/u2">素人B</a><span>♂</span>
            </div>
          </div>
          <img class="video-cover" src="/covers/zz/zz999.jpg" />
        `,
        'zz999',
    );
    assert.equal(detailUnknown.cover, 'https://javdb.com/covers/zz/zz999.jpg');
    assert.deepEqual(detailUnknown.actors, [
        { name: '素人A', link: '/actors/u1', gender: 'unknown' },
        { name: '素人B', link: '/actors/u2', gender: 'male' },
    ]);

    // 缺少 title 时抛 ParseError
    assert.throws(
        () => parseJavdbDetailHtml('<h2 class="title is-4"><strong>ABC-1</strong></h2>', 'bad1'),
        (err) => err instanceof ParseError,
    );

    // 注册表对齐
    assert.equal(getScrapeProvider('javdb')?.id, 'javdb');
    assert.equal(resolveScrapeProviders(['javdb']).length, 1);
});
