/**
 * 外站图片（封面 / 头像 / 预览代理）的 URL 安全闸门与响应体边界。
 * ===========================================================================
 * 纯逻辑、不依赖 electron：`coverImage.ts` 与测试共用这一份单一真相源。
 *
 * ⚠️ 为什么不能只校验 `http(s) + host 非空`：下载走的是带 `persist:assistant`
 *    会话 Cookie 的 `net.request`（Chromium 网络栈），能访问本机回环、内网与
 *    云元数据地址。`/assistant/preview?url=` 直接把用户/页面给的 URL 送进这条
 *    通道 ⇒ 只判协议等于开放了一个带 Cookie 的内网探测器。
 *
 * 判定口径：**公网 + http/https**。不做站点域名白名单（规则是用户可导入/编辑的，
 * 硬编码域名列表必然漏掉新镜像与 CDN）；只拦"明显不是公网"的目标。
 */

/**
 * 单张封面/头像/预览图的响应体上限（字节）。
 *
 * 判据：真实封面/头像通常 100KB–2MB，CDN 大图最多也就几 MB；取 16 MiB
 * ≈ 常见上限的 8 倍，不会误杀正常大图；同时全局下载并发上限为 4
 * （`coverImage.ts` 的 `MAX_CONCURRENT_DOWNLOADS`），最坏也只占约 64 MiB，
 * 恶意站点/巨型 HTML 错误页拖不垮主进程。超限立刻中止，不先攒到 OOM。
 */
export const MAX_COVER_BYTES = 16 * 1024 * 1024;

/** 只放行公网可达的 http/https 绝对地址（回环 / 私网 / 链路本地 / 保留地址与内网主机名一律拒绝） */
export function isPublicHttpUrl(raw: unknown): raw is string {
    if (typeof raw !== 'string' || !raw.trim()) return false;
    let u: URL;
    try { u = new URL(raw); } catch { return false; }
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.host) return false;

    const host = u.hostname.toLowerCase();
    if (!host) return false;

    // WHATWG URL 对 IPv6 字面量保留方括号（如 `[::1]`）
    if (host.startsWith('[') || host.endsWith(']')) {
        if (!host.startsWith('[') || !host.endsWith(']')) return false;
        const groups = parseIPv6(host.slice(1, -1));
        return groups !== null && isPublicIPv6(groups);
    }
    if (host.includes('[') || host.includes(']') || host.includes(':')) return false;

    const v4 = parseIPv4(host.replace(/\.+$/, ''));
    if (v4) return isPublicIPv4(v4);

    // 域名：去掉 FQDN 尾点后判内网单标签主机与保留后缀
    const name = host.replace(/\.+$/, '');
    if (!name) return false;
    if (name === 'localhost' || name.endsWith('.localhost')) return false;
    if (name === 'localdomain' || name.endsWith('.localdomain')) return false;
    if (name.endsWith('.local') || name.endsWith('.internal') || name.endsWith('.home.arpa')) return false;
    // 单标签主机名（`http://router/`、`http://nas/`）只可能在局域网解析；公网站点必带点
    return name.includes('.');
}

/**
 * 响应 `Content-Type` 预检：明确是 HTML/JSON/文本等的直接拒，不读 body。
 * 缺类型或 CDN 常见的 `application/octet-stream` 放行 —— 最终仍由
 * `getVerifiedCover` 的"必须解码成真 JPEG"兜底，不靠这个头判真图。
 */
export function isAcceptableImageContentType(value: unknown): boolean {
    const first = Array.isArray(value) ? value[0] : value;
    if (first === undefined || first === null) return true;
    const raw = String(first).trim();
    if (!raw) return true;
    const mime = raw.split(';', 1)[0].trim().toLowerCase();
    if (/^image\/[a-z0-9][a-z0-9.+-]*$/.test(mime)) return true;
    return mime === 'application/octet-stream' || mime === 'binary/octet-stream';
}

/** 取响应头第一项为去空白字符串；缺省/空白返回 null */
export function headerString(value: unknown): string | null {
    const first = Array.isArray(value) ? value[0] : value;
    if (first === undefined || first === null) return null;
    const s = String(first).trim();
    return s || null;
}

/** 解析 `Content-Length`；非纯数字 / 负数 / 非安全整数一律当未知（null） */
export function contentLengthOf(value: unknown): number | null {
    const first = Array.isArray(value) ? value[0] : value;
    if (typeof first === 'number') {
        return Number.isSafeInteger(first) && first >= 0 ? first : null;
    }
    if (typeof first !== 'string') return null;
    const text = first.trim();
    if (!/^\d+$/.test(text)) return null;
    const n = Number(text);
    return Number.isSafeInteger(n) ? n : null;
}

/**
 * 带上限的 chunk 累计器：超限的 chunk **不入数组**（调用方据此立刻 abort），
 * 保证累计字节永远不超过 `maxBytes`，而不是"先攒下再判断"。
 */
export class BoundedBody {
    private readonly chunks: Buffer[] = [];
    private received = 0;

    constructor(private readonly maxBytes: number) {}

    /** 已接收字节数（仅含被接受的 chunk） */
    get bytes(): number {
        return this.received;
    }

