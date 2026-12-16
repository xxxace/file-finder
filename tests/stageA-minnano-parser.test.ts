import test from 'node:test';
import assert from 'node:assert/strict';
import {
    assertMinnanoQuality,
    countFilledBioKeys,
    extractMinnanoIdFromUrl,
    hasMinnanoChallenge,
    hasMinnanoDetailStructure,
    hasMinnanoSearchStructure,
    MAX_SEARCH_PAGES,
    parseDetailPage,
    parseSearchPage,
    parseSize,
    selectCandidate,
    splitAlias,
    validateMinnanoManualUrl,
} from '../electron/server/assistant/scrape/providers/minnanoParser';
import { ParseError, QualityError } from '../electron/server/assistant/scrape/types';

function wrapSearchHtml(tbodyHtml: string, paginationHtml = ''): string {
    return `<!DOCTYPE html>
<html><body>
  <nav class="navbar li-top-nav"><ul><li class="ranking"><a href="actress99999.html">Sidebar Actor</a></li></ul></nav>
  <section class="search-bar">
    <form class="form-search" action="search_result.php" method="GET">
      <select name="search_scope"><option value="actress">actress</option></select>
      <input type="text" name="search_word" value="q" />
      <input type="submit" name="search" value="Go" />
    </form>
  </section>
  <section id="main-area" class="grid-view">
    <main class="main-column list-table">
      <table class="tbllist actress"><tbody>${tbodyHtml}</tbody></table>
      ${paginationHtml ? `<div class="pagination">${paginationHtml}</div>` : ''}
    </main>
    <section class="side-list side-column"><a href="actress88888.html">Side Ref</a></section>
  </section>
</body></html>`;
}

test('minnanoParser: search structure, container isolation, pagination & 0-candidate fallback', () => {
    assert.equal(MAX_SEARCH_PAGES, 5);
    assert.equal(hasMinnanoChallenge('<title>Just a moment...</title>'), true);
    assert.equal(hasMinnanoChallenge('<div><script src="/cdn-cgi/challenge-platform/x.js"></script></div>'), false);

    const searchHtml = wrapSearchHtml(
        `
        <tr><th>Photo</th><th>Name</th></tr>
        <tr>
          <td><a href="actress1001.html"><img src="a.jpg" /></a></td>
          <td class="details">
            <h2 class="ttl"><a href="actress1001.html">サンプル花子(所属X)</a></h2>
            <p class="furi">さんぷるはなこ / Hanako Sample</p>
            <p class="furi">（別表記Y）</p>
          </td>
        </tr>
        <tr>
          <td><a href="actress1001.html"><img src="a.jpg" /></a></td>
          <td class="details">
            <h2 class="ttl"><a href="actress1001.html">サンプル花子(所属X)</a></h2>
            <p class="furi">さんぷるはなこ / Hanako Sample</p>
          </td>
        </tr>
        <tr>
          <td class="t9">Work Title <a href="actress77777.html">Cast Link Without h2.ttl</a></td>
        </tr>
        `,
        `<span class="current">1</span> <a href="?search_scope=actress&search_word=%E3%81%82&page=2">2</a> <a href="?search_scope=actress&search_word=%E3%81%82&page=2">次へ</a>`,
    );

    assert.equal(hasMinnanoSearchStructure(searchHtml), true);
    const page1 = parseSearchPage(searchHtml, 'https://www.minnano-av.com/search_result.php?search_scope=actress&search_word=%E3%81%82&search=+Go+');
    assert.equal(page1.candidates.length, 1, 'ignores sidebar/nav/work rows & deduplicates by id');
    assert.deepEqual(page1.candidates[0], {
        id: '1001',
        name: 'サンプル花子(所属X)',
        kana: 'さんぷるはなこ',
        romaji: 'Hanako Sample',
        url: 'https://www.minnano-av.com/actress1001.html',
        note: '（別表記Y）',
    });
    assert.equal(
        page1.nextUrl,
        'https://www.minnano-av.com/search_result.php?search_scope=actress&search_word=%E3%81%82&page=2',
    );

    const zeroHtml = wrapSearchHtml(`<tr><th>No Results</th></tr>`);
    const zero = parseSearchPage(zeroHtml);
    assert.equal(zero.candidates.length, 0);
    assert.equal(zero.nextUrl, null);

    assert.throws(() => parseSearchPage('<html><body><div>Broken</div></body></html>'), ParseError);
});

