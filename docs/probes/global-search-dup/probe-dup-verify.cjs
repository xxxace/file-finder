// 只读探针：示例番号A 全盘搜索重复问题的真库取证。
// 不写库、不改任何文件，只读 cache.sqlite 并解压匹配行，输出脱敏证据到 stdout。
const { DatabaseSync } = require('node:sqlite');
const zlib = require('node:zlib');
const os = require('node:os');
const path = require('node:path');

const DB = path.join(os.homedir(), '.file-finder', 'cache.sqlite');
const KW = 'maguro-030';

const conn = new DatabaseSync(DB, { readOnly: true });

// —— 脱敏：serial / 目录段打码，番号保留前 3 后 3 —— //
const mask = (s) => String(s ?? '').replace(/[^/\\]/g, '*');
const maskName = (n) => {
    const s = String(n ?? '');
    if (s.length <= 6) return '*'.repeat(s.length);
    return s.slice(0, 3) + '*'.repeat(s.length - 6) + s.slice(-3);
};

// 1) 库里所有含该关键词的行
const rows = conn.prepare(`
    SELECT serial, rel_path, rel_path_lower, mode, v, count, create_at, dir_mtime
    FROM cache_entries WHERE mode = 'cover'
`).all();

let hitRows = 0;
const report = [];
for (const row of rows) {
    const blob = conn.prepare('SELECT data_zstd FROM cache_entries WHERE serial=? AND rel_path_lower=? AND mode=?')
        .get(row.serial, row.rel_path_lower, row.mode)?.data_zstd;
    if (!blob) continue;
    let items;
    try {
        items = JSON.parse(zlib.zstdDecompressSync(blob).toString('utf8'));
    } catch (e) { continue; }
    const hits = items.filter(it => String(it.n || '').toLowerCase().includes(KW));
    if (!hits.length) continue;
    hitRows++;
    for (const it of hits) {
        // 复刻 searchAll 的去重键
        const dir = it.d !== undefined ? it.d : row.rel_path;
        const dedupKey = `${row.serial}\u0000${String(dir || '').toLowerCase()}\u0000${String(it.n || '').toLowerCase()}\u0000${it.t}`;
        // 字节级差异检查
        const bytes = Buffer.from(String(it.n), 'utf8');
        const suspicious = /\s$|^\s|\u3000|\uFEFF/.test(String(it.n)) || /\s$|^\s|\u3000/.test(String(dir));
        report.push({
            serial_masked: mask(row.serial),
            rel_path_masked: mask(row.rel_path),
            count_in_doc: row.count,
            item: {
                dir: mask(dir),
                dir_len: String(dir).length,
                name: maskName(it.n),
                name_codepoints: [...String(it.n)].map(c => c.codePointAt(0).toString(16)).join(','),
                name_bytes: bytes.length,
                type: it.t,
                size: it.s,
            },
            dedupKey_masked: mask(dedupKey),
            suspicious_whitespace: suspicious,
        });
    }
}

console.log(JSON.stringify({
    db: 'cache.sqlite (readOnly)',
    keyword_masked: maskName('示例番号A'),
    total_cover_rows: rows.length,
    hit_rows: hitRows,
    total_hits: report.length,
    report,
}, null, 2));
