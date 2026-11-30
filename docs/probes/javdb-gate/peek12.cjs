/** 判别：同样的搜索页，注入 attachStealth 那份 STEALTH_SCRIPT 后，javdb 是否改给登录页。 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
app.setPath('userData', path.join(process.env.APPDATA || '', 'file-finder'));
const UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;
const STEALTH = `(function(){
  try {
    if (navigator.webdriver !== undefined) {
      Object.defineProperty(navigator, 'webdriver', { get: function(){ return undefined; }, configurable: true });
    }
    if (!navigator.languages || !navigator.languages.length) {
      Object.defineProperty(navigator, 'languages', { get: function(){ return ['zh-CN', 'zh', 'en-US', 'en']; }, configurable: true });
    }
  } catch(e) {}
})()`;
const URL_ = 'https://javdb.com/search?q=SSIS&f=all&locale=en';

async function run(withStealth) {
  const win = new BrowserWindow({ show: false, webPreferences: { partition: 'persist:assistant', nodeIntegration: false } });
  win.webContents.setUserAgent(UA);
  if (withStealth) {
    win.webContents.on('dom-ready', () => { void win.webContents.executeJavaScript(STEALTH).catch(() => undefined); });
  }
  await Promise.race([win.loadURL(URL_).catch(()=>{}), new Promise(r=>setTimeout(r,20000))]);
  await new Promise(r=>setTimeout(r,3000));
  const d = await win.webContents.executeJavaScript(`(function(){
    const list = document.querySelector('.movie-list');
    return { title: document.title, url: location.href.replace(/q=[^&]+/,'q=<q>'),
             hasList: !!list, items: list ? list.querySelectorAll('.item').length : 0,
             hasLoginForm: !!document.querySelector('input[type=password]') };
  })()`).catch(e=>({err:String(e.message).slice(0,60)}));
  win.destroy();
  return d;
}

app.whenReady().then(async () => { try {
  const a = await run(false);
  await new Promise(r=>setTimeout(r,1200));
  const b = await run(true);
  const t = `NO_STEALTH ${JSON.stringify(a)}\nWITH_STEALTH ${JSON.stringify(b)}\n`;
  require('fs').writeFileSync(path.join(__dirname,'result-stealth.txt'), t, 'utf8');
  console.log(t);
  setTimeout(()=>app.exit(0),300);
  } catch (err) {
    require('fs').writeFileSync(require('path').join(__dirname,'result-stealth.txt'), 'CRASH ' + String(err && err.stack || err), 'utf8');
    app.exit(1);
  }
});
