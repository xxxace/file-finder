/**
 * minnano-probe.cjs — 用真 Chromium 打开 minnano-av，把「卡在哪一步」变成可读证据
 * ===========================================================================
 * 判据（不是猜的）：
 *   - TLS/网络层被掐 → did-fail-load 的 errorCode（-101 重置 / -118 超时 / -105 DNS）
 *   - Cloudflare 挑战 → HTTP 200 但正文含 "Just a moment" / "cf-chl" / "Attention Required"
 *   - Cloudflare 封禁 → 403 + cf-ray 响应头
 *   - 真·没有这个人 → 200 且正文是搜索结果页（count=0 由采集脚本判定）
 *
 * 用法（必须绕过 ELECTRON_RUN_AS_NODE，否则 require('electron') 只是个路径字符串）：
 *   env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe scripts/minnano-probe.cjs --headless --name "示例演员A"
 *   env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe scripts/minnano-probe.cjs --name "示例演员A"
 *   env -u ELECTRON_RUN_AS_NODE ./node_modules/electron/dist/electron.exe scripts/minnano-probe.cjs --url "https://..."
 *
 * 窗口快捷键：F5 重载 · Ctrl+S 存 HTML · Esc 关窗
 * 产物落 ~/.file-finder/tmp/minnano-probe/<时间戳>/（仓库外，避免真实姓名入库）
 */
const { app, BrowserWindow, session } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(`--${name}`);
const opt = (name, dflt) => {
    const eq = argv.find((a) => a.startsWith(`--${name}=`));
    if (eq) return eq.slice(name.length + 3);
    const i = argv.indexOf(`--${name}`);
    if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1];
    return dflt;
};

const HEADLESS = flag('headless');
const NAME = opt('name', '');
const URL_ARG =
    opt('url', '') ||
    (NAME
        ? `https://www.minnano-av.com/search_actress.php?search_name=${encodeURIComponent(NAME)}&search_katagana=0`
        : 'https://www.minnano-av.com/');

const STAMP = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const OUT_DIR = path.join(os.homedir(), '.file-finder', 'tmp', 'minnano-probe', STAMP);

// Electron 的默认 UA 带 "Electron/44" 字样，Cloudflare 会据此直接判定为机器人
const CHROME_UA =
    `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ` +
    `Chrome/${process.versions.chrome} Safari/537.36`;

const state = { httpStatus: null, headers: {}, fail: null, done: false };
const log = (...a) => console.log(...a);

function saveArtifact(name, text) {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(path.join(OUT_DIR, name), text, 'utf8');
}

function verdict(challenge) {
    if (challenge) return 'Cloudflare 挑战页（HTTP 200 但正文是人机验证）';
    if ((state.httpStatus ?? 0) >= 400) return `HTTP ${state.httpStatus} —— 端点不存在或被拒（不等于"站点没有这个人"）`;
    return 'HTTP 正常返回真实页面';
}

function report(summary) {    const lines = [
        `url        ${URL_ARG}`,
        `时间       ${new Date().toISOString()}`,
        `http       ${state.httpStatus ?? '(未拿到响应)'}`,
        `error      ${state.fail ? `${state.fail.code} ${state.fail.desc}` : '(无)'}`,
        `cf-ray     ${state.headers['cf-ray'] || '(无)'}`,
        `server     ${state.headers['server'] || '(无)'}`,
        `cf-mitig   ${state.headers['cf-mitigated'] || '(无)'}`,
        `判定       ${summary}`,
        `产物       ${OUT_DIR}`,
    ].join('\n');
    saveArtifact('result.txt', lines + '\n');
    log('\n' + lines + '\n');
}

app.setPath('userData', path.join(os.homedir(), '.file-finder', 'tmp', 'minnano-probe-userdata'));
// 无头环境下 GPU 会刷屏 FATAL 并在检查前把进程干掉
if (HEADLESS) {
    app.disableHardwareAcceleration();
    for (const s of ['disable-gpu', 'disable-software-rasterizer', 'no-sandbox']) {
        app.commandLine.appendSwitch(s);
    }
}

