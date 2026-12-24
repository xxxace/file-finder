/**
 * 管理助手 · 弹出窗口的身份与引导层
 * ===========================================================================
 * 抓取任务打开的可见窗都是独立 BrowserWindow：构造时设置的 title 会在页面加载完成后
 * 被 document.title 覆盖，用户看到的是站点标题（"Just a moment..." / "Sign in"），
 * 看不出是谁开的、要做什么、关掉会怎样 ⇒ 往往直接关掉，任务被意外中止。
 *
 * 这里统一收口三件事，文案都从 POPUP_GUIDES 取：
 *   1. 固定标题 + 应用图标：窗口在任务栏里能认出是 File Finder 的抓取助手；
 *   2. 窗内顶部引导条（Shadow DOM）：跨导航常驻，写明「为什么弹 / 要你做什么 / 关掉会怎样」；
 *   3. 误关确认：关闭会中断任务的窗口，用户点 X 时先弹原生确认框，默认「继续操作」。
 * 不碰抓取逻辑、Cookie 分区与反检测注入。
 */
import { app, BrowserWindow, dialog } from 'electron';
import { existsSync } from 'fs';
import { join } from 'path';

/** 引导条宿主元素的 id；`pageScripts.ts` 的拾取/录制/接管脚本据此把它排除在点选目标之外 */
export const GUIDE_HOST_ID = '__ff_guide';

export type PopupKind =
    | 'login'
    | 'challenge'
    | 'takeover'
    | 'pick-cover'
    | 'pick-text'
    | 'pick-link'
    | 'record'
    | 'preview'
    | 'show';

interface CloseGuardCopy {
    /** 确认框主句 */
    message: string;
    /** 确认框补充说明 */
    detail: string;
    /** 保持窗口打开的按钮（默认按钮） */
    keepLabel: string;
    /** 确认关闭的按钮 */
    closeLabel: string;
}

export interface PopupGuideCopy {
    /** 固定窗口标题，前缀「抓取助手」用于和普通浏览器窗口区分 */
    title: string;
    /** 引导条主句：要用户做什么 */
    headline: string;
    /** 引导条副句：完成后的自动行为 / 关掉的后果 */
    detail: string;
    /** 误关确认文案；预览窗没有（关闭就是正常操作） */
    closeGuard?: CloseGuardCopy;
}

export const POPUP_GUIDES: Record<PopupKind, PopupGuideCopy> = {
    login: {
        title: '抓取助手 · 需要登录 JavDB',
        headline: '需要你登录 JavDB，抓取才能继续',
        detail: '请在这个窗口完成登录，成功后会自动关闭并继续任务。',
        closeGuard: {
            message: '关闭后抓取会暂停',
            detail: '这是抓取任务打开的登录窗口，登录成功后会自动关闭。关掉它，任务会保持暂停，需要再点「继续」重新打开登录窗口。',
            keepLabel: '继续登录',
            closeLabel: '关闭并暂停',
        },
    },
    challenge: {
        title: '抓取助手 · 请完成人机验证',
        headline: '站点要求先通过人机验证',
        detail: '请在这个窗口完成验证，通过后会自动关闭并继续抓取。',
        closeGuard: {
            message: '关闭后本次验证会中止',
            detail: '这是抓取任务打开的验证窗口，通过验证后会自动关闭。现在关掉会中止本次验证和抓取。',
            keepLabel: '继续验证',
            closeLabel: '关闭并取消',
        },
    },
    takeover: {
        title: '抓取助手 · 请示范点哪个按钮',
        headline: '抓取被站点拦住了，需要你点一下该按的按钮',
        detail: '先点底部「点这个」，再点页面里的按钮；记住后下次自动通过。关闭表示放弃。',
        closeGuard: {
            message: '关闭将放弃这次示范',
            detail: '关掉窗口不会记住这次操作，抓取仍然过不了这个拦截。',
            keepLabel: '继续操作',
            closeLabel: '关闭并放弃',
        },
    },
    'pick-cover': {
        title: '抓取助手 · 点选要抓的图片',
        headline: '请点一下页面里你要抓的图片',
        detail: '点中后窗口会自动关闭。要翻页可先点底部「先浏览」。',
        closeGuard: {
            message: '关闭将取消本次点选',
            detail: '点选还没有完成：点中图片后窗口会自动关闭并回传结果。',
            keepLabel: '继续点选',
            closeLabel: '关闭并取消',
        },
    },
    'pick-text': {
        title: '抓取助手 · 点选要抓的文本',
        headline: '请点一下页面里你要抓的文本',
        detail: '点中后窗口会自动关闭。要翻页可先点底部「先浏览」。',
        closeGuard: {
            message: '关闭将取消本次点选',
            detail: '点选还没有完成：点中文本后窗口会自动关闭并回传结果。',
            keepLabel: '继续点选',
            closeLabel: '关闭并取消',
        },
    },
    'pick-link': {
        title: '抓取助手 · 点选要抓的链接',
        headline: '请点一下页面里你要抓的链接',
        detail: '点中后窗口会自动关闭。要翻页可先点底部「先浏览」。',
        closeGuard: {
            message: '关闭将取消本次点选',
            detail: '点选还没有完成：点中链接后窗口会自动关闭并回传结果。',
            keepLabel: '继续点选',
            closeLabel: '关闭并取消',
        },
    },
    record: {
        title: '抓取助手 · 录制站内操作',
        headline: '请像平时那样在页面里搜索一次',
        detail: '输入、点击、回车都会自动记下；点底部「结束录制」完成。',
        closeGuard: {
            message: '关闭将取消本次录制',
            detail: '录制还没有结束：录完后点底部「结束录制」才会保存步骤。',
            keepLabel: '继续录制',
            closeLabel: '关闭并取消',
        },
    },
    preview: {
        title: '抓取助手 · 站点页面预览',
        headline: '这个窗口用来查看目标站点、调试规则',
        detail: '看完直接关闭即可，不影响任务；在这里通过的验证会被抓取复用。',
    },
    show: {
        title: '抓取助手 · 正在试跑（自动关闭）',
        headline: '正在试跑抓取流程，这个窗口只用于查看过程',
        detail: '结束时会自动关闭，无需操作；关掉会中止本次试跑。',
        closeGuard: {
            message: '关闭将中止本次试跑',
            detail: '这是试跑时用来查看过程的窗口，试跑结束会自动关闭。现在关掉会中止本次试跑。',
            keepLabel: '继续查看',
            closeLabel: '关闭并中止',
        },
    },
};

