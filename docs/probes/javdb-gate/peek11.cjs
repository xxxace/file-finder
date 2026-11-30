/** 用应用自己的 runExtract + 截图快照，看它眼里那页到底是什么。只打印关键词命中，不打印内容。 */
const { app } = require('electron');
const path = require('path');
app.setPath('userData', path.join(process.env.APPDATA || '', 'file-finder'));
const SF = require('./siteFetch.bundle.cjs');
const J = require('./javdb.bundle.cjs');

app.whenReady().then(async () => {
  const out = [];
  const url = J.javdbSearchUrl('SSIS');
  const t0 = Date.now();
  const ac = new AbortController();
  const polls = [];
  let res;
  try {
    res = await SF.runExtract(url, J.buildJavdbSearchScript(), {
      signal: ac.signal,
      deadline: t0 + 20000,
      captureSnapshot: true,
      isReady: (d) => {
        polls.push(JSON.stringify(d).slice(0, 80));
        return Boolean(d && d.rendered);
      },
    });
  } catch (e) { res = { thrown: String(e && e.message || e).slice(0, 100) }; }
  out.push('ELAPSED ' + (Date.now() - t0) + 'ms');
  out.push('ERR ' + (res && res.err) + ' HTTP ' + (res && res.httpStatus));
  out.push('ISREADY_CALLS ' + polls.length + (polls[0] ? ' first=' + polls[0] : ''));
  const raw = (res && res.snapshot) || '';
  const snap = typeof raw === 'string' ? raw : (raw.html || JSON.stringify(raw));
  out.push('SNAP_LEN ' + snap.length + ' URL_HAS_SEARCH ' + (/\/search/.test(String(raw.url||'')) ? 'YES':'no') + ' TITLE ' + String(raw.title||'-').slice(0,60));
  for (const k of ['movie-list', 'Attention Required', 'you have been blocked', 'Just a moment', 'login', 'turnstile', 'window.__NUXT__']) {
    out.push('  ' + k + ' -> ' + (snap.includes(k) ? 'YES' : 'no'));
  }
  const t = out.join('\n') + '\n';
  require('fs').writeFileSync(path.join(__dirname, 'result-snap.txt'), t, 'utf8');
  console.log(t);
  setTimeout(() => app.exit(0), 400);
});
