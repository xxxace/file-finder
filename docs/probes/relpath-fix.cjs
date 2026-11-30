// 单元级探针（内存库，不碰真库）：验证 rel_path 归一的 SQL 逻辑与撞键处理。
const { DatabaseSync } = require('node:sqlite');
const conn = new DatabaseSync(':memory:');
conn.exec(`CREATE TABLE work_locations (
    serial TEXT NOT NULL, rel_path TEXT NOT NULL, work_key TEXT NOT NULL,
    kind TEXT NOT NULL, last_seen_at INTEGER, PRIMARY KEY (serial, rel_path));`);

const ins = conn.prepare('INSERT INTO work_locations VALUES (?,?,?,?,?)');
ins.run('S1', 'a/b', 'W1', 'work', 1);          // 干净，且与下面的脏行撞键
ins.run('S1', 'a\\b', 'W2', 'work', 2);         // 脏 + 撞键 ⇒ 应删除
ins.run('S2', 'x\\y/z', 'W3', 'work', 3);       // 脏、不撞键 ⇒ 应改写成 x/y/z
ins.run('S2', 'plain', 'W4', 'work', 4);        // 干净，不该动

const relOfPath = (s) => s.replace(/^[A-Za-z]:[\\/]?/, '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
const dirty = conn.prepare('SELECT serial, rel_path FROM work_locations WHERE instr(rel_path, char(92)) > 0').all();
const exists = conn.prepare('SELECT 1 FROM work_locations WHERE serial = ? AND rel_path = ?');
const update = conn.prepare('UPDATE work_locations SET rel_path = ? WHERE serial = ? AND rel_path = ?');
const drop = conn.prepare('DELETE FROM work_locations WHERE serial = ? AND rel_path = ?');
let fixed = 0, deduped = 0;
for (const row of dirty) {
  const clean = relOfPath(String(row.rel_path));
  if (!clean || clean === row.rel_path) continue;
  if (exists.get(row.serial, clean)) { drop.run(row.serial, row.rel_path); deduped++; }
  else { update.run(clean, row.serial, row.rel_path); fixed++; }
}
const rows = conn.prepare('SELECT serial, rel_path, work_key FROM work_locations ORDER BY serial, rel_path').all();
const ok = fixed === 1 && deduped === 1 && rows.length === 3
  && rows.every((r) => !String(r.rel_path).includes('\\'))
  && rows.some((r) => r.rel_path === 'x/y/z' && r.work_key === 'W3')
  && rows.some((r) => r.rel_path === 'a/b' && r.work_key === 'W1');
console.log(ok ? 'PASS' : 'FAIL', JSON.stringify({ fixed, deduped, rows: rows.map((r) => `${r.serial}|${r.rel_path}|${r.work_key}`) }));
conn.close();
process.exit(ok ? 0 : 1);
