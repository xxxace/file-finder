/**
 * 可视化体检窗口：用应用真实分区打开目标页，**显示在桌面上**，并在右上角浮一张诊断卡。
 * 目的：让主人亲眼看"到底弹的是什么"，不用猜。
 * 只读：不写库、不改规则、不注入页面交互。
 *
 * 用法：electron peek-window.cjs [url]
 */
const { app, BrowserWindow } = require('electron');
const path = require('path');

app.setPath('userData', path.join(process.env.APPDATA || '', 'file-finder'));

const TARGET = process.argv[2] || 'https://javdb.com/search?q=test';

app.whenReady().then(async () => {
    const win = new BrowserWindow({
        width: 1180,
        height: 880,
        show: true,
        title: 'CF 体检（只读）',
        webPreferences: { partition: 'persist:assistant', nodeIntegration: false },
    });
    win.setAlwaysOnTop(true);
    win.focus();

    const wc = win.webContents;
    /**
     * ⚠️ 必须设 UA。Electron 默认 UA 带 `Electron/x.y.z` 标记，Cloudflare 直接判 bot 返回
     * `Sorry, you have been blocked` —— 那会让"登录窗"看起来像站点封了你（2026-11-30 踩过）。
     */
    wc.setUserAgent(`Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`);
    let status = 0;
    let fail = '';
    wc.on('did-navigate', (_e, _u, code) => { status = code; });
    wc.on('did-fail-load', (_e, c, d, _u, main) => { if (main) fail = `${c} ${d}`; });

    try {
        await wc.loadURL(TARGET);
    } catch (e) {
        fail = String(e.message || e).slice(0, 120);
    }
    await new Promise((r) => setTimeout(r, 3000));

    let info = { title: '?', url: TARGET, marks: [], head: '' };
    try {
        info = await wc.executeJavaScript(`(function(){
          const t = (document.body ? document.body.innerText : '').slice(0, 4000);
          const marks = [];
          if (/just a moment/i.test(document.title)) marks.push('CF 挑战页 (Just a moment)');
          if (/you have been blocked/i.test(t)) marks.push('CF 硬封 (you have been blocked)');
          if (/attention required/i.test(document.title)) marks.push('CF Attention Required');
          if (/access denied/i.test(t)) marks.push('Access denied');
          if (/\\/login/i.test(location.pathname)) marks.push('被重定向到登录页');
          const hasTurnstile = !!document.querySelector('#challenge-form, .cf-turnstile, iframe[src*="challenges.cloudflare.com"]');
          if (hasTurnstile) marks.push('有交互式验证控件');
          const hasLoginForm = !!document.querySelector('input[type=password]');
          if (hasLoginForm) marks.push('页面里有密码框（登录表单）');
          return { title: document.title, url: location.href, marks, head: t.replace(/\\s+/g, ' ').slice(0, 260) };
        })()`);
    } catch (e) {
        info.head = 'RE_ERR ' + String(e.message).slice(0, 80);
    }

    const card = {
        status,
        fail,
        title: info.title,
        url: info.url,
        marks: info.marks,
        head: info.head,
        ua: await wc.executeJavaScript('navigator.userAgent').catch(() => '?'),
    };
    try {
        await wc.executeJavaScript(`(function(i){
          const d = document.createElement('div');
          d.style.cssText = 'position:fixed;right:14px;top:14px;z-index:2147483647;width:380px;padding:14px 16px;border-radius:12px;background:#111;color:#eee;font:12px/1.65 ui-monospace,Consolas,monospace;box-shadow:0 10px 40px rgba(0,0,0,.55);border:1px solid #3a3a3a;white-space:pre-wrap;word-break:break-all';
          const line = (k, v) => k + '：' + v + '\\n';
          let s = '';
          s += line('HTTP', i.status || '(无)');
          s += line('加载失败', i.fail || '无');
          s += line('标题', i.title);
          s += line('最终 URL', i.url);
          s += line('命中', (i.marks && i.marks.length) ? i.marks.join(' / ') : '无');
          s += '\\n页面开头：\\n' + (i.head || '(空)') + '\\n';
          d.textContent = s;
          document.documentElement.appendChild(d);
        })(${JSON.stringify(card)})`);
    } catch { /* 浮层失败不影响看页面 */ }

    console.log('WINDOW_READY ' + JSON.stringify({ status, fail, marks: info.marks, title: info.title }));
});
