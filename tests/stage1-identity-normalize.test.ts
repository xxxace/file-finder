import test from 'node:test';
import assert from 'node:assert/strict';
import { isSubtitleFile } from '../electron/server/subtitleExt';
import { normalizeActorName, toKanjiVariant, cleanActorFolderName, relOfPath } from '../electron/server/assistant/lib/textNormalize';
import { resolveWorkIdentity, parseTitle } from '../electron/server/assistant/lib/match';

test('subtitle extension detection recognizes same-dir subtitle sidecars', () => {
    assert.equal(isSubtitleFile('SSIS-001.zh.srt'), true);
    assert.equal(isSubtitleFile('SSIS-001.ASS'), true);
    assert.equal(isSubtitleFile('SSIS-001.mp4'), false);
});

test('textNormalize unifies kanji variants, actor cleaning, and anchor rel paths', () => {
    assert.equal(toKanjiVariant('三上悠亚'), '三上悠亜');
    assert.equal(toKanjiVariant('桥本有菜'), '橋本有菜');
    assert.equal(normalizeActorName(' 三上·悠亜 '), '三上悠亜');
    assert.equal(cleanActorFolderName('[S1] 河北彩花 4K', (s) => !!parseTitle(s).id), '河北彩花');
    assert.equal(cleanActorFolderName('SSIS-001', (s) => !!parseTitle(s).id), '');
    assert.equal(relOfPath('#ABCD1234/演员/SSIS-001'), '演员/SSIS-001');
    assert.equal(relOfPath('H:\\影片\\SSIS-001\\'), '影片/SSIS-001');
});

test('resolveWorkIdentity maps strict IDs cleanly and flags non-IDs unconfident', () => {
    assert.deepEqual(resolveWorkIdentity('ssis-001-cd2'), {
        workKey: 'SSIS-001', displayQuery: 'SSIS-001', part: 2, confident: true,
    });
    assert.equal(resolveWorkIdentity('旅行记录').confident, false);
});