test('minnanoParser: selectCandidate exact, ASCII word-boundary contains, ambiguous & truncated rules', () => {
    const cands = [
        { id: '1', name: 'TestAlpha', kana: 'てすと', romaji: 'Test Alpha', url: 'https://www.minnano-av.com/actress1.html' },
        { id: '2', name: 'Alpha Beta(Tag)', kana: 'あるふぁ', romaji: 'Alpha Beta', url: 'https://www.minnano-av.com/actress2.html' },
        { id: '3', name: 'サンプル　太郎', kana: 'さんぷる', romaji: 'Sample Taro', url: 'https://www.minnano-av.com/actress3.html' },
        { id: '4', name: 'サンプル花子（B）', kana: 'はなこ', romaji: 'Hanako', url: 'https://www.minnano-av.com/actress4.html' },
    ];

    // Exact match ignoring whitespace & ASCII case
    const eqRes = selectCandidate(cands, ' サンプル 太郎 ');
    assert.equal(eqRes.kind, 'matched');
    if (eqRes.kind === 'matched') {
        assert.equal(eqRes.matchedBy, 'equal');
        assert.equal(eqRes.candidate.id, '3');
    }

    // Multiple exact matches -> ambiguous (never auto-pick)
    const multiEq = selectCandidate(
        [
            { id: '10', name: '同名モデル', kana: 'k1', romaji: 'r1', url: 'u1' },
            { id: '11', name: '同名 モデル', kana: 'k2', romaji: 'r2', url: 'u2' },
        ],
        '同名モデル',
    );
    assert.equal(multiEq.kind, 'ambiguous');
    if (multiEq.kind !== 'matched') assert.equal(multiEq.subtype, 'multiple_equal');

    // Pure ASCII >= 4 without breaking word boundary: 'Alpha Beta' matches 'Alpha Beta(Tag)' (boundary at '('), NOT 'TestAlpha'
    const asciiSafe = selectCandidate(cands, 'alpha beta');
    assert.equal(asciiSafe.kind, 'matched');
    if (asciiSafe.kind === 'matched') {
        assert.equal(asciiSafe.matchedBy, 'contains');
        assert.equal(asciiSafe.candidate.id, '2');
    }

    // Pure ASCII word boundary protection: 'Alpha' must NOT match 'TestAlpha' (preceded by 't'), only 'Alpha Beta(Tag)'
    const boundaryOnly = selectCandidate(
        [{ id: '1', name: 'TestAlpha', kana: '', romaji: '', url: 'u1' }],
        'Alpha',
    );
    assert.equal(boundaryOnly.kind, 'ambiguous');
    if (boundaryOnly.kind !== 'matched') assert.equal(boundaryOnly.subtype, 'no_name_match');

    // Pure ASCII <= 3 ('Rio') must NOT auto-match 'Rio(X)' or 'Mario'
    const shortAscii = selectCandidate(
        [{ id: '9', name: 'Rio(X)', kana: '', romaji: '', url: 'u9' }],
        'Rio',
    );
    assert.equal(shortAscii.kind, 'ambiguous');
    if (shortAscii.kind !== 'matched') assert.equal(shortAscii.subtype, 'short_query');

    // Non-ASCII >= 3 contains match
    const nonAsciiContains = selectCandidate(cands, 'サンプル花子');
    assert.equal(nonAsciiContains.kind, 'matched');
    if (nonAsciiContains.kind === 'matched') {
        assert.equal(nonAsciiContains.matchedBy, 'contains');
        assert.equal(nonAsciiContains.candidate.id, '4');
    }

    // Non-ASCII <= 2 must NOT auto-match contains
    const shortNonAscii = selectCandidate(
        [{ id: '4', name: 'サンプル花子（B）', kana: '', romaji: '', url: 'u4' }],
        '花子',
    );
    assert.equal(shortNonAscii.kind, 'ambiguous');
    if (shortNonAscii.kind !== 'matched') assert.equal(shortNonAscii.subtype, 'short_query');

    // Zero candidates -> not_found
    const zero = selectCandidate([], '不存在演员');
    assert.equal(zero.kind, 'not_found');
    if (zero.kind !== 'matched') assert.equal(zero.subtype, 'zero_candidates');

    // Truncated -> always ambiguous
    const trunc = selectCandidate(cands, 'サンプル 太郎', true);
    assert.equal(trunc.kind, 'ambiguous');
    if (trunc.kind !== 'matched') assert.equal(trunc.subtype, 'truncated');
});

