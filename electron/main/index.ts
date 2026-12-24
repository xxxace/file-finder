import { app, BrowserWindow, shell, ipcMain, dialog, clipboard, screen, Menu } from 'electron'
import { existsSync } from 'fs'
import { release } from 'os'
import { join, win32 } from 'path'
import { pathToFileURL } from 'url'
import '../server';
// ⚠️ fluent-ffmpeg 的全局路径只能由 server → utils/thumbnail 的 realBin() 设置：
// @ffmpeg-installer 给的路径在 app.asar 内，spawn 不走 asar 补丁 ⇒ 打包版 ENOENT。
import { getServerPort, whenServerReady } from '../server';
import { LOCAL_TOKEN } from '../server/token';
import { destroyTrackedWindows } from '../server/assistant/browser/queue';
import { closeAssistantChromeSession } from '../server/assistant/browser/realChrome';
import { closeMinnanoChromeSession } from '../server/assistant/scrape/providers/chromeSession';
import { ensureScrapeProxyApplied } from '../server/services/proxyConfig';
import { stopActiveFolderWatch } from '../server/services/activeFolderWatch';
import { watchDiskChanges } from './diskWatch'
import config from '../config';
import dayjs from 'dayjs';

process.on('unhandledRejection', (reason) => {
  console.error('[main] 未处理的 Promise 拒绝:', reason)
})

process.on('uncaughtException', (err) => {
  console.error('[main] 未捕获异常:', err)
})

// Disable GPU Acceleration for Windows 7
if (release().startsWith('6.1')) app.disableHardwareAcceleration()

// Set application name for Windows 10+ notifications
if (process.platform === 'win32') app.setAppUserModelId(app.getName())

// 隐藏 Chromium 自动化特征，避免 Cloudflare / WAF 拦截抓取与验证窗口
app.commandLine.appendSwitch('disable-blink-features', 'AutomationControlled')

if (!app.requestSingleInstanceLock()) {
  app.quit()
  process.exit(0)
}

// Remove electron security warnings
// This warning only shows in development mode
// Read more on https://www.electronjs.org/docs/latest/tutorial/security
// process.env['ELECTRON_DISABLE_SECURITY_WARNINGS'] = 'true'

export const ROOT_PATH = {
  // /dist
  dist: join(__dirname, '../..'),
  // /dist or /public
  public: join(__dirname, app.isPackaged ? '../..' : '../../../public'),
}

let win: BrowserWindow | null = null
// Here, you can also use other preload
const preload = join(__dirname, '../preload/index.js')
const url = process.env.VITE_DEV_SERVER_URL as string
const indexHtml = join(ROOT_PATH.dist, 'index.html')

