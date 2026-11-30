// 验证探针：在 cache.sqlite 副本上复刻 repairBackslashEntries 的算法，
// 跑完后重放全盘搜索匹配，确认重复命中收敛为 1。可反复执行（幂等）。
const { DatabaseSync } = require('node:sqlite');
const zlib = require('node:zlib');
const path = require('node:path');

const DB = path.join(__dirname, 'cache-copy.sqlite');
const KW = 'maguro-030';
const norm = (p) => String(p).replace(/\\/g, '/');

const conn = new DatabaseSync(DB);

// —— 复刻修复算法 —— //
const rows = conn.prepare('SELECT serial, rel_path_lower, mode, rel_path, v, count, bytes, create_at, dir_mtime, data_zstd FROM cache_entries WHERE instr(rel_path, char(92)) > 0').all();
const canonAt = conn.prepare('SELECT create_at FROM cache_entries WHERE serial = ? AND rel_path_lower = ? AND mode = ?');
const del = conn.prepare('DELETE FROM cache_entries WHERE serial = ? AND rel_path_lower = ? AND mode = ?');
const upsert = conn.prepare('INSERT OR REPLACE INTO cache_entries (serial, rel_path_lower, mode, rel_path, v, count, bytes, create_at, dir_mtime, data_zstd) VALUES (?,?,?,?,?,?,?,?,?,?)');
let rewritten = 0, merged = 0;
conn.exec('BEGIN IMMEDIATE');
for (const row of rows) {
    const relPath = norm(row.rel_path);
    const relPathLower = relPath.toLowerCase();
    const canon = canonAt.get(row.serial, relPathLower, row.mode);
    if (canon && String(canon.create_at) > String(row.create_at)) { del.run(row.serial, row.rel_path_lower, row.mode); merged++; continue; }
    const items = JSON.parse(zlib.zstdDecompressSync(row.data_zstd).toString('utf8'))
        .map(it => (typeof it.d === 'string' && it.d.includes('\\') ? { ...it, d: norm(it.d) } : it));
    const blob = zlib.zstdCompressSync(Buffer.from(JSON.stringify(items)), { params: { [zlib.constants.ZSTD_c_compressionLevel]: 9 } });
    upsert.run(row.serial, relPathLower, row.mode, relPath, row.v, row.count, row.bytes || 0, row.create_at, row.dir_mtime, blob);
    del.run(row.serial, row.rel_path_lower, row.mode);
    if (canon) merged++; else rewritten++;
}
conn.exec('COMMIT');

// —— 重放搜索：同名条目是否还出现两次 —— //
const all = conn.prepare("SELECT serial, rel_path, data_zstd FROM cache_entries WHERE mode = 'cover'").all();
const seen = new Set(); const hits = [];
for (const row of all) {
    const items = JSON.parse(zlib.zstdDecompressSync(row.data_zstd).toString('utf8'));
    for (const it of items) {
        if (!String(it.n || '').toLowerCase().includes(KW)) continue;
        const dir = it.d !== undefined ? it.d : row.rel_path;
        const key = `${row.serial}\0${norm(dir).toLowerCase()}\0${String(it.n).toLowerCase()}\0${it.t}`;
        if (seen.has(key)) continue;
        seen.add(key);
        hits.push({ rel_path_has_backslash: String(row.rel_path).includes('\\'), type: it.t });
    }
}

console.log(JSON.stringify({
    repaired_rows_scanned: rows.length,
    rewritten, merged,
    backslash_rows_left: conn.prepare('SELECT COUNT(*) c FROM cache_entries WHERE instr(rel_path, char(92)) > 0').get().c,
    total_rows: conn.prepare('SELECT COUNT(*) c FROM cache_entries').get().c,
    maguro_hits_after: hits.length,
    hits,
}, null, 2));
