/**
 * 一次性只读探针：拿**真库的副本**跑类型归一，量归一的实际效果。
 * 只读真库（先 backup 到临时目录），不写 `~/.file-finder`、不碰移动盘。
 *
 * 用法（在仓库根目录）：
 *   npx esbuild docs/probes/tag-normalize/probe.ts --bundle --platform=node \
 *     --format=esm --external:electron --outfile=/tmp/tag-probe.mjs && node /tmp/tag-probe.mjs
 *
 * ⚠️ 只输出聚合数据（条数、类型名、改名对照）。**不要**打印 work_key/标题 —— 那是真番号。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { initLibraryDb, closeLibraryDb, getLibraryDb } from '../../../electron/server/libraryDb';

const SOURCE = path.join(os.homedir(), '.file-finder', 'library.sqlite');

function collect(map: Map<string, Set<string>>, key: string, value: string): void {
    const set = map.get(key) ?? new Set<string>();
    set.add(value);
    map.set(key, set);
}

async function main(): Promise<void> {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-tag-probe-'));
    const copyPath = path.join(tmpDir, 'library.sqlite');
    const src = new DatabaseSync(SOURCE, { readOnly: true });
    await backup(src, copyPath);
    src.close();

    const t0 = Date.now();
    await initLibraryDb(tmpDir);
    const ms = Date.now() - t0;
    const conn = getLibraryDb();

    const works = (conn.prepare('SELECT COUNT(*) AS n FROM works').get() as { n: number }).n;
    const tags = (conn.prepare('SELECT COUNT(*) AS n FROM tags').get() as { n: number }).n;
    const workTags = (conn.prepare('SELECT COUNT(*) AS n FROM work_tags').get() as { n: number }).n;
    const aliases = (conn.prepare('SELECT COUNT(*) AS n FROM tag_aliases').get() as { n: number }).n;

    // 原始串 → 归一后的显示名（只列真的变了的）
    const rawByKey = new Map<string, Set<string>>();
    for (const row of conn.prepare('SELECT tag_key, alias_raw FROM tag_aliases').all() as Array<{
        tag_key: string;
        alias_raw: string;
    }>) {
        collect(rawByKey, row.tag_key, row.alias_raw);
    }
    const nameByKey = new Map(
        (conn.prepare('SELECT tag_key, name FROM tags').all() as Array<{ tag_key: string; name: string }>).map(
            (r) => [r.tag_key, r.name],
        ),
    );

    const merged: string[] = [];
    const renamed: string[] = [];
    for (const [key, raws] of rawByKey) {
        const name = nameByKey.get(key) ?? key;
        if (raws.size > 1) merged.push(`${name}  <- ${[...raws].join(' / ')}`);
        else if (!raws.has(name)) renamed.push(`${[...raws][0]}  -> ${name}`);
    }

    // 没有归一的「裸」作品（应该为 0）
    const bareRow = conn
        .prepare(`
            SELECT COUNT(*) AS n FROM works w
            WHERE w.tags_json IS NOT NULL AND w.tags_json NOT IN ('', '[]', 'null')
              AND NOT EXISTS (SELECT 1 FROM work_tags wt WHERE wt.work_key = w.work_key)
        `)
        .get() as { n: number };

    const lines = [
        '# 类型归一 · 真库副本实测（docs/probes/tag-normalize/probe.ts）',
        '',
        `作品 ${works} · 归一后类型 ${tags} · work_tags 行 ${workTags} · 别名 ${aliases} · 初始化耗时 ${ms}ms`,
        `有原始串但没有归一结果的作品：${bareRow.n}（应为 0）`,
        '',
        `## 归并（多个原始串 → 一个概念）：${merged.length} 组`,
        ...merged.map((m) => `- ${m}`),
        '',
        `## 改名（显示名与库里的原始串不同）：${renamed.length} 个`,
        ...renamed.map((m) => `- ${m}`),
        '',
    ];
    console.log(lines.join('\n'));

    await closeLibraryDb();
    fs.rmSync(tmpDir, { recursive: true, force: true });
}

void main();