async function createWindow() {
  await whenServerReady()
  await ensureScrapeProxyApplied().catch((err) => {
    console.warn('[proxy] 初始化抓取代理配置失败:', err)
  })
  /**
   * 初始尺寸 = 基准值，但**不超出主屏可用区**（扣掉标题栏与任务栏）。
   *
   * 为什么是 1280×860：这不是审美取整，是两条实测线夹出来的。
   * 宽 —— `docs/probes/header-width/` 量到导航区宽在 640/800/1280/1920 四档分别是
   * 188/341/616/936px，而 640/800 那两档**头部会从 37px 涨到 196px（换行）且工具条仍然溢出**；
   * 1280 是第一个"头部恒 37px、工具条不溢出、面包屑有 616px 可用"的档位。
   * 高 —— 860 在 1080p 的可用区里刚好留出标题栏与任务栏，且图片网格能排下 3 行以上。
   *
   * `Math.min(..., wa - 40)` 只为小屏兜底：1366×768 这类屏放不下 860 高，
   * 不减的话开局就有半个窗口在屏幕外（Windows 允许窗口比屏大，不会替你收）。
   */
  const wa = screen.getPrimaryDisplay().workAreaSize
  win = new BrowserWindow({
    // 这一句只在**页面加载完成之前**有用（避免白屏那几百毫秒显示默认标题）；
    // 加载完就由 index.html 的 `<title>` 接管 —— 两处要一起改。
    title: 'File Finder',
    // 窗口出现 → 页面首个 paint 之间的**原生底色**。取应用默认主题画布（dark #0e0e0e）：
    // 不设的话这段是 OS 白色，深色用户开局白闪。亮色用户这里会先暗一拍，
    // 页面 paint 后由 public/theme-init.js（index.html 引入的首帧脚本）按 `ff-theme` 纠正（那里读得到 localStorage）。
    backgroundColor: '#0e0e0e',
    icon: join(ROOT_PATH.public, 'favicon.ico'),
    width: Math.min(1280, wa.width - 40),
    height: Math.min(860, wa.height - 40),
    // 下限就是上面那条崩坏线的上沿：800 宽时导航区只剩 341px（面包屑已经勉强），
    // 1024 给出约 500px。不设的话用户能拖到 640 —— 那正是"头部两行 + 工具条溢出"的档。
    // 高度下限只管到"网格还剩几行"，640 是留着头部 + 两行图的最小值。
    minWidth: 1024,
    minHeight: 640,
    autoHideMenuBar: true,
    webPreferences: {
      preload,
      // Warning: Enable nodeIntegration and disable contextIsolation is not secure in production
      // Consider using contextBridge.exposeInMainWorld
      // Read more on https://www.electronjs.org/docs/latest/tutorial/context-isolation
      nodeIntegration: true,
      contextIsolation: false,
    },
  })
  if (app.isPackaged) {
    win.loadFile(indexHtml)
  } else {
    win.loadURL(url)
    // Open devTool if the app is not packaged
    win.webContents.openDevTools()
  }

  // Make all links open with the browser, not with the application
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https:')) shell.openExternal(url)
    return { action: 'deny' }
  })

  // 管理助手的抓取窗（隐藏窗 / 人工过验证的可见窗）必须跟着主窗一起销毁。
  // 否则只要还开着一个隐藏窗，`window-all-closed` 就**永远不触发** ——
  // 用户关掉主界面，应用却还在后台赖着不走（D12 的窗口生命周期冲突）。
  win.on('closed', () => {
    stopActiveFolderWatch()
    destroyTrackedWindows()
    void closeAssistantChromeSession()
    void closeMinnanoChromeSession()
  })

  // 输入框与可编辑区右键菜单（Undo/Redo/Cut/Copy/Paste/SelectAll）；未拦截的选区支持右键复制
  win.webContents.on('context-menu', (_event, params) => {
    const template: Electron.MenuItemConstructorOptions[] = []
    if (params.isEditable) {
      template.push(
        { label: '撤销', role: 'undo', enabled: params.editFlags.canUndo },
        { label: '重做', role: 'redo', enabled: params.editFlags.canRedo },
        { type: 'separator' },
        { label: '剪切', role: 'cut', enabled: params.editFlags.canCut },
        { label: '复制', role: 'copy', enabled: params.editFlags.canCopy },
        { label: '粘贴', role: 'paste', enabled: params.editFlags.canPaste },
        { label: '删除', role: 'delete', enabled: params.editFlags.canDelete },
        { type: 'separator' },
        { label: '全选', role: 'selectAll', enabled: params.editFlags.canSelectAll },
      )
    } else if (params.selectionText && params.selectionText.trim()) {
      template.push({ label: '复制', role: 'copy' })
    }
    if (!template.length) return
    Menu.buildFromTemplate(template).popup({ window: win ?? undefined })
  })

  // 移动硬盘插拔：**事件驱动**，零轮询。方案与参数（去抖 400ms、"消息比挂载早"的重确认）见 diskWatch.ts。
  // 挂在主窗上而不是别处：`hookWindowMessage` 挂的是**这个窗口**的消息循环，
  // 窗口销毁 hook 自然失效 —— 生命周期不用另写一份清理。
  watchDiskChanges(win)
}

function reportFatalStartupError(err: unknown) {
  console.error('[main] 应用启动失败:', err)
  const detail = err instanceof Error ? (err.stack || err.message) : String(err)
  try {
    dialog.showErrorBox('File Finder 启动失败', `主窗口或本地服务初始化异常：\n\n${detail}`)
  } catch {
    // app 尚未就绪时 dialog 可能不可用，控制台日志已记录
  }
  app.quit()
}

