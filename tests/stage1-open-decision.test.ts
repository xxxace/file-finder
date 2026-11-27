import test from 'node:test';
import assert from 'node:assert/strict';
import { decideOpen, isDirCard, isMultiFileCard, playableVideosOf } from '../src/views/FileFinder/openDecision';

test('single-video work with same-dir subtitles opens directly without multi-file picker', () => {
    const item = {
        dir: 'H:/影片/SSIS-001',
        name: 'SSIS-001',
        type: 'work',
        files: [
            { name: 'SSIS-001.mp4', size: 1000 },
            { name: 'SSIS-001.zh.srt', size: 10 },
            { name: 'SSIS-001.ass', size: 20 },
        ],
    };
    assert.equal(isDirCard(item), true);
    assert.equal(playableVideosOf(item.files).length, 1);
    assert.equal(isMultiFileCard(item), false);
    assert.deepEqual(decideOpen(item, false), { kind: 'open-item' });
});

test('multi-part work triggers pick-from-list and excludes subtitles from playableVideosOf', () => {
    const item = {
        dir: 'H:/影片/SSIS-002',
        name: 'SSIS-002',
        type: 'work',
        files: [
            { name: 'SSIS-002-CD1.mp4', size: 1000 },
            { name: 'SSIS-002-CD2.mp4', size: 1000 },
            { name: 'SSIS-002-CD1.srt', size: 10 },
        ],
    };
    assert.equal(playableVideosOf(item.files).length, 2);
    assert.equal(isMultiFileCard(item), true);
    assert.deepEqual(decideOpen(item, false), { kind: 'pick-from-list' });
});

test('legacy image+files, plain image, and folder keep expected open decisions', () => {
    assert.deepEqual(decideOpen({
        dir: 'H:/a', name: 'a', type: 'image',
        files: [{ name: 'a.mp4', size: 100 }, { name: 'a.srt', size: 5 }],
    }, false), { kind: 'open-item' });
    assert.deepEqual(decideOpen({ dir: 'H:/p', name: 'pic', type: 'image' }, false), { kind: 'preview' });
    assert.deepEqual(decideOpen({ dir: 'H:/f', name: 'actor', type: 'folder' }, false), { kind: 'drill', path: 'H:/f/actor' });
});