test('minnanoParser: detail heading with spaced romaji, NFKC, sizeRaw, aliases & quality gate', () => {
    const detailHtml = `<!DOCTYPE html>
<html><body>
  <section id="main-section" class="main-column details">
    <h1>モデル テスト<span>もでる てすと / Model Test Space</span></h1>
    <div class="act-profile">
      <table>
        <tr><td><h2>モデル テスト もでる てすと / Model Test Space</h2></td></tr>
        <tr><td><span>別名</span><p>旧名A(旧) （きゅうめい / Old Name A）</p></td></tr>
        <tr><td><span>別名</span><p>仮名B (かりな / Kari B)</p></td></tr>
        <tr><td><span>別名</span><p>単名C(2021)</p></td></tr>
        <tr><td><span>生年月日</span><p>1998年5月6日 （現在 28歳）</p></td></tr>
        <tr><td><span>血液型</span><p>不明</p></td></tr>
        <tr><td><span>サイズ</span><p>Ｔ１６０ / Ｂ８８（Ｆカップ） / Ｗ５９ / Ｈ８５ / Ｓ</p></td></tr>
        <tr><td><span>出身地</span><p>東京都</p></td></tr>
        <tr><td><span>所属事務所</span><p>非公開</p></td></tr>
        <tr><td><span>趣味・特技</span><p>-</p></td></tr>
        <tr><td><span>AV出演期間</span><p>2022年 -</p></td></tr>
      </table>
      <div class="tagarea"><a href="#">スレンダー</a></div>
    </div>
  </section>
</body></html>`;

    assert.equal(hasMinnanoDetailStructure(detailHtml), true);
    const profile = parseDetailPage(detailHtml, '2026');
    assert.equal(profile.minnano_id, '2026');
    assert.equal(profile.minnano_name, 'モデル テスト');
    assert.equal(profile.kana, 'もでる てすと');
    assert.equal(profile.romaji, 'Model Test Space');
    assert.equal(profile.birthday, '1998-05-06');
    assert.equal(profile.bloodType, '');
    assert.equal(profile.heightCm, '160');
    assert.equal(profile.bustCm, '88');
    assert.equal(profile.cup, 'F');
    assert.equal(profile.waistCm, '59');
    assert.equal(profile.hipCm, '85');
    assert.equal(profile.shoeSize, '');
    assert.equal(profile.sizeRaw, 'Ｔ１６０ / Ｂ８８（Ｆカップ） / Ｗ５９ / Ｈ８５ / Ｓ');
    assert.equal(profile.birthplace, '東京都');
    assert.equal(profile.agency, '');
    assert.equal(profile.hobby, '');
    assert.equal(profile.debutYear, '2022');
    assert.deepEqual(profile.tags, ['スレンダー']);
    assert.deepEqual(profile.aliasReadings, [
        { name: '旧名A(旧)', kana: 'きゅうめい', romaji: 'Old Name A' },
        { name: '仮名B', kana: 'かりな', romaji: 'Kari B' },
        { name: '単名C(2021)', kana: '', romaji: '' },
    ]);
    assert.equal(profile.aliases.includes('旧名A(旧)'), true);
    assert.equal(profile.aliases.includes('Old Name A'), true);
    assert.equal(profile.aliases.includes('単名C(2021)'), true);
    assert.equal(assertMinnanoQuality(profile) >= 2, true);

    // Empty size line without digits -> sizeRaw empty
    assert.deepEqual(parseSize('T / B / W / H / S'), {
        sizeRaw: '',
        heightCm: '',
        bustCm: '',
        waistCm: '',
        hipCm: '',
        cup: '',
        shoeSize: '',
    });

    // splitAlias preserves non-reading half-width parens & parses pure-kana half-width readings
    assert.deepEqual(splitAlias('テスト名(旧所属)'), [{ name: 'テスト名(旧所属)', kana: '', romaji: '' }]);
    assert.deepEqual(splitAlias('テスト名(TeamA)'), [{ name: 'テスト名(TeamA)', kana: '', romaji: '' }]);
    assert.deepEqual(splitAlias('テスト名(てすとめい)'), [{ name: 'テスト名', kana: 'てすとめい', romaji: '' }]);

    // Quality gate fails if < 2 BIO_KEYS even when name/kana/tags exist
    const lowHtml = `<!DOCTYPE html><html><body>
      <section id="main-section" class="main-column details">
        <h1>単名テスト<span>たんめい / Single</span></h1>
        <div class="act-profile">
          <table>
            <tr><td><span>出身地</span><p>大阪府</p></td></tr>
            <tr><td><span>血液型</span><p>なし</p></td></tr>
          </table>
          <div class="tagarea"><a href="#">Tag1</a></div>
        </div>
      </section>
    </body></html>`;
    const lowProfile = parseDetailPage(lowHtml, '3030');
    assert.equal(countFilledBioKeys(lowProfile), 1);
    assert.throws(() => assertMinnanoQuality(lowProfile), QualityError);

    // Structure gate missing -> ParseError
    assert.throws(() => parseDetailPage('<html><body>No profile</body></html>', '1'), ParseError);

    // Manual URL validation
    assert.equal(validateMinnanoManualUrl('https://www.minnano-av.com/actress12345.html?ref=1'), 'https://www.minnano-av.com/actress12345.html');
    assert.equal(validateMinnanoManualUrl('/actress99.html'), 'https://www.minnano-av.com/actress99.html');
    assert.equal(validateMinnanoManualUrl('https://example.com/actress123.html'), null);
    assert.equal(extractMinnanoIdFromUrl('https://www.minnano-av.com/actress12345.html'), '12345');
});