app.whenReady().then(() => createWindow().catch(reportFatalStartupError))

app.on('window-all-closed', () => {
  win = null
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  void closeAssistantChromeSession()
  void closeMinnanoChromeSession()
})

app.on('second-instance', () => {
  if (win) {
    // Focus on the main window if the user tried to open another
    if (win.isMinimized()) win.restore()
    win.focus()
  }
})

app.on('activate', () => {
  const allWindows = BrowserWindow.getAllWindows()
  if (allWindows.length) {
    allWindows[0].focus()
  } else {
    void createWindow().catch(reportFatalStartupError)
  }
})

/**
 * 只有主窗口顶层文档发来的 IPC 才放行。
 *
 * 三条同时成立，缺一不可：
 * - `sender` 必须是主窗口的 webContents（其它窗、以后新开的窗都没有这套特权）；
 * - `senderFrame` 必须是它的 mainFrame（页面里的子 iframe 拿不到）；
 * - 文档地址必须仍是应用自己加载的那一份：dev 是 `VITE_DEV_SERVER_URL` 的 origin，
 *   打包版是 `dist/index.html` 的 file:// 路径。主窗被导航到外站后 webContents 没变、
 *   地址变了 —— nodeIntegration 开着时外站脚本一样能 require('electron')，所以必须比地址。
 */
function isTrustedMainDocument(frameUrl: string): boolean {
  if (app.isPackaged) {
    try {
      const actual = new URL(frameUrl)
      if (actual.protocol !== 'file:') return false
      const actualPath = decodeURIComponent(actual.pathname)
      const expectedPath = decodeURIComponent(pathToFileURL(indexHtml).pathname)
      // Windows 盘符/目录大小写不敏感，URL.pathname 不保证与 join 拼接的大小写一致
      return process.platform === 'win32'
        ? actualPath.toLowerCase() === expectedPath.toLowerCase()
        : actualPath === expectedPath
    } catch {
      return false
    }
  }
  try {
    return new URL(frameUrl).origin === new URL(url).origin
  } catch {
    return false
  }
}

function isMainFrameSender(event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
  if (!win || event.sender !== win.webContents) return false
  const frame = event.senderFrame
  if (!frame || frame !== win.webContents.mainFrame) return false
  return isTrustedMainDocument(frame.url)
}

/**
 * 特权 IPC 统一入口：非主窗口顶层文档的调用直接丢弃。
 * 丢弃而不是抛异常 —— sendSync 的调用方拿回 undefined，与「通道不存在」表现一致，
 * 不给不可信文档探测特权通道是否存在的信号。
 */
function onMainIpc<A extends unknown[]>(
  channel: string,
  listener: (event: Electron.IpcMainEvent, ...args: A) => void,
) {
  ipcMain.on(channel, (event, ...args) => {
    if (isMainFrameSender(event)) listener(event, ...(args as A))
  })
}

function handleMainIpc<A extends unknown[], R>(
  channel: string,
  listener: (event: Electron.IpcMainInvokeEvent, ...args: A) => R,
) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isMainFrameSender(event)) return undefined
    return listener(event, ...(args as A))
  })
}

/**
 * 把本地服务的访问口令交给渲染层（渲染层见 `src/utils/request.ts`）。
 *
 * 这条通道本身就是凭证的一部分：**网页拿不到 `ipcRenderer`**，
 * 所以"能通过 IPC 问出口令"这件事，只有我们自己窗口里的代码做得到；
 * 入口再经 `isMainFrameSender` 收紧到主窗口顶层文档（见上）。
 * 这也正是口令能挡住"任意网页 fetch 127.0.0.1"的原因 —— 它能发请求，但拿不到口令。
 *
 * 用 `sendSync` 而不是 `invoke`：请求层在**模块加载时**就要用到口令，
 * 异步会逼着每一个请求都先 `await` 一个初始化 Promise。同步只发生这一次。
 */
onMainIpc('ff-token', function (e) {
  e.returnValue = LOCAL_TOKEN;
});

