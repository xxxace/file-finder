/** 最小复现：复刻规则 steps 的 click(img:nth-of-type(1))，看点击后页面是否偏离详情页。 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
app.setPath('userData', path.join(process.env.APPDATA || '', 'file-finder'));
const UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;

app.whenReady().then(async () => {
  const out = [];
  const win = new BrowserWindow({ show: false, webPreferences: { partition: 'persist:assistant', nodeIntegration: false } });
  win.webContents.setUserAgent(UA);
  const wc = win.webContents;
  const popups = [];
  wc.on('did-create-window', () => popups.push(1));

  await Promise.race([wc.loadURL('https://javdb.com/search?q=SSIS').catch(()=>{}), new Promise(r=>setTimeout(r,15000))]);
  const href = await wc.executeJavaScript(`(function(){const as=[...document.querySelectorAll('a[href*="/v/"]')].map(a=>a.getAttribute('href')).filter(h=>/^\\/v\\/[A-Za-z0-9]+$/.test(h));return as[0]||''})()`).catch(()=>'');
  await Promise.race([wc.loadURL('https://javdb.com'+href).catch(()=>{}), new Promise(r=>setTimeout(r,20000))]);

  const probe = `(function(){
    const xp=(p)=>{try{const r=document.evaluate(p,document,null,XPathResult.FIRST_ORDERED_NODE_TYPE,null);const n=r.singleNodeValue;return n?(n.textContent||'').trim():''}catch(e){return 'ERR'}};
    return { url: location.href, titleLen: xp('/html/body/section/div/div[4]/h2/strong[2]').length,
             actressLen: xp('/html/body/section/div/div[4]/div[1]/div/div[2]/nav/div[8]/span/a[1]').length };
  })()`;
  const before = await wc.executeJavaScript(probe).catch(e=>({err:String(e.message).slice(0,60)}));
  out.push('BEFORE ' + JSON.stringify(before));

  const clicked = await wc.executeJavaScript(`(function(){
    const img = document.querySelector('img:nth-of-type(1)');
    if (!img) return 'NO_IMG';
    try { img.click(); return 'CLICKED'; } catch(e) { return 'CLICK_ERR'; }
  })()`).catch(e=>'JS_ERR');
  out.push('CLICK ' + clicked);
  await new Promise(r=>setTimeout(r, 2500));

  const after = await wc.executeJavaScript(probe).catch(e=>({err:String(e.message).slice(0,60)}));
  out.push('AFTER ' + JSON.stringify(after));
  out.push('POPUPS ' + popups.length);
  out.push('PAGES ' + (await wc.executeJavaScript('document.querySelectorAll("img, video, iframe").length').catch(()=>-1)));

  const t = out.join('\n')+'\n';
  require('fs').writeFileSync(path.join(__dirname,'result-click.txt'), t, 'utf8');
  console.log(t);
  setTimeout(()=>app.exit(0),400);
});
