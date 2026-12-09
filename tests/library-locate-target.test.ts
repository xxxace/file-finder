import test from 'node:test';
import assert from 'node:assert/strict';
import { locateInFiles, resolveLocationTarget } from '../src/components/WorkPreview/locationTarget';
import type { WorkLocationRow } from '../shared/contracts';

const row = (over: Partial<WorkLocationRow>): WorkLocationRow => ({
    serial: 'SN0000TEST',
    relPath: 'a/b',
    kind: 'work',
    label: 'TEST-DISK',
    path: 'G:/a/b',
    online: true,
    ...over,
});

test('online work folder locates its parent layer and keeps the folder as focus key', () => {
    assert.deepEqual(resolveLocationTarget(row({})), { path: 'G:/a', focusKey: 'G:/a/b' });
});

test('drive-root parent keeps the trailing slash', () => {
    assert.deepEqual(
        resolveLocationTarget(row({ relPath: 'workA', path: 'G:/workA' })),
        { path: 'G:/', focusKey: 'G:/workA' },
    );
});

test('bare-file work locates the directory holding the video', () => {
    assert.deepEqual(
        resolveLocationTarget(row({ kind: 'bare-file', relPath: 'x/y/v.mp4', path: 'H:/x/y/v.mp4' })),
        { path: 'H:/x/y', focusKey: 'H:/x/y/v.mp4' },
    );
});

test('offline location navigates with its read-only anchor instead of being refused', () => {
    const loc = row({ online: false, relPath: 'a/b', path: '#SN0000TEST/a/b' });
    const calls: string[] = [];
    locateInFiles(loc, {
        beforeNavigate: () => calls.push('before'),
        navigate: (t) => calls.push(`nav:${t.path}|${t.focusKey}`),
    });
    // 文件页对锚点读缓存（零读盘），盘插回来自动升实时 —— 没有理由在入口拦下
    assert.deepEqual(calls, ['before', 'nav:#SN0000TEST/a|#SN0000TEST/a/b']);
});

test('offline anchor at the disk root layer normalises like the drive root', () => {
    assert.deepEqual(
        resolveLocationTarget(row({ online: false, relPath: 'workA', path: '#SN0000TEST/workA' })),
        { path: '#SN0000TEST', focusKey: '#SN0000TEST/workA' },
    );
});