onMainIpc('ff-server-port', function (e) {
  e.returnValue = getServerPort();
});

handleMainIpc('ff-relaunch', function () {
  app.relaunch();
  app.exit(0);
});

/**
 * 让用户选一个文件夹。
 * 必须用异步版 `showOpenDialog`：同步版会按住事件循环，卡死渲染层的 /openFolder、/thumb。
 * 取消时仍发 `undefined`，但渲染层收到空值什么都不做（清空只由 chip 上的 × 负责）。
 */
onMainIpc('openDirectory', async function () {
  const target = win;
  if (!target) return;

  const { canceled, filePaths } = await dialog.showOpenDialog(target, {
    properties: ['openDirectory']
  });

  target.webContents.send('directory-changed', canceled ? undefined : filePaths);
});

/**
 * 用系统默认程序打开一个文件。
 *
 * 原来是 `child_process.exec(fullpath)` —— 把**路径**当**命令行**交给 cmd 执行。
 * 路径是数据不是命令：空格、中文、`&`、`(`、`)`、`'`、`#` 都会让它变成另一条命令行，
 * 而"给它补引号"是补不完的（渲染层为此写了一整段按 `/` 切开再包引号的 hack，仍然漏）。
 * `shell.openPath` 收的就是路径本身，这些问题从定义上不存在，命令注入面一起消失。
 *
 * 用 handle 而不是 on，是为了把失败回传：原来 exec 失败只 console.log，
 * 界面上一点动静都没有 —— 那些"双击没反应"其实就是静默失败。
 * openPath 用返回值表示结果：成功是空串，失败是错误描述。
 */
handleMainIpc('openFile', async function (_e, target: string) {
  if (!target) return '';
  // 渲染层拼路径用的是 `/`，这里归一化成 Windows 形式再交给 ShellExecute
  return shell.openPath(win32.normalize(target));
});

/**
 * 把一段文本写进系统剪贴板（右键菜单「复制文件名」用）。
 *
 * 沿用 openFile 的同一条路：`clipboard` 是**系统能力**，按本仓约定交主进程做，
 * 渲染层只负责把"要复制什么"通过 IPC 传过来 —— 不新增机制，也不在渲染层直接碰剪贴板 API。
 * 失败返回错误描述（成功是空串），和 openFile 的契约一致。
 */
handleMainIpc('copyText', async function (_e, text: string) {
  if (!text) return '';
  clipboard.writeText(text);
  return '';
});

/**
 * 把合成器**已经画好的**页面区域读回来（扫描动效的透镜素材用）。
 *
 * 为什么走 capturePage 而不是渲染层自己序列化 DOM：foreignObject 方案要把几百张封面
 * 塞进 SVG 重新解码，显存尖峰会把页面自己已解码的位图挤掉（症状：第一屏正常、
 * 越滚越黑）；而合成器手里本来就有最终像素 —— 读现成的，不自己重画。
 * 调用方必须在动效层挂载**之前**调用，这样拍到的画面是干净的网格。
 * 失败/空图返回 null，渲染层自行降级（无透镜的纯彩浪）。
 */
handleMainIpc('ff-capture-page', async function (_e, rect: {
  x: number; y: number; width: number; height: number;
}) {
  const win = BrowserWindow.fromWebContents(_e.sender);
  if (!win || !rect || !(rect.width > 0 && rect.height > 0)) return null;
  const image = await win.webContents.capturePage(rect);
  return image.isEmpty() ? null : image.toDataURL();
});

/**
 * 在资源管理器里定位一个文件（右键菜单「打开所在文件夹」用）。
 * `showItemInFolder`：开资源管理器并**选中**该文件 —— 比 openPath(目录) 多一层"指哪是哪"。
 * 路径归一化与 openFile 同一条规矩（`/` → Windows 形式）；无返回值即成功。
 *
 * ⚠️ `showItemInFolder` 自己**没有失败回执**：文件不在了它照样开目录、只是什么都不选中
 * ⇒ 界面上就是"点了没反应"。所以先自己判一次存在性，把「文件被删 / 盘没插」变成一句话，
 * 与 `openFile` 的契约（成功空串、失败是描述）保持一致。
 */
