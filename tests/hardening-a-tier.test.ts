import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import config from '../electron/config';
import { readRegistry, setDiskLabel, syncRegistry } from '../electron/utils/driveIdentity';
import { isSafeSubRelPath, relOfPath } from '../electron/server/assistant/lib/textNormalize';
import { createJob, snapshotJob } from '../electron/server/assistant/stores/jobs';
import { recordScrapePersistFailure } from '../electron/server/assistant/scrape/scrapeControl';

test('isSafeSubRelPath 拦截空路径、逃逸段与非法前缀', () => {
    assert.equal(isSafeSubRelPath(relOfPath('#FE91E472/演员/三上悠亚')), true);
    assert.equal(isSafeSubRelPath(relOfPath('H:\\演员\\三上悠亚')), true);
    assert.equal(isSafeSubRelPath('actors/a/avatar.jpg'), true);

    assert.equal(isSafeSubRelPath(''), false);
    assert.equal(isSafeSubRelPath(relOfPath('#FE91E472/')), false);
    assert.equal(isSafeSubRelPath('../outside'), false);
    assert.equal(isSafeSubRelPath('actors/../../outside'), false);
    assert.equal(isSafeSubRelPath('./actors'), false);
    assert.equal(isSafeSubRelPath('C:actors'), false);
    assert.equal(isSafeSubRelPath('actors\0bad'), false);
});

test('driveIdentity 并发 setDiskLabel 与 syncRegistry 不互相覆盖且无残留 tmp', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ff-drive-reg-'));
    const prevBase = config.userBasePath;
    config.userBasePath = tmpDir;
    try {
        await Promise.all([
            setDiskLabel('AAAA1111', '主力盘'),
            setDiskLabel('BBBB2222', '备份盘'),
            syncRegistry(
                [{ serial: 'CCCC3333', drive: 'X', root: 'X:/', label: '' }],
                '2026-12-18 18:00:00',
            ),
        ]);

        const reg = await readRegistry();
        assert.equal(reg.AAAA1111?.label, '主力盘');
        assert.equal(reg.BBBB2222?.label, '备份盘');
        assert.equal(reg.CCCC3333?.lastSeenAt, '2026-12-18 18:00:00');

        const files = await fs.readdir(tmpDir);
        assert.deepEqual(files, ['disks.json']);
    } finally {
        config.userBasePath = prevBase;
        await fs.rm(tmpDir, { recursive: true, force: true });
    }
});

test('recordScrapePersistFailure 累计 persistErrors 并透出到 snapshotJob', () => {
    const job = createJob('metadata-http', 1);
    assert.equal('persistErrors' in snapshotJob(job), false);

    recordScrapePersistFailure(job, 'updateItems', new Error('sqlite busy'));
    recordScrapePersistFailure(job, 'markTombstone', new Error('disk full'));

    assert.equal(job.persistErrors, 2);
    assert.equal(snapshotJob(job).persistErrors, 2);
});
