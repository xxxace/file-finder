/**
 * 演员搜索：纯前端、零请求 —— 主名 / 别名 / 拼音首字母，一条判据。
 *
 * **为什么放前端**：演员量级是几百（本机 476 位 / 1401 条别名，一次全量约 +50KB），
 * 拿到内存后每次按键只是 `indexOf`。放服务端就只能 `LIKE` 主名与别名原文 ——
 * SQL 里没有拼音，`ssy` 永远搜不到「三上悠亚」，而这正是主人要的用法。
 *
 * ⚠️ 索引必须按**列表**建一次（`buildIndex` 放进 computed），不要在过滤函数里现算：
 *    476 位 × 每人 4 个写法 × 每敲一个键一次 `makePy`，等于把 `usePinYin` 的缓存白扔了。
 */
import usePinYin from '@/hooks/usePinYin';
import { normalizeActorName } from '@/utils/actorName';

export interface ActorNameSource {
    canonicalName: string;
    /** 别名原文（`/library/actors` 随列表下发） */
    aliasRaw?: string[];
}

export interface IndexedActor<T> {
    row: T;
    /** 拼好的匹配串：原文 / 归一写法 / 拼音首字母，词间用 `\u0001` 隔开免得跨词误命中 */
    hay: string;
}

/** 一个写法的全部可搜形态（多音字每个读音都收，`usePinYin` 本来就返回数组） */
function keysOf(name: string): string[] {
    const raw = name.trim();
    if (!raw) return [];
    const norm = normalizeActorName(raw);
    const out = new Set<string>();
    out.add(raw.toUpperCase());
    if (norm) {
        out.add(norm.toUpperCase());
        // 拼音按**归一后**的名字算：`三上 悠亜` 里的空格会把首字母串打断成 `SS YY`
        for (const py of usePinYin(norm)) {
            if (py) out.add(py.toUpperCase());
        }
    }
    return [...out];
}

export function buildIndex<T extends ActorNameSource>(rows: T[]): IndexedActor<T>[] {
    return rows.map((row) => {
        const seen = new Set<string>();
        for (const name of [row.canonicalName, ...(row.aliasRaw ?? [])]) {
            for (const k of keysOf(name)) seen.add(k);
        }
        return { row, hay: [...seen].join('\u0001') };
    });
}

/** 关键词带空格/标点时按两种形态各比一次（原样 + 归一） */
export function matchIndex<T>(index: IndexedActor<T>[], q: string): T[] {
    const text = q.trim();
    if (!text) return index.map((e) => e.row);
    const upper = text.toUpperCase();
    const norm = normalizeActorName(text).toUpperCase();
    const needles = norm && norm !== upper ? [upper, norm] : [upper];
    return index.filter((e) => needles.some((n) => e.hay.includes(n))).map((e) => e.row);
}
