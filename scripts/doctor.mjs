#!/usr/bin/env node
/**
 * `npm run doctor` —— 接手 3 分钟说清现状（SWEEP-PLAN P1-3）。
 *
 * 只报**客观可复算**的四件事：仓库状态 / 运行环境 / 数据体量 / 文档与记忆的体量红线。
 * 不跑 typecheck / test（44 秒且会污染"上次验证"的语义）；要看验证结果就直接跑那两条命令。
 * 不做判断、不给建议 —— 判断留给读它的人。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = process.cwd();
const DATA_DIR = path.join(os.homedir(), '.file-finder');
const MEMORY_CAP = 14_500; // 记忆索引硬顶（2026-12-05 主人裁定，只许降不许涨）
const MEMORY_FILE = path.join(ROOT, '.workbuddy/memory/MEMORY.md');

function sh(args) {
    try {
        return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
    } catch {
        return '';
    }
}

function localTime(d) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function human(bytes) {
    if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(2) + ' GB';
    if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + ' MB';
    if (bytes >= 1024) return (bytes / 1024).toFixed(0) + ' KB';
    return bytes + ' B';
}

function dirSize(p) {
    let total = 0;
    const walk = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const full = path.join(d, e.name);
            if (e.isDirectory()) walk(full);
            else if (e.isFile()) {
                try {
                    total += fs.statSync(full).size;
                } catch { /* 文件正在被写：跳过，不阻断 */ }
            }
        }
    };
    try {
        walk(p);
    } catch { /* 目录不存在 */ }
    return total;
}

const out = [];
const line = (s = '') => out.push(s);

// ── 1. 仓库 ─────────────────────────────────────────────
line('## 仓库');
line('  分支      ' + (sh(['rev-parse', '--abbrev-ref', 'HEAD']) || '(非 git 仓库)'));
const dirty = sh(['status', '--porcelain', '-uall']).split('\n').filter(Boolean);
line('  未提交    ' + (dirty.length === 0 ? '0（干净）' : dirty.length + ' 个'));
for (const d of dirty.slice(0, 8)) line('            ' + d);
if (dirty.length > 8) line(`            …另有 ${dirty.length - 8} 个`);
const ahead = sh(['rev-list', '--count', 'origin/master..HEAD']);
const behind = sh(['rev-list', '--count', 'HEAD..origin/master']);
if (ahead || behind) line(`  与远端    ahead ${ahead || 0} / behind ${behind || 0}`);
line('  最近提交  ' + (sh(['log', '-1', '--pretty=%h %s']) || '-'));

// ── 2. 环境 ─────────────────────────────────────────────
line('## 环境');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const needNode = (pkg.engines?.node ?? '').replace(/[^\d.]/g, '');
line(`  node      ${process.version}` + (needNode ? `（要求 ≥${needNode}）` : ''));
let npmVersion = '(n/a)';
try {
    npmVersion = execFileSync('npm', ['--version'], { encoding: 'utf8', shell: true }).trim();
} catch { /* 没有 npm 也不该挡住 doctor */ }
line('  npm       ' + npmVersion);
line('  依赖      ' + (fs.existsSync(path.join(ROOT, 'node_modules')) ? 'node_modules 已装' : '⚠ 未装'));
line('  lock      ' + (fs.existsSync(path.join(ROOT, 'package-lock.json')) ? 'package-lock.json 存在' : '⚠ 缺'));

// ── 3. 数据（只读，不读移动盘）───────────────────────────
line('## 数据（C 盘，只读）');
if (fs.existsSync(DATA_DIR)) {
    line(`  ~/.file-finder  ${human(dirSize(DATA_DIR))}`);
    for (const name of ['library.sqlite', 'bin.sqlite', 'cache.sqlite', 'rules.json']) {
        const p = name === 'rules.json' ? path.join(DATA_DIR, 'assistant', name) : path.join(DATA_DIR, name);
        try {
            const st = fs.statSync(p);
            line(`    ${name.padEnd(16)}${human(st.size).padStart(8)}  ${localTime(st.mtime)}`);
        } catch { /* 不存在就不列 */ }
    }
} else {
    line('  ~/.file-finder  不存在（还没建库）');
}

// ── 4. 源码体量（"情报"，不是任务：超了不要求谁去拆，只是让人知道）──
line('## 源码');
const SRC_EXT = ['.ts', '.vue', '.less'];
const srcFiles = [];
(function walkSrc(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, e.name);
        if (e.isDirectory()) walkSrc(full);
        else if (SRC_EXT.includes(path.extname(e.name))) srcFiles.push(full);
    }
})(path.join(ROOT, 'src'));
(function walkSrc(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const full = path.join(d, e.name);
        if (e.isDirectory()) walkSrc(full);
        else if (SRC_EXT.includes(path.extname(e.name))) srcFiles.push(full);
    }
})(path.join(ROOT, 'electron'));

const sized = srcFiles.map((f) => [fs.readFileSync(f, 'utf8').split('\n').length, path.relative(ROOT, f).replace(/\\/g, '/')]);
const totalLines = sized.reduce((n, [l]) => n + l, 0);
const over800 = sized.filter(([l]) => l > 800);
line(`  文件      ${sized.length} 个（.ts/.vue/.less）· ${totalLines} 行`);
line(`  >800 行   ${over800.length} 个` + (over800.length ? '（不要求拆，见 eslint.config.js 文件头）' : ''));
for (const [l, f] of sized.sort((a, b) => b[0] - a[0]).slice(0, 3)) line(`            ${String(l).padStart(5)}  ${f}`);

// ── 5. 文档与记忆 ───────────────────────────────────────
line('## 文档与记忆');
const docs = fs.existsSync(path.join(ROOT, 'docs'))
    ? fs.readdirSync(path.join(ROOT, 'docs')).filter((f) => f.endsWith('.md')).length
    : 0;
line(`  docs       ${docs} 篇（顶层 .md）`);
const invalid = path.join(ROOT, 'docs/INVALIDATED.md');
if (fs.existsSync(invalid)) {
    const rows = fs.readFileSync(invalid, 'utf8').split('\n').filter((l) => l.startsWith('| `'));
    line(`  已失效登记 ${rows.length} 条  ⇒ 引用 docs 前先扫 docs/INVALIDATED.md`);
}
try {
    const bytes = fs.statSync(MEMORY_FILE).size;
    const over = bytes > MEMORY_CAP;
    line(`  MEMORY.md  ${bytes} / ${MEMORY_CAP} B` + (over ? `  ⚠ 超 ${bytes - MEMORY_CAP} B` : '  ✓'));
} catch {
    line('  MEMORY.md  (不存在)');
}

console.log(out.join('\n'));