handleMainIpc('ff-reveal-item', async function (_e, target: string) {
  if (!target) return '没有可定位的路径';
  const normalized = win32.normalize(target);
  if (!existsSync(normalized)) return '文件不在了（可能已被删除，或这块盘没插）';
  shell.showItemInFolder(normalized);
  return '';
});

/**
 * 打开缓存数据目录。
 *
 * 这就是这套缓存**全部**的「导出 / 导入」手段：数据 = 这个目录（`searchCache.db` + `bin/`），
 * 整个目录拷走 = 导出，覆盖回去 = 导入。所以这里只做"带你去那个文件夹"，
 * 复制/替换交给系统文件管理器 —— 它自带回收站和撤销，比在应用内做一个"覆盖全库"的按钮安全得多
 * （理由见 docs/DESIGN-CONVERGED-2026-09-24.md §三）。
 *
 * 复用 `shell.openPath`：它对目录会开资源管理器、对文件才用默认程序 ——
 * 和上面的 openFile 是同一条路，不新增机制。失败同样返回错误描述（成功是空串）。
 */
handleMainIpc('openDataDir', async function () {
  return shell.openPath(config.userBasePath);
});

/**
 * 让用户挑一个「把缓存备份到哪」。
 *
 * 这里**只负责选路径**，打包由服务端的 `/backupToFile` 做 —— 主进程碰不到
 * nedb/bin 那些模块的状态，硬在这里打包就等于把"库在哪 / 图片在哪"再抄一份出来。
 * 分工跟 `openDirectory`（IPC 选目录 → HTTP 真读）完全一致：**需要系统能力的那一步
 * 才进主进程，数据本身的操作留在服务端**。
 *
 * 用异步版 `showSaveDialog`：同步版会在对话框开着的整段时间按住事件循环，
 * 那期间 3060 上任何请求都得不到响应 —— 和 `openDirectory` 是同一个理由。
 *
 * `handle` 而不是 `send`：结果要**回传给点按钮的那一次调用**，
 * 否则渲染层只能靠一个全局事件去猜"这次对话框是给谁的"。
 */
handleMainIpc('pickCacheSavePath', async function () {
  const target = win;
  if (!target) return { canceled: true, filePath: '' };

  const { canceled, filePath } = await dialog.showSaveDialog(target, {
    title: '把缓存备份到文件',
    // 2026-10-04：备份不再只是那个 .db —— 图片已经搬到数据目录的 bin/ 里，
    // 所以导出的是一个**包**（zip，资源管理器双击就能打开，里面是库 + 图片）
    defaultPath: join(config.userBasePath, `file-finder-缓存-${dayjs().format('YYYYMMDD')}.ffbak`),
    filters: [{ name: '缓存备份包 (ffbak)', extensions: ['ffbak'] }],
  });

  return { canceled, filePath: canceled ? '' : filePath };
});

/**
 * 让用户挑一个「要读进来的缓存备份包」。还原和合并共用它 ——
 * 两者的差别只在**读进来之后怎么办**，选文件这一步逐字相同，分成两个 handler
 * 只会多一份要同步维护的对话框配置。
 */
handleMainIpc('pickCacheOpenPath', async function () {
  const target = win;
  if (!target) return { canceled: true, filePath: '' };

  const { canceled, filePaths } = await dialog.showOpenDialog(target, {
    title: '选择缓存备份包',
    defaultPath: config.userBasePath,
    properties: ['openFile'],
    filters: [{ name: '缓存备份包 (ffbak)', extensions: ['ffbak'] }],
  });

  return { canceled, filePath: canceled ? '' : (filePaths[0] || '') };
});

handleMainIpc('pickDataDir', async function () {
  const target = win;
  if (!target) return { canceled: true, filePath: '' };

  const { canceled, filePaths } = await dialog.showOpenDialog(target, {
    title: '选择数据与缓存存放文件夹',
    defaultPath: config.userBasePath,
    properties: ['openDirectory', 'createDirectory'],
  });

  return { canceled, filePath: canceled ? '' : (filePaths[0] || '') };
});