/**
 * 管理助手 · 类型（genre）归一化词表
 * ===========================================================================
 * 两个站各有一套类型体系：同一个概念，javbus 写「屁股」、javdb 写「美臀」；
 * 同一串文字，两边给的中文翻译也可能不同（「角色扮演」在 javbus 是角色扮演、
 * 在 javdb 是 Cosplay）。所以**不能按 id 合并**（两套 id 毫无关系），
 * 只能按 JavSP 词表里的 `translate` 列合并 —— 那一列是人工做好的「同一概念」归并。
 *
 * 词表提供两件事，两者分开、互不覆盖：
 *   `keyOf(raw)`  —— **身份**：这个原始串属于哪个概念（= translate 分组名）。
 *                    只用于聚合/筛选，绝不显示。
 *   `nameOf(key)` —— **显示名**：组内挑一个名字，优先 javbus（库里的主力来源）、
 *                    再取更短的、最后按码位序。规则只依赖词表本身，因此
 *                    换机器、重建库都得到同一个结果（可复现，不会顺序依赖）。
 *
 * ⚠️ 原始串继续留在 `works.tags_json`：词表更新后重算 `work_tags` 即可，**不用重抓**。
 * ⚠️ 词表里查不到的名字（例：站点自己的活动标签）不报错、不猜，原样当一个独立类型。
 */

import crypto from 'node:crypto';
import { TAG_TAXONOMY_TSV } from './tagTaxonomyData';

export interface TagTaxonomy {
    /** 原始串 → 概念 key（词表里没有则返回原串本身，去掉首尾空白） */
    keyOf(raw: string): string;
    /** 概念 key → 显示名（未知 key 原样返回） */
    nameOf(key: string): string;
}

/** 显示名优先级：数组下标越小越优先；不在表里的站点排最后 */
const SITE_PRIORITY: Record<string, number> = {
    javbus: 0,
    javdb: 1,
};
const FALLBACK_PRIORITY = 9;

/**
 * 原始串归一化 —— 只用于"两个写法是不是同一个词"的比较（写进 `tag_aliases.alias_norm`）。
 * 折叠空白 + 小写；**不**做简繁互换（词表已经把两站写法都收了）。
 */
export function normalizeTagName(raw: string): string {
    return (raw || '').replace(/[\s\u3000]+/g, ' ').trim().toLowerCase();
}

interface TaxonomyRow {
    /** 站点优先级 */
    pri: number;
    /** 站点上的原始类型名 */
    name: string;
    /** 概念 key（= translate 列） */
    key: string;
}

/** 有没有假名（平假/片假）—— 有假名就不是中文名 */
const hasKana = (s: string): boolean => /[\u3040-\u30ff]/.test(s);
/** 有没有汉字（简/繁/日汉字都算；`お尻` 这种混着假名的也算"有汉字"，所以要和假名分开判） */
const hasHan = (s: string): boolean => /[\u4e00-\u9fff]/.test(s);

/**
 * 显示名的"像不像中文"分档，高的优先：
 *   3 = 有汉字且无假名（中文/繁体）
 *   2 = 无假名也无汉字（`69` / `4K` / `3P` 这类本来就该是拉丁的）
 *   1 = 含假名（日文）
 */
const nameTier = (s: string): number => (hasKana(s) ? 1 : hasHan(s) ? 3 : 2);

/**
 * 显示名择优：中文档 → 站点优先级 → 名字更短 → 码位序（全部与数据顺序无关）。
 *
 * ⚠️ **中文档必须排第一位**：词表收多语言写法之后，同一个概念里同时躺着中文、日文（片假名）、
 *    英文三份名字，而"取更短的"这条老规则在 javbus 站内会把「屁股」输给「お尻」
 *    （同为 2 字，片假名码位更小）—— 界面于是显示日文。
 *    这条判据只影响**显示名**，`keyOf` 的身份判定不变。
 */
function betterRow(a: TaxonomyRow, b: TaxonomyRow): boolean {
    const at = nameTier(a.name);
    const bt = nameTier(b.name);
    if (at !== bt) return at > bt;
    if (a.pri !== b.pri) return a.pri < b.pri;
    if (a.name.length !== b.name.length) return a.name.length < b.name.length;
    return a.name < b.name;
}

