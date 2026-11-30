/** 详情页抽取冒烟：搜索 → 取第一个结果链接 → 打开 → 按规则 xpath 抽 title / 演员。不打印番号。 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
app.setPath('userData', path.join(process.env.APPDATA || '', 'file-finder'));
const UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;

app.whenReady().then(async () => {
  const out = [];
  const win = new BrowserWindow({ show: false, webPreferences: { partition: 'persist:assistant', nodeIntegration: false } });
  win.webContents.setUserAgent(UA);
  const wc = win.webContents;
  await Promise.race([wc.loadURL('https://javdb.com/search?q=test').catch(()=>{}), new Promise(r=>setTimeout(r,15000))]);
  const href = await wc.executeJavaScript(`(function(){ const a=document.querySelector('a[href*="/v/"]'); return a?a.href:''; })()`).catch(()=>'');
  out.push('SEARCH_OK ' + (href ? 'YES' : 'NO'));
  if (href) {
    await Promise.race([wc.loadURL(href).catch(()=>{}), new Promise(r=>setTimeout(r,20000))]);
    const d = await wc.executeJavaScript(`(function(){
      const xp = (p) => { try { const r = document.evaluate(p, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null); return r.singleNodeValue ? (r.singleNodeValue.textContent||'').trim() : ''; } catch(e) { return 'XP_ERR'; } };
      const title = xp('/html/body/section/div/div[4]/h2/strong[2]');
      const panelTitle = (document.querySelector('h2.title, .title.is-4, strong.current-title')||{}).textContent||'';
      return { readyState: document.readyState, title, len: title.length, panelTitle: panelTitle.trim().slice(0,40),
               hasActress: !!document.querySelector('a[href*="/actors/"]'), links: document.querySelectorAll('a').length,
               body: (document.body?document.body.innerText:'').replace(/\\s+/g,' ').slice(0,120) };
    })()`).catch(e=>({ err: String(e.message).slice(0,80) }));
    out.push('DETAIL ' + JSON.stringify(d));
  }
  const txt = out.join('\n') + '\n';
  require('fs').writeFileSync(path.join(__dirname, 'result-detail.txt'), txt, 'utf8');
  console.log(txt);
  setTimeout(()=>app.exit(0), 400);
});
