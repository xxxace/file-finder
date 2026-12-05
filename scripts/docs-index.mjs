#!/usr/bin/env node
/**
 * `npm run docs:index` —— 生成 `docs/INDEX.md`（SWEEP-PLAN P1-4）。
 *
 * 分类只有三条，机械可复算，不做人工判断：
 *   已失效 = 出现在 `docs/INVALIDATED.md` 的登记表里
 *   在用   = 被 MEMORY.md / AGENTS.md / SWEEP-PLAN / INVALIDATED 提到文件名
 *   历史   = 其余（归档：只在追根因时按需打开）
 *
 * 一句话标题取自每篇的第一个 `# ` 标题 —— 所以**文档必须有一级标题**，没有就报出来。
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const DOCS = path.join(ROOT, 'docs');
const OUT = path.join(DOCS, 'INDEX.md');

const referencedBy = ['.workbuddy/memory/MEMORY.md', 'AGENTS.md', 'docs/SWEEP-PLAN-2026-12-04.md', 'docs/INVALIDATED.md'];
const refText = referencedBy
    .map((p) => {
        try {
            return fs.readFileSync(path.join(ROOT, p), 'utf8');
        } catch {
            return '';
        }
    })
    .join('\n');

const invalidText = fs.readFileSync(path.join(DOCS, 'INVALIDATED.md'), 'utf8');
const invalidFiles = new Set(
    invalidText.split('\n').filter((l) => l.startsWith('| `')).map((l) => l.split('`')[1]),
);

const entries = [];
const noTitle = [];
for (const name of fs.readdirSync(DOCS).filter((f) => f.endsWith('.md') && f !== 'INDEX.md')) {
    const text = fs.readFileSync(path.join(DOCS, name), 'utf8');
    const h1 = (text.match(/^#\s+(.+)$/m) ?? [])[1];
    if (!h1) noTitle.push(name);
    const title = (h1 ?? '(无一级标题)').replace(/\s+/g, ' ').trim();
    const status = invalidFiles.has(name) ? '已失效' : refText.includes(name) ? '在用' : '历史';
    entries.push({ name, title, status });
}

const order = ['在用', '历史', '已失效'];
const md = [];
md.push('# docs 索引（自动生成）');
md.push('');
md.push('> 生成：`npm run docs:index`。**不要手改** —— 改了下次生成会覆盖。');
md.push('>');
md.push('> 分类判据（三条，机械可复算）：');
md.push('> - **已失效**：登记在 `INVALIDATED.md` ⇒ 可以读，**不许当现状执行**');
md.push('> - **在用**：被 `MEMORY.md` / `AGENTS.md` / `SWEEP-PLAN` / `INVALIDATED` 提到文件名');
md.push('> - **历史**：其余（归档，追根因时按需打开；不是废纸）');
md.push('>');
md.push('> 一句话标题取自各篇的一级标题 —— 新增文档必须有一级标题，否则会落到下面的"缺标题"里。');
md.push('');
md.push('| 档 | 篇数 |');
md.push('|---|---|');
for (const st of order) md.push(`| ${st} | ${entries.filter((e) => e.status === st).length} |`);
md.push(`| **合计** | **${entries.length}** |`);
md.push('');
for (const st of order) {
    const rows = entries.filter((e) => e.status === st).sort((a, b) => a.name.localeCompare(b.name));
    md.push(`## ${st}（${rows.length}）`);
    md.push('');
    md.push('| 文件 | 一句话 |');
    md.push('|---|---|');
    for (const r of rows) md.push(`| [${r.name}](${r.name}) | ${r.title} |`);
    md.push('');
}
if (noTitle.length > 0) {
    md.push('## 缺一级标题（补上再跑一次）');
    md.push('');
    for (const n of noTitle) md.push(`- ${n}`);
    md.push('');
}

fs.writeFileSync(OUT, md.join('\n'), 'utf8');
console.log(`docs/INDEX.md 已生成：${entries.length} 篇（` +
    order.map((s) => `${s} ${entries.filter((e) => e.status === s).length}`).join(' / ') + '）');
if (noTitle.length > 0) console.log(`⚠ ${noTitle.length} 篇没有一级标题：` + noTitle.join(', '));