export function popupTitle(kind: PopupKind): string {
    return POPUP_GUIDES[kind].title;
}

/**
 * 应用图标路径与主窗 ROOT_PATH.public 同一算法：主进程被打包到 `dist/electron/main`，
 * 开发态 public 在项目根，打包后 favicon 被 vite 拷到 `dist/favicon.ico`。
 */
function appIconPath(): string | undefined {
    const candidates = [
        join(__dirname, app.isPackaged ? '../..' : '../../../public', 'favicon.ico'),
        join(app.getAppPath(), 'dist', 'favicon.ico'),
    ];
    for (const p of candidates) {
        if (existsSync(p)) return p;
    }
    return undefined;
}

/** 创建窗口时展开进 BrowserWindow 选项：初始标题 + 应用图标 */
export function popupWindowOptions(kind: PopupKind): { title: string; icon?: string } {
    const title = popupTitle(kind);
    const icon = appIconPath();
    return icon ? { title, icon } : { title };
}

/** 窗内顶部引导条的注入脚本：幂等，可反复执行（导航后重新注入） */
export function buildGuideBannerScript(kind: PopupKind): string {
    const copy = POPUP_GUIDES[kind];
    // 人机验证窗默认收起成右上角小胶囊，避免顶部 40-60px 横条遮挡站点顶部控件
    const startCollapsed = kind === 'challenge';
    return `(function(){
  try {
    var HOST_ID = ${JSON.stringify(GUIDE_HOST_ID)};
    if (document.getElementById(HOST_ID)) return 1;
    var host = document.createElement('div');
    host.id = HOST_ID;
    host.setAttribute('style', 'position:fixed;top:0;left:0;right:0;z-index:2147483647;pointer-events:none;');
    var root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    var css = ''
      + '.bar{pointer-events:auto;box-sizing:border-box;display:flex;align-items:center;gap:10px;width:100%;padding:9px 12px;'
      + 'background:#15171a;color:#f4f4f5;border-bottom:1px solid rgba(255,255,255,.14);box-shadow:0 2px 10px rgba(0,0,0,.35);'
      + 'font:13px/1.5 system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;}'
      + '.badge{flex:0 0 auto;padding:2px 8px;border-radius:999px;background:rgba(255,255,255,.14);font-size:12px;font-weight:600;white-space:nowrap;}'
      + '.txt{flex:1 1 auto;min-width:0;}'
      + '.head{font-size:14px;font-weight:600;line-height:1.45;}'
      + '.sub{margin-top:2px;font-size:13px;line-height:1.45;color:rgba(255,255,255,.78);}'
      + '.mini{display:none;flex:1 1 auto;min-width:0;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}'
      + '.toggle{flex:0 0 auto;cursor:pointer;border:0;border-radius:999px;padding:3px 10px;font:12px/1.5 system-ui,sans-serif;color:#f4f4f5;background:rgba(255,255,255,.14);}'
      + '.toggle:hover{background:rgba(255,255,255,.24);}'
      + '.bar.collapsed{width:auto;margin-left:auto;margin-right:12px;border-radius:0 0 10px 10px;padding:6px 12px;}'
      + '.bar.collapsed .txt{display:none;}'
      + '.bar.collapsed .mini{display:block;}';
    var style = document.createElement('style');
    style.textContent = css;
    var bar = document.createElement('div');
    bar.className = ${startCollapsed ? "'bar collapsed'" : "'bar'"};
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', '抓取助手说明');
    var badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = '抓取助手';
    var txt = document.createElement('div');
    txt.className = 'txt';
    var head = document.createElement('div');
    head.className = 'head';
    head.textContent = ${JSON.stringify(copy.headline)};
    var sub = document.createElement('div');
    sub.className = 'sub';
    sub.textContent = ${JSON.stringify(copy.detail)};
    txt.appendChild(head); txt.appendChild(sub);
    var mini = document.createElement('span');
    mini.className = 'mini';
    mini.textContent = ${JSON.stringify(copy.title)};
    var toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'toggle';
    toggle.textContent = ${startCollapsed ? "'展开'" : "'收起'"};
    toggle.setAttribute('aria-expanded', ${startCollapsed ? "'false'" : "'true'"});
    toggle.addEventListener('click', function(ev){
      ev.stopPropagation();
      var collapsed = bar.classList.toggle('collapsed');
      toggle.textContent = collapsed ? '展开' : '收起';
      toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    });
    bar.appendChild(badge); bar.appendChild(txt); bar.appendChild(mini); bar.appendChild(toggle);
    if (root === host) {
      style.textContent = css.replace(/\\.bar\\b/g, HOST_ID + ' .bar');
      host.appendChild(style);
    } else {
      root.appendChild(style);
    }
    root.appendChild(bar);
    (document.body || document.documentElement).appendChild(host);
  } catch (e) {}
  return 1;
})()`;
}