    /** 接受返回 true；会超限返回 false 且不保存该 chunk */
    push(chunk: Buffer): boolean {
        const len = chunk.length;
        if (this.received + len > this.maxBytes) return false;
        this.received += len;
        if (len > 0) this.chunks.push(chunk);
        return true;
    }

    toBuffer(): Buffer {
        return Buffer.concat(this.chunks, this.received);
    }
}

function parseIPv4(host: string): number[] | null {
    const parts = host.split('.');
    if (parts.length !== 4) return null;
    const out: number[] = [];
    for (const p of parts) {
        if (!/^\d{1,3}$/.test(p)) return null;
        const n = Number(p);
        if (n > 255) return null;
        out.push(n);
    }
    return out;
}

function isPublicIPv4(o: number[]): boolean {
    const [a, b, c] = o;
    if (a === 0) return false;                                   // 0.0.0.0/8 本网络/未指定
    if (a === 10) return false;                                  // 10/8 私网
    if (a === 100 && b >= 64 && b <= 127) return false;          // 100.64/10 CGNAT
    if (a === 127) return false;                                 // 127/8 回环
    if (a === 169 && b === 254) return false;                    // 169.254/16 链路本地（云元数据）
    if (a === 172 && b >= 16 && b <= 31) return false;           // 172.16/12 私网
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return false; // 192.0.0/24 协议分配、192.0.2/24 文档
    if (a === 192 && b === 88 && c === 99) return false;         // 192.88.99/24 6to4 中继
    if (a === 192 && b === 168) return false;                    // 192.168/16 私网
    if (a === 198 && (b === 18 || b === 19)) return false;       // 198.18/15 基准测试
    if (a === 198 && b === 51 && c === 100) return false;        // 198.51.100/24 文档
    if (a === 203 && b === 0 && c === 113) return false;         // 203.0.113/24 文档
    if (a >= 224) return false;                                  // 组播 224/4、保留 240/4、广播 255.255.255.255
    return true;
}

/** 解析 IPv6 字面量为 8 个 16 位分组（支持 `::` 与末尾内嵌 IPv4）；非法返回 null */
function parseIPv6(input: string): number[] | null {
    if (!input || input.includes('%')) return null; // 区域 ID（fe80::1%eth0）一律不当公网地址
    let str = input;
    const lastColon = str.lastIndexOf(':');
    if (lastColon === -1) return null;
    const tail = str.slice(lastColon + 1);
    if (tail.includes('.')) {
        const v4 = parseIPv4(tail);
        if (!v4) return null;
        const hi = ((v4[0] << 8) | v4[1]).toString(16);
        const lo = ((v4[2] << 8) | v4[3]).toString(16);
        str = str.slice(0, lastColon + 1) + hi + ':' + lo;
    }
    const halves = str.split('::');
    if (halves.length > 2) return null;
    const parseGroups = (part: string): number[] | null => {
        if (part === '') return [];
        const out: number[] = [];
        for (const it of part.split(':')) {
            if (!/^[0-9a-f]{1,4}$/i.test(it)) return null;
            out.push(parseInt(it, 16));
        }
        return out;
    };
    if (halves.length === 2) {
        const left = parseGroups(halves[0]);
        const right = parseGroups(halves[1]);
        if (!left || !right) return null;
        if (left.length + right.length >= 8) return null;
        return [...left, ...new Array<number>(8 - left.length - right.length).fill(0), ...right];
    }
    const groups = parseGroups(str);
    return groups && groups.length === 8 ? groups : null;
}

function isPublicIPv6(g: number[]): boolean {
    const first = g[0];
    const zeros = (from: number, to: number) => g.slice(from, to).every(x => x === 0);
    const embeddedV4 = (hi: number, lo: number) => [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];

    if (g.every(x => x === 0)) return false;                     // :: 未指定
    if ((first & 0xfe00) === 0xfc00) return false;               // fc00::/7 唯一本地
    if ((first & 0xffc0) === 0xfe80) return false;               // fe80::/10 链路本地
    if ((first & 0xffc0) === 0xfec0) return false;               // fec0::/10 站点本地（已废弃）
    if ((first & 0xff00) === 0xff00) return false;               // ff00::/8 组播
    if (first === 0x0100 && zeros(1, 4)) return false;           // 100::/64 丢弃前缀

    // IPv4 映射 ::ffff:a.b.c.d → 按内嵌 IPv4 判（公网映射放行、私网拒绝）
    if (zeros(0, 5) && g[5] === 0xffff) {
        return isPublicIPv4(embeddedV4(g[6], g[7]));
    }
    // ::/96（含 ::1 回环与已废弃的 IPv4-compatible）整体拒绝
    if (zeros(0, 6)) return false;
    // NAT64 64:ff9b::/96
    if (g[0] === 0x0064 && g[1] === 0xff9b && zeros(2, 6)) {
        return isPublicIPv4(embeddedV4(g[6], g[7]));
    }
    // 6to4 2002::/16：内嵌 IPv4 在 1、2 组
    if (g[0] === 0x2002) {
        return isPublicIPv4(embeddedV4(g[1], g[2]));
    }
    // 文档 2001:db8::/32、Teredo 2001::/32
    if (g[0] === 0x2001 && (g[1] === 0x0db8 || g[1] === 0x0000)) return false;
    return true;
}
