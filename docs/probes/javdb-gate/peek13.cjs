/** 走应用真实 runExtract（含 attachStealth），登录后复测搜索页是否恢复。 */
const { app } = require('electron');
const path = require('path');
app.setPath('userData', path.join(process.env.APPDATA || '', 'file-finder'));
const S = require('./siteFetch.bundle.cjs');
const J = require('./javdb.bundle.cjs');

app.whenReady().then(async () => {
  const out = [];
  const url = J.javdbSearchUrl('SSIS');
  const t0 = Date.now();
  const res = await S.runExtract(url, J.buildJavdbSearchScript(), {
    deadline: Date.now() + 48000,
    captureSnapshot: true,
    isReady: (d) => Boolean(d && d.rendered),
  }).catch(e => ({ ok: false, err: 'THROW ' + String(e && e.message).slice(0, 80) }));
  const ms = Date.now() - t0;
  const items = res && res.data && Array.isArray(res.data.items) ? res.data.items.length : -1;
  out.push(`ELAPSED ${ms}ms`);
  out.push(`RESULT ${JSON.stringify({ ok: res.ok, err: res.err, items, httpStatus: res.httpStatus, finalUrl: (res.finalUrl || '').replace(/q=[^&]+/, 'q=<q>') })}`);
  if (res.snapshotPath) out.push('SNAPSHOT ' + 'saved');
  const t = out.join('\n') + '\n';
  require('fs').writeFileSync(path.join(__dirname, 'result-after-login.txt'), t, 'utf8');
  console.log(t);
  setTimeout(() => app.exit(0), 300);
});
