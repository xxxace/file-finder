/** 验证"登录页 ⇒ 立刻 err:'login'"：拿一个必然是登录页的地址跑 runExtract，看耗时与 err。 */
const { app } = require('electron');
const path = require('path');
app.setPath('userData', path.join(process.env.APPDATA || '', 'file-finder'));
const S = require('./siteFetch.bundle.cjs');

app.whenReady().then(async () => {
  const out = [];
  const t0 = Date.now();
  const res = await S.runExtract('https://javdb.com/login', '(function(){ return null })()', {
    deadline: Date.now() + 48000,
    captureSnapshot: false,
    isReady: () => false,
  }).catch(e => ({ ok: false, err: 'THROW ' + String(e && e.message).slice(0, 80) }));
  out.push(`ELAPSED ${Date.now() - t0}ms`);
  out.push(`RESULT ${JSON.stringify({ ok: res.ok, err: res.err, httpStatus: res.httpStatus, finalUrl: (res.finalUrl || '').slice(0, 40) })}`);
  const t = out.join('\n') + '\n';
  require('fs').writeFileSync(path.join(__dirname, 'result-login-detect.txt'), t, 'utf8');
  console.log(t);
  setTimeout(() => app.exit(0), 300);
});