/**
 * 给已创建的可见窗挂上身份与引导条。
 * 必须在 loadURL 之前调用：页面标题第一次更新时才能被 `page-title-updated` 拦下。
 */
export function attachPopupGuide(win: BrowserWindow, kind: PopupKind): void {
    const title = popupTitle(kind);
    const applyTitle = () => {
        try {
            if (!win.isDestroyed()) win.setTitle(title);
        } catch {
            /* 窗口已销毁 */
        }
    };
    applyTitle();
    win.on('page-title-updated', (event) => {
        event.preventDefault();
        applyTitle();
    });

    const script = buildGuideBannerScript(kind);
    win.webContents.on('dom-ready', () => {
        if (win.isDestroyed()) return;
        void win.webContents.executeJavaScript(script).catch(() => undefined);
    });

    // 打开时闪一下任务栏（2.5s 后自动停），避免弹窗被主窗遮住而没人发现
    try {
        win.flashFrame(true);
        const stopFlash = () => {
            try {
                if (!win.isDestroyed()) win.flashFrame(false);
            } catch {
                /* ignore */
            }
        };
        win.once('focus', stopFlash);
        setTimeout(stopFlash, 2_500);
    } catch {
        /* ignore */
    }
}

export interface PopupCloseGuard {
    /** 程序主动关闭窗口前调用：跳过确认框，避免成功/取消/超时路径被拦 */
    allowClose: () => void;
}

/**
 * 误关确认：用户点 X 时弹原生确认框，默认「继续操作」。
 * 程序路径关闭前必须先调 `allowClose()`；主窗口关闭时 `destroyTrackedWindows` 用 `destroy()`
 * 不触发 close 事件，因此退出应用不会被确认框卡住。
 */
export function guardPopupClose(win: BrowserWindow, kind: PopupKind): PopupCloseGuard {
    const copy = POPUP_GUIDES[kind].closeGuard;
    if (!copy) return { allowClose: () => undefined };
    let allowed = false;
    let asking = false;

    win.on('close', (event) => {
        if (allowed || win.isDestroyed()) return;
        event.preventDefault();
        if (asking) return;
        asking = true;
        void dialog
            .showMessageBox(win, {
                type: 'warning',
                title: '抓取助手',
                message: copy.message,
                detail: copy.detail,
                buttons: [copy.keepLabel, copy.closeLabel],
                defaultId: 0,
                cancelId: 0,
                noLink: true,
            })
            .then(({ response }) => {
                asking = false;
                if (response === 1 && !win.isDestroyed()) {
                    allowed = true;
                    win.close();
                }
            })
            .catch(() => {
                asking = false;
            });
    });

    // 应用退出时放行，避免 before-quit 被确认框拖住
    const allowOnQuit = () => {
        allowed = true;
    };
    app.once('before-quit', allowOnQuit);
    win.once('closed', () => {
        app.removeListener('before-quit', allowOnQuit);
    });

    return {
        allowClose: () => {
            allowed = true;
        },
    };
}
