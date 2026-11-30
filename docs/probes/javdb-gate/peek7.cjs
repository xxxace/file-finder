/** 规则冒烟：详情页上测 title/actress 两条 xpath 是否仍命中（不打印任何番号/人名）。 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
app.setPath('userData', path.join(process.env.APPDATA || '', 'file-finder'));
const UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;

app.whenReady().then(async () => {
  const out = [];
  const win = new BrowserWindow({ show: false, webPreferences: { partition: 'persist:assistant', nodeIntegration: false } });
  win.webContents.setUserAgent(UA);
  const wc = win.webContents;
  await Promise.race([wc.loadURL('https://javdb.com/search?q=SSIS').catch(()=>{}), new Promise(r=>setTimeout(r,15000))]);
  const href = await wc.executeJavaScript(`(function(){
    const as=[...document.querySelectorAll('a[href*="/v/"]')].map(a=>a.getAttribute('href')).filter(h=>/^\\/v\\/[A-Za-z0-9]+$/.test(h));
    return as[0]||'';
  })()`).catch(()=>'');
  out.push('DETAIL_URL ' + (href ? 'OK' : 'NONE'));
  if (href) {
    await Promise.race([wc.loadURL('https://javdb.com'+href).catch(()=>{}), new Promise(r=>setTimeout(r,20000))]);
    const d = await wc.executeJavaScript(`(function(){
      const xp=(p,a)=>{try{const r=document.evaluate(p,document,null,XPathResult.FIRST_ORDERED_NODE_TYPE,null);const n=r.singleNodeValue;if(!n)return null;return a?n.getAttribute(a):(n.textContent||'').trim()}catch(e){return 'ERR'}};
      const T='/html/body/section/div/div[4]/h2/strong[2]';
      const A='/html/body/section/div/div[4]/div[1]/div/div[2]/nav/div[8]/span/a[1]';
      const tv=xp(T), av=xp(A), ah=xp(A,'href');
      const navs=[...document.querySelectorAll('nav div')].slice(0,14).map((n,i)=>({i, hasA:!!n.querySelector('a'), len:(n.textContent||'').trim().length}));
      return { titleLen: tv===null?0:(tv==='ERR'?-1:tv.length), actressLen: av===null?0:(av==='ERR'?-1:av.length), actressHref: ah?'YES':(ah===null?'NO':'ERR'), navs };
    })()`).catch(e=>({err:String(e.message).slice(0,80)}));
    out.push('SMOKE ' + JSON.stringify(d));
  }
  const t = out.join('\n')+'\n';
  require('fs').writeFileSync(path.join(__dirname,'result-smoke.txt'), t, 'utf8');
  console.log(t);
  setTimeout(()=>app.exit(0),400);
});