/** 解析词表（纯函数，便于单测直接喂小样本） */
export function buildTagTaxonomy(tsv: string): TagTaxonomy {
    const rows: TaxonomyRow[] = [];
    for (const line of tsv.split('\n')) {
        const parts = line.split('\t');
        if (parts.length < 3) continue;
        const site = parts[0].trim();
        const name = parts[1].trim();
        if (!name) continue;
        const key = parts[2].trim() || name;
        rows.push({ pri: SITE_PRIORITY[site] ?? FALLBACK_PRIORITY, name, key });
    }

    // key → 组内名字集合（组的"大小"用作重名冲突时的权重）
    const namesByKey = new Map<string, Set<string>>();
    // key → 显示名（组内择优）
    const displayByKey = new Map<string, string>();
    const bestByKey = new Map<string, TaxonomyRow>();
    for (const row of rows) {
        let names = namesByKey.get(row.key);
        if (!names) {
            names = new Set<string>();
            namesByKey.set(row.key, names);
        }
        names.add(row.name);

        const cur = bestByKey.get(row.key);
        if (!cur || betterRow(row, cur)) bestByKey.set(row.key, row);
    }

    /**
     * 组内一个中文名都没有时，用**概念 key 本身**当显示名 —— key 就是 JavSP 的 `translate`
     * 列（人工归并出来的概念名），绝大多数是中文；拿组里唯一那份日文名去显示，
     * 只会让界面出现 `アスリート` 这种没人看得懂的标签。
     */
    for (const [key, best] of bestByKey) {
        displayByKey.set(key, nameTier(best.name) < 3 && hasHan(key) ? key : best.name);
    }

    // 归一化名 → 候选（同一串文字在两站可能落到不同概念：42/987 例）
    const candidates = new Map<string, Array<{ key: string; weight: number; pri: number }>>();
    for (const row of rows) {
        const norm = normalizeTagName(row.name);
        if (!norm) continue;
        const weight = namesByKey.get(row.key)?.size ?? 1;
        const list = candidates.get(norm) ?? [];
        list.push({ key: row.key, weight, pri: row.pri });
        candidates.set(norm, list);
    }

    // 冲突裁决：**概念覆盖面更广的组优先**（屁股组收了 2 个名字 > 美臀组 1 个），
    // 再按站点优先级、最后按 key 码位序兜底 —— 保证结果唯一且可复现。
    const keyByNorm = new Map<string, string>();
    for (const [norm, list] of candidates) {
        let best = list[0];
        for (const c of list) {
            if (
                c.weight > best.weight
                || (c.weight === best.weight && c.pri < best.pri)
                || (c.weight === best.weight && c.pri === best.pri && c.key < best.key)
            ) {
                best = c;
            }
        }
        keyByNorm.set(norm, best.key);
    }

    return {
        keyOf(raw: string): string {
            const trimmed = (raw || '').trim();
            if (!trimmed) return '';
            const norm = normalizeTagName(trimmed);
            // 词表里没有 ⇒ 自己就是自己的概念，显示名保持原样（别把小写化写进库）
            return keyByNorm.get(norm) ?? trimmed;
        },
        nameOf(key: string): string {
            return displayByKey.get(key) ?? key;
        },
    };
}

let cached: TagTaxonomy | null = null;

/** 全局词表（首次调用解析，之后复用） */
export function getTagTaxonomy(): TagTaxonomy {
    if (!cached) cached = buildTagTaxonomy(TAG_TAXONOMY_TSV);
    return cached;
}

/**
 * 词表版本 = 内容哈希。`library_meta` 里存一份，启动时对不上就整体重算 `work_tags`
 * （词表换了显示名/归并方式，不重抓也能生效）。
 */
export const TAG_TAXONOMY_VERSION = crypto
    .createHash('sha1')
    .update(TAG_TAXONOMY_TSV)
    .digest('hex')
    .slice(0, 16);
