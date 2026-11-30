/**
 * 只读对比探针：同一 Electron 会话里依次开 首页 / 搜索页 / 登录页，
 * 看是「整站被拦」还是「只有某类路径被拦」。
 * 不写库、不改规则。
 */
const { app, BrowserWindow } = require('electron');
const path = require('path');

app.setPath('userData', path.join(process.env.APPDATA || '', 'file-finder'));

const TARGETS = [
    ['home', 'https://javdb.com/'],
    ['search', 'https://javdb.com/search?q=test'],
    ['login', 'https://javdb.com/login'],
];

app.whenReady().then(async () => {
    const out = [];
    for (const [name, url] of TARGETS) {
        const win = new BrowserWindow({
            show: false,
            webPreferences: { partition: 'persist:assistant', nodeIntegration: false },
        });
        const wc = win.webContents;
        let status = 0;
        wc.on('did-navigate', (_e, _u, code) => { status = code; });
        await Promise.race([
            wc.loadURL(url).catch(() => undefined),
            new Promise((r) => setTimeout(r, 15000)),
        ]);
        let title = '?';
        let mark = '';
        try {
            const d = await wc.executeJavaScript(`(function(){
              const t = document.body ? document.body.innerText : '';
              const m = [];
              if (/you have been blocked/i.test(t)) m.push('BLOCK');
              if (/just a moment/i.test(document.title)) m.push('CHALLENGE');
              if (document.querySelector('input[type=password]')) m.push('PASSWORD_FORM');
              if (document.querySelector('.movie-list, .grid, .item, a[href*="/v/"]')) m.push('CONTENT');
              return { title: document.title, m: m.join('|') };
            })()`);
            title = d.title;
            mark = d.m;
        } catch { /* 忽略 */ }
        out.push(`${name.padEnd(7)} HTTP ${status}  [${mark || '-'}]  ${title}  → ${wc.getURL()}`);
        win.destroy();
        await new Promise((r) => setTimeout(r, 1500));
    }
    const txt = '\n=== RESULT ===\n' + out.join('\n');
    require('fs').writeFileSync(path.join(__dirname, 'result-paths.txt'), txt, 'utf8');
    console.log(txt);
    setTimeout(() => app.exit(0), 500);
});
