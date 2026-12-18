/**
 * 管理助手 · 「什么才算一张可用封面」的唯一判据
 * ===========================================================================
 * 抽取、预览、写盘三处原先各信各的：抽到一个 `f.cover` 字符串就算命中，
 * 预览把这个字符串塞进 `<img src>`，写盘拿它去下载。**没有任何一处验证过它真是一张图**
 * ⇒ 空链接 / 占位图 / 404 一路绿灯：界面碎图、报"已抓到"、点了写入还能把视频
 * 搬进新建的空文件夹，产出一部"没有封面的作品"。
 *
 * 这里把判据收成一句话：**能下载、且能解码成 JPEG 的字节，才叫封面**。
 * 三处（grab / preview / apply）都只调 `getVerifiedCover()` 这一个函数。
 *
 * ⚠️ 已验证的 JPEG 字节按 URL 缓存在进程内（`coverBytes`）：
 *    抓取时验过一次 ⇒ 预览与写盘直接复用**同一份字节**，既不重复出网，
 *    也保证"预览里看到的那张"就是"写进盘的那张"。缓存没命中（重启 / 淘汰）
 *    时会自动重新下载验证，所以它不是正确性前提，只是省一次请求。
 */
import * as fsasync from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { net, nativeImage, session } from 'electron';
import { ensureScrapeProxyApplied } from '../../services/proxyConfig';
import { transcodeImage, COVER_JPEG_QUALITY } from '../../../utils/thumbnail';
import { CappedPreviewCache } from '../stores/previewCache';
import { CancelledError, hostOf } from '../browser/queue';
import { CHROME_UA } from '../browser/siteFetch';
import {
    BoundedBody,
    MAX_COVER_BYTES,
    contentLengthOf,
    headerString,
    isAcceptableImageContentType,
    isPublicHttpUrl,
} from './httpSafety';

/** 写入 JPEG 的质量。封面本来就是有损的再分发，90 是体积与观感的稳态点。定义在 `thumbnail.ts`（唯一定义处，抽帧与下载共用一档） */

/** 已验证字节的预算（与预览缓存分开：那边混放头像原图，语义不同，不能共用一个 Map） */
const verifiedBytes = new CappedPreviewCache(32 * 1024 * 1024, 200);

/**
 * URL 形态与可达范围闸门：只收**公网 http/https 绝对地址**。
 * `data:` / `blob:` / 相对地址 / 带空白的 CSS 碎片过不了 `net.request`，留着只会变成
 * "命中了却显示不出来"；而回环 / 私网 / 链路本地 / 保留地址（含 IP 字面量的整数、十六进制、
 * IPv4 映射 IPv6 等写法）会被带 `persist:assistant` Cookie 的 `net.request` 打到本机或内网
 * ⇒ 必须拒绝（判据全在 `httpSafety.ts`，这里是唯一出口）。
 * ⚠️ 抽取脚本（rules.ts）里那个 `looksUrl` 只管"不像一整串 CSS"，管不了能不能下载/访问，
 *    两处判据不同、不要互删。
 */
export function isUsableCoverUrl(url: unknown): url is string {
    return isPublicHttpUrl(url);
}

export interface CoverCheck {
    ok: boolean;
    /** 已解码并转成真 JPEG 的字节；ok=false 时恒为 null */
    jpg: Buffer | null;
    /** 这条 URL 本身坏了（形态错 / HTTP 非 200 / 解不出图）⇒ 该给命中缓存立墓碑 */
    urlBad: boolean;
    why: string;
}

/** 全局最大并发图片下载与转码数，防止前端多张卡同时渲染或批量抓取时打爆网络与 Node 主线程 */
const MAX_CONCURRENT_DOWNLOADS = 4;
let activeDownloads = 0;
const downloadWaiters: (() => void)[] = [];

async function acquireDownloadSlot(signal?: AbortSignal): Promise<void> {
    while (activeDownloads >= MAX_CONCURRENT_DOWNLOADS) {
        if (signal?.aborted) throw new CancelledError();
        await new Promise<void>((resolve, reject) => {
            /** 摘除要按**排队项本身**（理由同 `queue.ts` 的 `acquireHostSlot`：按 `resolve` 摘恒不命中） */
            const waiter = () => {
                signal?.removeEventListener('abort', onAbort);
                resolve();
            };
            const onAbort = () => {
                const idx = downloadWaiters.indexOf(waiter);
                if (idx !== -1) downloadWaiters.splice(idx, 1);
                reject(new CancelledError());
            };
            signal?.addEventListener('abort', onAbort, { once: true });
            downloadWaiters.push(waiter);
        });
    }
    activeDownloads++;
}

