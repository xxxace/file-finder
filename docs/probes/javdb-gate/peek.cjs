/**
 * 只读探针：用**应用真实分区**打开 javdb 搜索页，看最终落到哪个 URL。
 * 目的：区分「被 WAF 拦」/「被踢到登录页」/「网络不通」/「正常但脚本失效」。
 * 不写库、不抓封面、不改规则。用完即弃。
 */
const { app, BrowserWindow } = require('electron');

app.setPath('userData', require('path').join(process.env.APPDATA || '', 'file-finder'));

const OUT = [];
const say = (s) => OUT.push(s);

app.whenReady().then(async () => {
    const win = new BrowserWindow({
        show: false,
        webPreferences: { partition: 'persist:assistant', nodeIntegration: false },
    });
    const wc = win.webContents;
    wc.on('did-navigate', (_e, url, code) => say(`NAV ${code} ${url}`));
    wc.on('did-fail-load', (_e, code, desc, url, main) => {
        if (main) say(`FAIL ${code} ${desc} ${url}`);
    });

    const t0 = Date.now();
    await Promise.race([
        wc.loadURL(process.argv[2] || 'https://javdb.com/search?q=test').catch((e) => say('LOADERR ' + e.message)),
        new Promise((r) => setTimeout(r, 25000)),
    ]);

    say(`ELAPSED ${Date.now() - t0}ms`);
    say(`FINAL_URL ${wc.getURL()}`);
    try { say('TITLE ' + (await wc.executeJavaScript('document.title'))); } catch { say('TITLE ?'); }
    try {
        const probe = await wc.executeJavaScript(`(function(){
          const t = document.body ? document.body.innerText.replace(/\\s+/g,' ').slice(0,300) : 'NO_BODY';
          return { t, hasSearchInput: !!document.querySelector('input[type=search],input[name=q],.navbar-search input'), links: document.querySelectorAll('a').length };
        })()`);
        say('HAS_SEARCH_INPUT ' + probe.hasSearchInput + ' LINKS ' + probe.links);
        say('BODY ' + probe.t);
    } catch (e) { say('BODY_ERR ' + e.message); }

    console.log('\n' + OUT.join('\n'));
    app.exit(0);
});