app.whenReady().then(async () => {
    // 独立持久分区：手动过闸后 cf_clearance 留在里面，下次直接复用
    const ses = session.fromPartition('persist:minnano-probe');
    ses.setUserAgent(CHROME_UA);

    ses.webRequest.onHeadersReceived((details, cb) => {
        if (details.resourceType === 'mainFrame') {
            state.httpStatus = details.statusCode;
            for (const [k, v] of Object.entries(details.responseHeaders || {})) {
                state.headers[k.toLowerCase()] = Array.isArray(v) ? v[0] : v;
            }
            log(`[响应] HTTP ${details.statusCode}  server=${state.headers.server || '?'}  cf-ray=${state.headers['cf-ray'] || '-'}`);
        }
        cb({ responseHeaders: details.responseHeaders });
    });
    ses.webRequest.onErrorOccurred((d) => {
        if (d.resourceType === 'mainFrame') log(`[网络] ${d.error} ← ${d.url}`);
    });

    const win = new BrowserWindow({
        show: !HEADLESS,
        width: 1180,
        height: 900,
        title: 'minnano 诊断窗 · 载入中…',
        webPreferences: { partition: 'persist:minnano-probe' },
    });
    win.webContents.setUserAgent(CHROME_UA);

    // 窗口内快捷键：不引 preload、不加菜单，一个窗口搞定
    win.webContents.on('before-input-event', (e, input) => {
        if (input.type !== 'keyDown') return;
        if (input.key === 'F5' || (input.control && input.key.toLowerCase() === 'r')) {
            e.preventDefault();
            state.fail = null;
            win.loadURL(URL_ARG);
        } else if (input.control && input.key.toLowerCase() === 's') {
            e.preventDefault();
            dump('manual');
        } else if (input.key === 'Escape') {
            win.close();
        }
    });

    win.webContents.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
        if (!isMainFrame) return;
        state.fail = { code, desc };
        win.setTitle(`✗ 载入失败 ${code} ${desc}`);
        log(`[失败] ${code} ${desc}  ${url}`);
        if (HEADLESS || code !== -3) finish(`载入失败：${code} ${desc}`);
    });

    win.webContents.on('did-finish-load', () => {
        state.fail = null;
        win.setTitle(`✓ HTTP ${state.httpStatus ?? '?'} · F5 重载 / Ctrl+S 存 HTML`);
        log('[完成] 主文档载入结束');
        // 挑战页也会 200，必须看正文标记
        win.webContents
            .executeJavaScript(`(() => {
                const t = document.body ? document.body.innerText : '';
                return JSON.stringify({
                    title: document.title,
                    len: t.length,
                    head: t.slice(0, 160),
                    challenge: /just a moment|cf-chl|attention required|checking your browser|人机验证/i.test(t),
                    bodyLen: document.documentElement.outerHTML.length,
                });
            })()`)
            .then((raw) => {
                const info = JSON.parse(raw);
                log(`[正文] title=${JSON.stringify(info.title)} 可见字数=${info.len}  挑战页=${info.challenge}`);
                if (info.head) log(`       首屏：${info.head.replace(/\s+/g, ' ')}`);
                if (HEADLESS) finish(verdict(info.challenge));
            })
            .catch((err) => {
                log(`[正文读取失败] ${err.message}`);
                if (HEADLESS) finish('载入完成但正文读不到');
            });
    });

    async function dump(reason) {
        try {
            const html = await win.webContents.executeJavaScript('document.documentElement.outerHTML');
            saveArtifact('page.html', html);
            const img = await win.webContents.capturePage();
            fs.writeFileSync(path.join(OUT_DIR, 'page.png'), img.toPNG());
            log(`[已保存] ${reason} → page.html (${html.length} 字节) + page.png`);
        } catch (err) {
            log(`[保存失败] ${err.message}`);
        }
    }

    let finished = false;
    async function finish(summary) {
        if (finished) return;
        finished = true;
        await dump('auto');
        report(summary);
        if (HEADLESS) app.exit(0);
    }

    // 可见模式不自动退出：给他时间自己看/手动过闸，超时后把证据存下来（窗口不关）
    if (!HEADLESS) setTimeout(() => dump('auto-15s'), 15000);

    win.loadURL(URL_ARG).catch(() => {});
    // 兜底：既没 finish-load 也没 fail-load（挂死）时，20s 后也给结论
    setTimeout(() => {
        if (!finished && !state.fail) finish(`超时未完成（HTTP ${state.httpStatus ?? '无响应'}）`);
        else if (!finished) {
            finished = true;
            dump('fallback').then(() => report(`载入失败：${state.fail.code} ${state.fail.desc}`));
        }
    }, 20000);
});