function releaseDownloadSlot(): void {
    activeDownloads = Math.max(0, activeDownloads - 1);
    const next = downloadWaiters.shift();
    if (next) next();
}

/**
 * 图片下载的限速方式，由调用方给。
 *
 * ⚠️ 三种调用方各不相同，别照着注释想当然（2026-11-14 核实过）：
 *   · **grab**（抓取时验证封面）→ 用默认的 `direct`，**刻意不进队列**。
 *     理由：它是图片 CDN（和页面不同域），不该跟页面抢那条 1.2s 的发起闸门；
 *     真正的兜底是下面的 `MAX_CONCURRENT_DOWNLOADS`（全局 4 个）。
 *   · **apply**（写盘时取字节）→ 走 `enqueue`，那时在真实写盘，串行是对的。
 *   · **preview**（界面预览）→ 也只受全局并发保护。
 */
export type CoverGate = <T>(host: string, task: () => Promise<T>, signal?: AbortSignal) => Promise<T>;
const direct: CoverGate = <T>(_host: string, task: () => Promise<T>): Promise<T> => task();

/**
 * 取一张**真的能用**的封面。所有消费者只认这个返回值。
 *
 * 顺序即判据：形态 → 缓存 → 下载 → 非空 → 解码转 JPEG。
 * 任何一环不过就 `ok:false`，绝不返回"半张图"。
 */
export async function getVerifiedCover(
    url: string,
    signal: AbortSignal,
    gate: CoverGate = direct,
    referer?: string,
): Promise<CoverCheck> {
    if (!isUsableCoverUrl(url)) {
        return { ok: false, jpg: null, urlBad: true, why: '封面链接不合法（不是公网 http/https 绝对地址）' };
    }
    const cached = verifiedBytes.get(url);
    if (cached?.buf?.length) return { ok: true, jpg: cached.buf, urlBad: false, why: '' };

    let status = 0;
    let empty = false;
    let jpg: Buffer | null = null;
    try {
        await acquireDownloadSlot(signal);
        try {
            const r = await gate(hostOf(url), () => download(url, signal, COVER_DOWNLOAD_TIMEOUT, referer), signal);
            status = r.status;
            empty = !r.buf.length;
            /**
             * ⚠️ 转码必须留在**这把槽里**。`nativeImage` 解码 + `toJPEG` 是**主进程同步 CPU**：
             * 4 张 2048px 的图同时解码就是几百毫秒的整窗卡顿（IPC 也跟着停）。
             * 上面那个信号量的注释一直写的是"最大并发图片**下载与转码**数"，
             * 但转码原先写在 `finally` 之后 —— 限流实际只限了下载（2026-11-23 修）。
             */
            if (status === 200 && !empty) jpg = await toJpeg(r.buf, signal);
        } finally {
            releaseDownloadSlot();
        }
    } catch (e) {
        // 取消是控制流，不能被记成"这条抓失败了"
        if (signal.aborted || e instanceof CancelledError) throw new CancelledError();
        // 载荷/落点不合法（非图片、超上限、重定向出公网）⇒ URL 本身坏，可立墓碑
        if (e instanceof CoverRejectedError) return { ok: false, jpg: null, urlBad: true, why: e.message };
        // 网络错误不算 URL 坏（可能只是暂时断网）⇒ 不立墓碑
        return { ok: false, jpg: null, urlBad: false, why: e instanceof Error ? e.message : String(e) };
    }
    /**
     * ⚠️ 转码被取消时也是 `null` —— 不能落到下面的"图片解不出来"，
     * 那会给这条 URL 立墓碑（把本来好好的命中缓存删掉），并把取消记成失败。
     */
    if (!jpg && signal.aborted) throw new CancelledError();
    if (status !== 200 || !jpg) {
        return {
            ok: false, jpg: null, urlBad: true,
            why: status !== 200 ? `下载失败（HTTP ${status}）`
                : empty ? '下载失败（HTTP 200 / 空内容）'
                    : '图片解不出来（可能不是图）',
        };
    }

    verifiedBytes.set(url, { buf: jpg, type: 'image/jpeg' });
    return { ok: true, jpg, urlBad: false, why: '' };
}

