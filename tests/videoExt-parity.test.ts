import test from 'node:test';
import assert from 'node:assert/strict';
import { VIDEO_EXT } from '../electron/server/videoExt';
import { RENDER_VIDEO_EXT, RENDER_VIDEO_EXT_RE } from '../src/utils/videoExt';

/**
 * 视频扩展名有两份：服务端真相源 + 渲染层副本（渲染层不能 import 服务端那份，
 * 会拖进 node 侧依赖）。两边靠"约定同步" ⇒ 漂移时没有任何信号。
 * 这个测试就是那道信号：加格式时漏改一边，这里立刻红。
 */
test('视频扩展名：渲染层副本与服务端真相源同集，且正则认得出每一个', () => {
    assert.deepEqual(
        [...RENDER_VIDEO_EXT].sort(),
        [...VIDEO_EXT].sort(),
        '两边名单不一致：改 electron/server/videoExt.ts 后要同步 src/utils/videoExt.ts',
    );

    for (const ext of VIDEO_EXT) {
        assert.ok(RENDER_VIDEO_EXT_RE.test(`no-123.${ext}`), `渲染层正则认不出 .${ext}`);
        assert.ok(RENDER_VIDEO_EXT_RE.test(`no-123.${ext.toUpperCase()}`), `大小写不敏感失效：.${ext}`);
    }
    assert.ok(!RENDER_VIDEO_EXT_RE.test('no-123.jpg'), '图片不该被当视频');
});
