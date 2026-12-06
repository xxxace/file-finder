import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyDirCoverName, PERSON_COVER_FILES, CATEGORY_COVER_FILES, DIR_COVER_FILES } from '../electron/server/services/dirCover';
import { encodeCacheData, decodeCacheData } from '../electron/server/cacheCodec';
import { evaluateWorkDir } from '../electron/server/services/folderClassify';
import type { FileInfo } from '../shared/contracts';

test('dirCover classifies person vs category vs work cover names', () => {
    assert.deepEqual([...PERSON_COVER_FILES], ['avatar.jpg', 'avatar.webp']);
    assert.deepEqual([...CATEGORY_COVER_FILES], ['cover.jpg', 'cover.webp']);
    assert.deepEqual(DIR_COVER_FILES, ['avatar.jpg', 'cover.jpg', 'avatar.webp', 'cover.webp']);
    assert.equal(classifyDirCoverName('avatar.jpg'), 'person');
    assert.equal(classifyDirCoverName('AVATAR.WEBP'), 'person');
    assert.equal(classifyDirCoverName('cover.webp'), 'category');
    assert.equal(classifyDirCoverName('COVER.JPG'), 'category');
    assert.equal(classifyDirCoverName('SSIS-001.jpg'), null);
});

test('evaluateWorkDir enforces photo-only, subdir, single/multi-video, and role rules', () => {
    // 1. Photo-only folder (0 videos) stays folder
    assert.equal(
        evaluateWorkDir('PhotoSet', ['001.jpg', '002.jpg', '003.jpg'], false),
        null,
    );

    // 2. Single-video folder with cover + video + srt collapses to work
    assert.deepEqual(
        evaluateWorkDir('SSIS-001', ['SSIS-001.jpg', 'SSIS-001.mp4', 'SSIS-001.srt'], false),
        {
            coverFile: 'SSIS-001.jpg',
            otherFiles: ['SSIS-001.mp4', 'SSIS-001.srt'],
        },
    );

    // 3. Folder with nested subfolder subs/ stays folder
    assert.equal(
        evaluateWorkDir('SSIS-002', ['SSIS-002.jpg', 'SSIS-002.mp4'], true),
        null,
    );

    // 4. Multi-video with cover.jpg + same workKey collapses to work
    assert.deepEqual(
        evaluateWorkDir('MultiSame', ['cover.jpg', 'SSIS-001-CD1.mp4', 'SSIS-001-CD2.mp4'], false),
        {
            coverFile: 'cover.jpg',
            otherFiles: ['SSIS-001-CD1.mp4', 'SSIS-001-CD2.mp4'],
        },
    );

    // 5. Multi-video with cover.jpg + different workKeys stays folder (category)
    assert.equal(
        evaluateWorkDir('MultiMixed', ['cover.jpg', 'SSIS-001.mp4', 'IPX-002.mp4'], false),
        null,
    );
    assert.equal(classifyDirCoverName('cover.jpg'), 'category');

    // 6. Folder with avatar.jpg + bare videos stays folder (person)
    assert.equal(
        evaluateWorkDir('ActorA', ['avatar.jpg', 'SSIS-001.mp4'], false),
        null,
    );
    assert.equal(classifyDirCoverName('avatar.jpg'), 'person');
});

test('cacheCodec round-trips work and folderRole and decodes legacy image+files', () => {
    const items: FileInfo[] = [
        {
            dir: 'SSIS-001',
            name: 'SSIS-001',
            isDirectory: false,
            ext: 'jpg',
            type: 'work',
            size: 1234,
            files: [{ name: 'SSIS-001.mp4', size: 1000 }],
        },
        {
            dir: '',
            name: 'ActorA',
            isDirectory: true,
            ext: '',
            type: 'folder',
            size: 0,
            folderRole: 'person',
        },
        {
            dir: 'Legacy',
            name: 'OLD-001',
            isDirectory: false,
            ext: 'jpg',
            type: 'image',
            size: 500,
            files: [{ name: 'OLD-001.mp4', size: 400 }],
        },
    ];

    const blob = encodeCacheData('', items);
    const decoded = decodeCacheData('', blob);

    assert.equal(decoded[0].type, 'work');
    assert.equal(decoded[0].isDirectory, false);
    assert.deepEqual(decoded[0].files, [{ name: 'SSIS-001.mp4', size: 1000 }]);

    assert.equal(decoded[1].type, 'folder');
    assert.equal(decoded[1].folderRole, 'person');

    assert.equal(decoded[2].type, 'image');
    assert.deepEqual(decoded[2].files, [{ name: 'OLD-001.mp4', size: 400 }]);
});