/**
 * 经 Chromium 网络栈下载一张图。
 *
 * 为什么不用 `net.fetch`：Electron 44 的 RequestInit 类型只放行了
 * `bypassCustomProtocolHandlers`，`session` 选项不在类型里；而 `net.request`
 * 的 options 从类型到运行时都明确支持 `session` + `useSessionCookies` ——
 * 用它才能把「和抓取页面同一个 session（CF cookie 自动带上）」写成类型保证。
 */
/**
 * 单张封面图片下载的硬上限（毫秒）。
 *
 * ⚠️ 为什么必须有：`net.request` 没有内建超时，一个被 CDN/WAF 挂住的连接会让
 * Promise 永远悬着 —— 外层的 45 秒卡级预算只能拦住"发新请求"，拦不住"这一条还在等"。
 * 表现就是终止/超时之后那张卡仍然转圈（2026-11-23 主人报"杀不掉"的一条来源）。
 * 20 秒足够下完任何一张封面；超了就按网络失败记，不立墓碑。
 */
const COVER_DOWNLOAD_TIMEOUT = 20_000;

/** 单次封面下载最多跟随的重定向跳数（防重定向环/无限跳）；每跳目标都要过公网闸门 */
const MAX_COVER_REDIRECTS = 5;

/**
 * 下载阶段判定"这条 URL 的载荷/落点不可用"（非图片 Content-Type、超大小上限、
 * 重定向到非公网地址）：与超时/断网等网络错误不同，属于 URL 坏、可立墓碑。
 */
class CoverRejectedError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'CoverRejectedError';
    }
}

