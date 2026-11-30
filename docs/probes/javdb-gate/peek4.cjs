/** 关键对照：把 UA 换成应用里那份（去掉 Electron token），其余不变。 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
app.setPath('userData', path.join(process.env.APPDATA || '', 'file-finder'));

const UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;
const URL_ = process.argv[2] || 'https://javdb.com/search?q=test';

app.whenReady().then(async () => {
  const out = [];
  const win = new BrowserWindow({ show: false, webPreferences: { partition: 'persist:assistant', nodeIntegration: false } });
  win.webContents.setUserAgent(UA);
  const wc = win.webContents;
  wc.on('did-navigate', (_e, u, code) => out.push(`NAV ${code} ${u}`));
  await Promise.race([wc.loadURL(URL_).catch(() => undefined), new Promise(r => setTimeout(r, 20000))]);
  let d = {};
  try {
    d = await wc.executeJavaScript(`(function(){
      const t = document.body ? document.body.innerText : '';
      const m = [];
      if (/you have been blocked/i.test(t)) m.push('BLOCK');
      if (/just a moment/i.test(document.title)) m.push('CHALLENGE');
      if (document.querySelector('a[href*="/v/"]')) m.push('HAS_RESULT_LINKS');
      if (document.querySelector('input[type=password]')) m.push('PASSWORD_FORM');
      return { title: document.title, mark: m.join('|') || '-', head: t.replace(/\\s+/g,' ').slice(0,150) };
    })()`);
  } catch (e) { d = { title: 'ERR', mark: String(e.message).slice(0,60), head: '' }; }
  out.push(`FINAL ${wc.getURL()}`);
  out.push(`TITLE ${d.title}`);
  out.push(`MARK ${d.mark}`);
  out.push(`HEAD ${d.head}`);
  const txt = out.join('\n') + '\n';
  require('fs').writeFileSync(path.join(__dirname, 'result-with-ua.txt'), txt, 'utf8');
  console.log(txt);
  setTimeout(() => app.exit(0), 400);
});
