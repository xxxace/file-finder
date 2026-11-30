/** 用**应用内置**的 javdb 规则脚本跑一遍真实页面，看字段是否齐。不打印番号/人名。 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
app.setPath('userData', path.join(process.env.APPDATA || '', 'file-finder'));
const UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`;
const J = require('./javdb.bundle.cjs');

app.whenReady().then(async () => {
  const out = [];
  const win = new BrowserWindow({ show: false, webPreferences: { partition: 'persist:assistant', nodeIntegration: false } });
  win.webContents.setUserAgent(UA);
  const wc = win.webContents;

  const searchUrl = J.javdbSearchUrl('SSIS');
  out.push('SEARCH_URL ' + searchUrl.replace(/q=[^&]+/, 'q=<q>'));
  await Promise.race([wc.loadURL(searchUrl).catch(()=>{}), new Promise(r=>setTimeout(r,18000))]);
  const s = await wc.executeJavaScript(J.buildJavdbSearchScript()).catch(e=>({err:String(e.message).slice(0,80)}));
  out.push('SEARCH_DATA ' + JSON.stringify({ items: s && s.items ? s.items.length : -1, rendered: s && s.rendered, err: s && s.err }));
  if (s && s.items && s.items.length) {
    const picked = { hit: s.items[0] };
    out.push('PICK first-hit');
    if (picked.hit) {
      const durl = J.javdbDetailUrl(picked.hit.id);
      await Promise.race([wc.loadURL(durl).catch(()=>{}), new Promise(r=>setTimeout(r,20000))]);
      const f = await wc.executeJavaScript(J.buildJavdbExtractScript()).catch(e=>({err:String(e.message).slice(0,80)}));
      const shape = {};
      for (const k of Object.keys(f || {})) {
        const v = f[k];
        shape[k] = Array.isArray(v) ? 'arr:' + v.length : (typeof v === 'string' ? 'len:' + v.length : typeof v);
      }
      out.push('EXTRACT ' + JSON.stringify(shape));
      out.push('COMPLETE ' + J.isJavdbComplete(f));
    }
  }
  const t = out.join('\n')+'\n';
  require('fs').writeFileSync(path.join(__dirname,'result-builtin.txt'), t, 'utf8');
  console.log(t);
  setTimeout(()=>app.exit(0),400);
});