export async function download(
    url: string,
    signal: AbortSignal,
    timeoutMs = COVER_DOWNLOAD_TIMEOUT,
    referer?: string,
): Promise<{ status: number; buf: Buffer; type: string | null }> {
    // 纵深防御：即使调用方绕过 getVerifiedCover 也必须过公网闸门
    if (!isPublicHttpUrl(url)) throw new CoverRejectedError('封面链接不是公网 http/https 地址');
    await ensureScrapeProxyApplied();
    return new Promise((resolve, reject) => {
        if (signal.aborted) { reject(new CancelledError()); return; }
        const req = net.request({
            url,
            session: session.fromPartition('persist:assistant'),
            useSessionCookies: true,
            // 不能默认 'follow'：302/301 可把带 Cookie 的请求送回回环/内网，入口 URL 闸门拦不到。
            // 'manual' 下每跳先触发 'redirect'，通过公网校验才同步 followRedirect()。
            redirect: 'manual',
        });
        if (referer && /^https?:/i.test(referer)) {
            req.setHeader('Referer', referer);
        } else if (/javbus|buscdn|\/pics\/|dmm/i.test(url)) {
            req.setHeader('Referer', 'https://www.javbus.com/');
        }
        req.setHeader('User-Agent', CHROME_UA);

        let settled = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let onAbort: (() => void) | undefined;
        const abortReq = () => {
            try { req.abort(); } catch { /* 已结束 */ }
        };
        const cleanup = () => {
            if (timer) { clearTimeout(timer); timer = undefined; }
            if (onAbort) {
                // 正常完成/超时/出错也要摘：批量抓取共用长命 controller，每请求挂一个
                // 监听器会累积到 MaxListenersExceededWarning 并泄漏闭包（once 只在触发时摘）。
                // 摘掉后 signal.abort() 不再影响本请求 —— 此时 settled 已为 true。
                signal.removeEventListener('abort', onAbort);
                onAbort = undefined;
            }
        };
        const done = (fn: () => void) => {
            if (settled) return;
            settled = true;
            cleanup();
            fn();
        };

        timer = setTimeout(() => {
            done(() => reject(new Error(`下载超时（${Math.round(timeoutMs / 1000)} 秒）`)));
            abortReq();
        }, timeoutMs);

        onAbort = () => {
            done(() => reject(new CancelledError()));
            abortReq();
        };
        signal.addEventListener('abort', onAbort, { once: true });

        let redirects = 0;
        req.on('redirect', (_status, _method, redirectUrl) => {
            if (settled) return;
            redirects++;
            if (redirects > MAX_COVER_REDIRECTS || !isPublicHttpUrl(redirectUrl)) {
                done(() => reject(new CoverRejectedError(
                    redirects > MAX_COVER_REDIRECTS ? '封面重定向次数过多' : '封面重定向目标不是公网 http/https 地址',
                )));
                abortReq();
                return;
            }
            try {
                req.followRedirect();
            } catch (e) {
                done(() => reject(e instanceof Error ? e : new Error(String(e))));
            }
        });

        req.on('response', res => {
            // 先挂错误监听：下面提前 abort 的路径（非 200 / 非图片 / 超限）后续仍可能
            // 收到 aborted/error，没有监听器会变成未捕获异常。
            res.on('aborted', () => done(() => reject(new Error('图片连接被重置'))));
            res.on('error', (e: Error) => done(() => reject(e)));

            const status = res.statusCode ?? 0;
            const type = headerString(res.headers['content-type']);
            if (status !== 200) {
                // 非 200 的响应体（错误页/登录页）不读，直接按 HTTP 失败上报
                done(() => resolve({ status, buf: Buffer.alloc(0), type }));
                abortReq();
                return;
            }
            if (!isAcceptableImageContentType(type)) {
                done(() => reject(new CoverRejectedError(`响应不是图片（${type ?? '未知类型'}）`)));
                abortReq();
                return;
            }
            const declared = contentLengthOf(res.headers['content-length']);
            if (declared !== null && declared > MAX_COVER_BYTES) {
                done(() => reject(new CoverRejectedError(`图片超过大小上限（${MAX_COVER_BYTES} 字节）`)));
                abortReq();
                return;
            }
            const body = new BoundedBody(MAX_COVER_BYTES);
            res.on('data', (chunk: Buffer) => {
                if (settled) return;
                if (!body.push(chunk)) {
                    done(() => reject(new CoverRejectedError(`图片超过大小上限（${MAX_COVER_BYTES} 字节）`)));
                    abortReq();
                }
            });
            res.on('end', () => done(() => resolve({ status, buf: body.toBuffer(), type })));
        });
        req.on('error', (e: Error) => done(() => reject(e)));
        req.end();
    });
}

/**
 * 任意图片字节 → 真 JPEG。
 *   JPEG 本尊 → 原样返回（零损耗零转码）；
 *   PNG / 其它 nativeImage 认的 → 解码后重编；
 *   解不开（典型：改后缀的 WebP）→ ffmpeg 兜底转 PNG 再编，中转文件在系统盘临时目录。
 * 都失败返回 null —— 调用方把这一行记成失败，不写半截文件。
 */
export async function toJpeg(buf: Buffer, signal?: AbortSignal): Promise<Buffer | null> {
    if (isJpeg(buf)) return buf;

    const img = nativeImage.createFromBuffer(buf);
    if (!img.isEmpty()) return img.toJPEG(COVER_JPEG_QUALITY);
    if (signal?.aborted) return null;

    const rand = Math.random().toString(36).slice(2, 8);
    const src = path.join(os.tmpdir(), `ff-cover-src-${process.pid}-${Date.now()}-${rand}.bin`);
    const out = path.join(os.tmpdir(), `ff-cover-out-${process.pid}-${Date.now()}-${rand}.png`);
    try {
        await fsasync.writeFile(src, buf);
        if (!(await transcodeImage(src, out, signal))) return null;
        const png = await fsasync.readFile(out);
        const decoded = nativeImage.createFromBuffer(png);
        return decoded.isEmpty() ? null : decoded.toJPEG(COVER_JPEG_QUALITY);
    } catch {
        return null;
    } finally {
        fsasync.unlink(src).catch(() => {});
        fsasync.unlink(out).catch(() => {});
    }
}

/** 是不是 JPEG 本尊（FF D8 FF）。是的话原样落盘，不再走一遍有损编码 */
function isJpeg(buf: Buffer): boolean {
    return buf.length > 2 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
}
