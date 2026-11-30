/** 干净版：搜索 → 从结果卡片取链接 → 打开 → 报告 URL 是否变化、规则 xpath 与备选选择器命中。不打印番号。 */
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
  const pick = await wc.executeJavaScript(`(function(){
    const as=[...document.querySelectorAll('a[href*="/v/"]')].map(a=>a.getAttribute('href')).filter(h=>/^\\/v\\/[A-Za-z0-9]+$/.test(h));
    return { n: as.length, first: as[0] || '' };
  })()`).catch(()=>({n:0,first:''}));
  out.push('SEARCH_LINKS ' + pick.n);
  if (pick.first) {
    const before = wc.getURL();
    await Promise.race([wc.loadURL('https://javdb.com' + pick.first).catch(()=>{}), new Promise(r=>setTimeout(r,20000))]);
    out.push('URL_CHANGED ' + (wc.getURL() !== before ? 'YES' : 'NO'));
    const d = await wc.executeJavaScript(`(function(){
      const xp=(p)=>{try{const r=document.evaluate(p,document,null,XPathResult.FIRST_ORDERED_NODE_TYPE,null);return r.singleNodeValue?(r.singleNodeValue.textContent||'').trim():''}catch(e){return 'ERR'}};
      const txt=(s)=>{const e=document.querySelector(s);return e?(e.textContent||'').trim().slice(0,40):''};
      return {
        rule_xpath_len: xp('/html/body/section/div/div[4]/h2/strong[2]').length,
        h2_title: txt('h2.title'),
        strong_current: txt('strong.current-title'),
        panel_h2: txt('.movie-panel h2'),
        first_h2: txt('h2'),
        has_actors: !!document.querySelector('a[href*="/actors/"]'),
        has_cover: !!document.querySelector('.column-video-cover img, .video-cover img'),
        body_len: (document.body?document.body.innerText:'').length,
        body_head: (document.body?document.body.innerText:'').replace(/\\s+/g,' ').slice(0,200)
      };
    })()`).catch(e=>({err:String(e.message).slice(0,80)}));
    out.push('DETAIL ' + JSON.stringify(d));
  }
  const t = out.join('\n')+'\n';
  require('fs').writeFileSync(path.join(__dirname,'result-detail2.txt'), t, 'utf8');
  console.log(t);
  setTimeout(()=>app.exit(0),400);
});
