/** 直接调用应用自己的 runExtract，跑 javdb 搜索页，看它到底返回什么。不打印番号。 */
const { app } = require('electron');
const path = require('path');
app.setPath('userData', path.join(process.env.APPDATA || '', 'file-finder'));
const SF = require('./siteFetch.bundle.cjs');
const J = require('./javdb.bundle.cjs');

app.whenReady().then(async () => {
  const out = [];
  const url = J.javdbSearchUrl('SSIS');
  out.push('URL ' + url.replace(/q=[^&]+/, 'q=<q>'));
  const t0 = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 50000);
  let res;
  try {
    res = await SF.runExtract(url, J.buildJavdbSearchScript(), {
      signal: ac.signal,
      deadline: t0 + 48000,
      captureSnapshot: false,
      isReady: (d) => Boolean(d && d.rendered),
    });
  } catch (e) {
    res = { thrown: String(e && e.message || e).slice(0, 120) };
  }
  clearTimeout(timer);
  out.push('ELAPSED ' + (Date.now() - t0) + 'ms');
  out.push('RESULT ' + JSON.stringify({
    ok: res && res.ok, err: res && res.err, steps: res && res.steps,
    items: res && res.data && res.data.items ? res.data.items.length : null,
    rendered: res && res.data && res.data.rendered,
    httpStatus: res && res.httpStatus, netErr: res && res.netErr, thrown: res && res.thrown,
  }));
  const t = out.join('\n') + '\n';
  require('fs').writeFileSync(path.join(__dirname, 'result-runextract.txt'), t, 'utf8');
  console.log(t);
  setTimeout(() => app.exit(0), 400);
});
