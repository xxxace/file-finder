import * as cheerio from 'cheerio';
import type { ActorProfileCandidate, ActorProfileMatchSubtype } from '../../../../../shared/contracts';
import { normalizeActorName } from '../../lib/textNormalize';
import { ParseError, QualityError } from '../types';

export const MINNANO_BASE = 'https://www.minnano-av.com';
export const MAX_SEARCH_PAGES = 5;

export const BIO_KEYS = [
    'birthday',
    'bloodType',
    'heightCm',
    'bustCm',
    'waistCm',
    'hipCm',
    'cup',
    'birthplace',
    'debutYear',
    'agency',
    'hobby',
    'activeYears',
    'sizeRaw',
    'shoeSize',
] as const;

export type BioKey = (typeof BIO_KEYS)[number];

export interface AliasReading {
    name: string;
    kana: string;
    romaji: string;
}

export interface MinnanoDetailProfile {
    minnano_id: string;
    minnano_name: string;
    kana: string;
    romaji: string;
    birthday: string;
    bloodType: string;
    heightCm: string;
    bustCm: string;
    waistCm: string;
    hipCm: string;
    cup: string;
    birthplace: string;
    debutYear: string;
    agency: string;
    hobby: string;
    activeYears: string;
    sizeRaw: string;
    shoeSize: string;
    aliases: string[];
    aliasReadings: AliasReading[];
    tags: string[];
}

export interface MinnanoSearchPageResult {
    candidates: ActorProfileCandidate[];
    nextUrl: string | null;
}

export type CandidateSelectionResult =
    | {
          kind: 'matched';
          matchedBy: 'equal' | 'contains';
          candidate: ActorProfileCandidate;
          candidates: ActorProfileCandidate[];
          equal: ActorProfileCandidate[];
          contains: ActorProfileCandidate[];
      }
    | {
          kind: 'ambiguous' | 'not_found';
          subtype: ActorProfileMatchSubtype;
          candidates: ActorProfileCandidate[];
          equal: ActorProfileCandidate[];
          contains: ActorProfileCandidate[];
      };

const CHALLENGE_RE = /just a moment|cf-chl|attention required|checking your browser|人机验证|access denied/i;
const PLACEHOLDER_RE = /^(?:不明|非公開|非公开|なし|無し|[-—－?？]+)$/;
const MINNANO_URL_RE = /^(?:https?:\/\/(?:www\.)?minnano-av\.com)?\/?(actress(\d+)\.html)(?:[?#].*)?$/i;

/** 检测 minnano-av 响应是否命中 Cloudflare / WAF 挑战页（严禁拿 challenge-platform 判定） */
export function hasMinnanoChallenge(html: string): boolean {
    if (!html) return false;
    return CHALLENGE_RE.test(html.slice(0, 6000));
}

/** 校验并归一化人工填入的 minnano 演员页链接，仅接受本站 `actress<数字>.html` */
export function validateMinnanoManualUrl(raw: string): string | null {
    const trimmed = (raw || '').trim();
    if (!trimmed) return null;
    if (/^https?:\/\//i.test(trimmed)) {
        try {
            const u = new URL(trimmed);
            if (!/^(?:www\.)?minnano-av\.com$/i.test(u.hostname)) return null;
        } catch {
            return null;
        }
    }
    const m = MINNANO_URL_RE.exec(trimmed);
    if (!m) return null;
    return `${MINNANO_BASE}/actress${m[2]}.html`;
}

/** 从合法 minnano 演员链接提取纯数字 ID */
export function extractMinnanoIdFromUrl(raw: string | null | undefined): string | null {
    if (!raw) return null;
    const normalized = validateMinnanoManualUrl(raw);
    if (!normalized) return null;
    const m = /actress(\d+)\.html$/i.exec(normalized);
    return m ? m[1] : null;
}

/** 搜索页结构门禁：必须存在搜索表单（search_result.php）与主列表区 */
export function hasMinnanoSearchStructure(html: string): boolean {
    if (!html || hasMinnanoChallenge(html)) return false;
    const $ = cheerio.load(html);
    const form = $('form.form-search[action*="search_result.php"]');
    if (!form.length) return false;
    if (!form.find('input[name="search_word"]').length) return false;
    const hasResultContainer =
        $('section#main-area main.main-column.list-table').length > 0 ||
        $('table.tbllist.actress').length > 0;
    return hasResultContainer;
}

/** 详情页结构门禁：必须存在结构化主标题或档案键值表 */
export function hasMinnanoDetailStructure(html: string): boolean {
    if (!html || hasMinnanoChallenge(html)) return false;
    const $ = cheerio.load(html);
    const hasHeading =
        $('section#main-section.main-column.details > h1').length > 0 ||
        $('h1, table tr h2').length > 0;
    const hasKvRow = $('div.act-profile table tr, table:not(.tbllist) tr').toArray().some(
        (tr) => $(tr).find('span').length > 0 && $(tr).find('p').length > 0,
    );
    return hasHeading && hasKvRow;
}

function parseFuriText(raw: string): { kana: string; romaji: string } {
    const cleaned = (raw || '').replace(/\s+/g, ' ').trim();
    if (!cleaned) return { kana: '', romaji: '' };
    const idx = cleaned.search(/[/／]/);
    if (idx < 0) return { kana: cleaned, romaji: '' };
    return {
        kana: cleaned.slice(0, idx).trim(),
        romaji: cleaned.slice(idx + 1).trim(),
    };
}

/**
 * 解析搜索结果单页：
 * - 仅扫 `table.tbllist.actress` 内带 `h2.ttl` 的行（隔离导航/侧栏与 0 候选回落）；
 * - 读音仅取第一条 `p.furi`，第二条 `p.furi`（补充/旧名）作为候选提示保留在 `note`。
 */
export function parseSearchPage(html: string, currentUrl = `${MINNANO_BASE}/search_result.php`): MinnanaoSearchPageResultCompat {
    if (!hasMinnanoSearchStructure(html)) {
        throw new ParseError('minnano-search-structure-missing', currentUrl);
    }
    const $ = cheerio.load(html);
    const candidates: ActorProfileCandidate[] = [];
    const seen = new Set<string>();

    $('table.tbllist.actress tr').each((_, tr) => {
        const h2 = $(tr).find('h2.ttl').first();
        if (!h2.length) return;
        const h2Link = h2.find('a[href*="actress"]').first();
        // 旧模板 h2.ttl 只有文本、链接在行内其他单元格；h2 内无链接时回退到行内链接。
        const link = h2Link.length ? h2Link : $(tr).find('a[href*="actress"]').first();
        if (!link.length) return;
        const href = link.attr('href') || '';
        const idMatch = /actress(\d+)\.html/i.exec(href);
        if (!idMatch) return;
        const id = idMatch[1];
        if (seen.has(id)) return;
        const name = (h2Link.length ? link.text() : h2.text()).replace(/\s+/g, ' ').trim();
        if (!name) return;
        seen.add(id);

        const furis = $(tr).find('td.details p.furi').length
            ? $(tr).find('td.details p.furi')
            : $(tr).find('p.furi');
        const { kana, romaji } = parseFuriText(furis.eq(0).text());
        const extraNote = furis.eq(1).text().replace(/\s+/g, ' ').trim();

        candidates.push({
            id,
            name,
            kana,
            romaji,
            url: `${MINNANO_BASE}/actress${id}.html`,
            ...(extraNote ? { note: extraNote } : {}),
        });
    });

    let nextUrl: string | null = null;
    const pagination = $('div.pagination').first();
    if (pagination.length) {
        const nextLink = pagination.find('a').toArray().find((a) => {
            const txt = $(a).text().trim();
            return txt === '次へ' || $(a).attr('rel') === 'next';
        });
        if (nextLink) {
            const href = ($(nextLink).attr('href') || '').trim();
            if (href) {
                try {
                    nextUrl = new URL(href, currentUrl).toString();
                } catch {
                    nextUrl = null;
                }
            }
        }
    }

    return { candidates, nextUrl };
}

type MinnanaoSearchPageResultCompat = MinnanoSearchPageResult;

/** 用于匹配判等的显示名归一：去全部空白（含全角空格），仅 ASCII 字母转小写 */
export function normalizeMatchDisplay(raw: string): string {
    return (raw || '')
        .replace(/[\s\u3000]+/g, '')
        .replace(/[A-Z]/g, (c) => c.toLowerCase());
}

function isPureAscii(s: string): boolean {
    return /^[\x00-\x7F]+$/.test(s);
}

function isAsciiAlnum(ch: string | undefined): boolean {
    return Boolean(ch && /^[A-Za-z0-9]$/.test(ch));
}

/** 安全 `contains` 匹配：非纯 ASCII ≥3 码点；纯 ASCII ≥4 码点且不截断英文词边界 */
export function matchesContainsSafe(candidateDisplay: string, queryNorm: string): boolean {
    if (!queryNorm) return false;
    const codepointLen = [...queryNorm].length;
    if (isPureAscii(queryNorm)) {
        if (codepointLen < 4) return false;
        let from = 0;
        while (from <= candidateDisplay.length - queryNorm.length) {
            const idx = candidateDisplay.indexOf(queryNorm, from);
            if (idx < 0) return false;
            const before = idx > 0 ? candidateDisplay[idx - 1] : undefined;
            const after = idx + queryNorm.length < candidateDisplay.length
                ? candidateDisplay[idx + queryNorm.length]
                : undefined;
            if (!isAsciiAlnum(before) && !isAsciiAlnum(after)) {
                return true;
            }
            from = idx + 1;
        }
        return false;
    }
    if (codepointLen < 3) return false;
    return candidateDisplay.includes(queryNorm);
}

/** 对去重后的完整候选集执行「相等优先 → 安全包含 → 交人工」判定 */
export function selectCandidate(
    rawCandidates: readonly ActorProfileCandidate[],
    query: string,
    truncated = false,
): CandidateSelectionResult {
    const deduped: ActorProfileCandidate[] = [];
    const seen = new Set<string>();
    for (const c of rawCandidates) {
        if (!c?.id || seen.has(c.id)) continue;
        seen.add(c.id);
        deduped.push(c);
    }

    if (truncated) {
        return {
            kind: 'ambiguous',
            subtype: 'truncated',
            candidates: deduped,
            equal: [],
            contains: [],
        };
    }

    const qNorm = normalizeMatchDisplay(query.trim());
    if (!qNorm) {
        return {
            kind: 'not_found',
            subtype: 'empty_query',
            candidates: deduped,
            equal: [],
            contains: [],
        };
    }

    const equal = deduped.filter((c) => normalizeMatchDisplay(c.name) === qNorm);
    if (equal.length === 1) {
        return {
            kind: 'matched',
            matchedBy: 'equal',
            candidate: equal[0],
            candidates: deduped,
            equal,
            contains: [],
        };
    }
    if (equal.length >= 2) {
        return {
            kind: 'ambiguous',
            subtype: 'multiple_equal',
            candidates: deduped,
            equal,
            contains: [],
        };
    }

    const qLen = [...qNorm].length;
    const eligibleContains = isPureAscii(qNorm) ? qLen >= 4 : qLen >= 3;
    const contains = eligibleContains
        ? deduped.filter((c) => matchesContainsSafe(normalizeMatchDisplay(c.name), qNorm))
        : [];

    if (contains.length === 1) {
        return {
            kind: 'matched',
            matchedBy: 'contains',
            candidate: contains[0],
            candidates: deduped,
            equal: [],
            contains,
        };
    }
    if (contains.length >= 2) {
        return {
            kind: 'ambiguous',
            subtype: 'multiple_contains',
            candidates: deduped,
            equal: [],
            contains,
        };
    }

    if (deduped.length === 0) {
        return {
            kind: 'not_found',
            subtype: 'zero_candidates',
            candidates: deduped,
            equal: [],
            contains: [],
        };
    }

    const subtype: ActorProfileMatchSubtype = !eligibleContains &&
        deduped.some((c) => normalizeMatchDisplay(c.name).includes(qNorm))
        ? 'short_query'
        : 'no_name_match';

    return {
        kind: 'ambiguous',
        subtype,
        candidates: deduped,
        equal: [],
        contains: [],
    };
}

export function isPlaceholderValue(raw: string): boolean {
    const s = (raw || '').normalize('NFKC').replace(/\s+/g, '').trim();
    if (!s) return true;
    return PLACEHOLDER_RE.test(s);
}

function cleanValue(raw: string): string {
    const s = (raw || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
    if (!s || isPlaceholderValue(s)) return '';
    return s;
}

function looksLikeReading(inside: string): boolean {
    const norm = inside.normalize('NFKC').replace(/\s+/g, ' ').trim();
    if (!norm) return false;
    if (norm.includes('/')) {
        const parts = norm.split('/').map((p) => p.trim());
        const hasKana = /[\u3040-\u309F\u30A0-\u30FF]/.test(parts[0] || '');
        const hasLatin = /[A-Za-z]/.test(parts[1] || '');
        return hasKana || hasLatin;
    }
    return /^[\u3040-\u309F\u30A0-\u30FFー・\s]{2,}$/.test(norm);
}

/** 拆解 `名字（かな / Romaji）` 或 `名字 (かな / Romaji)`；非读音半角括号保留在名字内 */
export function splitAlias(raw: string): AliasReading[] {
    const trimmed = (raw || '').replace(/\s+/g, ' ').trim();
    if (!trimmed || isPlaceholderValue(trimmed)) return [];

    let name = trimmed;
    let inside = '';

    const fullM = /^(.*?)\s*（([^）]*)）\s*$/.exec(trimmed);
    if (fullM) {
        name = fullM[1].trim();
        inside = fullM[2].trim();
    } else {
        const halfM = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(trimmed);
        if (halfM && looksLikeReading(halfM[2])) {
            name = halfM[1].trim();
            inside = halfM[2].trim();
        }
    }

    if (!inside) {
        return [{ name: trimmed, kana: '', romaji: '' }];
    }

    const parts = inside.split(/[/／]/).map((p) => p.normalize('NFKC').replace(/\s+/g, ' ').trim());
    return [{
        name,
        kana: parts[0] && [...parts[0]].length >= 2 ? parts[0] : '',
        romaji: parts[1] && [...parts[1]].length >= 2 ? parts[1] : '',
    }];
}

export interface ParsedSizeFields {
    sizeRaw: string;
    heightCm: string;
    bustCm: string;
    waistCm: string;
    hipCm: string;
    cup: string;
    shoeSize: string;
}

/** 解析尺寸行：`sizeRaw` 保留页面原文（无数字/占位符判空），数值拆分走 NFKC */
export function parseSize(raw: string): ParsedSizeFields {
    const rawClean = (raw || '').replace(/\s+/g, ' ').trim();
    const nfkc = rawClean.normalize('NFKC');
    if (!rawClean || isPlaceholderValue(rawClean) || !/\d/.test(nfkc)) {
        return { sizeRaw: '', heightCm: '', bustCm: '', waistCm: '', hipCm: '', cup: '', shoeSize: '' };
    }

    const pick = (re: RegExp): string => {
        const m = re.exec(nfkc);
        return m ? m[1] : '';
    };

    const cupMatch = /([A-Za-z]{1,3})\s*カップ/.exec(nfkc) || /\(\s*([A-Za-z]{1,3})\s*\)/.exec(nfkc);

    return {
        sizeRaw: rawClean,
        heightCm: pick(/T\s*(\d{2,3})/i),
        bustCm: pick(/B\s*(\d{2,3})/i),
        waistCm: pick(/W\s*(\d{2,3})/i),
        hipCm: pick(/H\s*(\d{2,3})/i),
        cup: cupMatch ? cupMatch[1].toUpperCase() : '',
        shoeSize: pick(/S\s*(\d{2}(?:\.\d)?)/i),
    };
}

function parseReadingSpan(rawSpan: string): { kana: string; romaji: string } {
    const unwrapped = rawSpan.replace(/^\s*[（(]|[)）]\s*$/g, '').trim();
    if (!unwrapped) return { kana: '', romaji: '' };
    const idx = unwrapped.search(/[/／]/);
    if (idx < 0) return { kana: unwrapped.normalize('NFKC').replace(/\s+/g, ' ').trim(), romaji: '' };
    return {
        kana: unwrapped.slice(0, idx).normalize('NFKC').replace(/\s+/g, ' ').trim(),
        romaji: unwrapped.slice(idx + 1).normalize('NFKC').replace(/\s+/g, ' ').trim(),
    };
}

export function countFilledBioKeys(profile: Pick<MinnanoDetailProfile, BioKey>): number {
    let n = 0;
    for (const k of BIO_KEYS) {
        if ((profile[k] || '').trim()) n++;
    }
    return n;
}

export function assertMinnanoQuality(profile: MinnanoDetailProfile, url = ''): number {
    const filled = countFilledBioKeys(profile);
    if (filled < 2) {
        throw new QualityError('empty_parse', url);
    }
    return filled;
}

/**
 * 解析演员详情页：
 * - 优先从 `section#main-section.main-column.details > h1` 与其 `span` 子节点分离 `minnano_name` / `kana` / `romaji`；
 * - 键值表限定在 `div.act-profile table`（避免混入作品表）。
 */
export function parseDetailPage(html: string, aid: string, url = ''): MinnanoDetailProfile {
    if (!hasMinnanoDetailStructure(html)) {
        throw new ParseError('minnano-detail-structure-missing', url);
    }
    const $ = cheerio.load(html);

    let minnanoName = '';
    let kana = '';
    let romaji = '';

    const h1 = $('section#main-section.main-column.details > h1').first().length
        ? $('section#main-section.main-column.details > h1').first()
        : $('h1').first();

    if (h1.length) {
        const span = h1.find('span').first();
        if (span.length) {
            const parsedSpan = parseReadingSpan(span.text());
            kana = parsedSpan.kana;
            romaji = parsedSpan.romaji;
        }
        minnanoName = h1.clone().find('span').remove().end().text().replace(/\s+/g, ' ').trim();
    }

    if (!minnanoName || (!kana && !romaji)) {
        const h2 = $('div.act-profile table h2, table tr h2').first();
        if (h2.length) {
            const h2Text = h2.text().replace(/\s+/g, ' ').trim();
            const m = /^(.*?)\s*[（(]([^()（）/／]*[/／][^()（）]*)[)）]\s*$/.exec(h2Text);
            if (m) {
                if (!minnanoName) minnanoName = m[1].trim();
                if (!kana && !romaji) {
                    const parsed = parseReadingSpan(m[2]);
                    kana = parsed.kana;
                    romaji = parsed.romaji;
                }
            } else if (!minnanoName) {
                minnanoName = h2Text;
            }
        }
    }

    const kv = new Map<string, string[]>();
    const rows = $('div.act-profile table').length
        ? $('div.act-profile table tr')
        : $('table:not(.tbllist) tr');

    rows.each((_, tr) => {
        const sp = $(tr).find('span').first();
        const p = $(tr).find('p').first();
        if (!sp.length || !p.length) return;
        const key = sp.text().normalize('NFKC').replace(/\s+/g, '').trim();
        const val = p.text().replace(/\s+/g, ' ').trim();
        if (!key) return;
        const list = kv.get(key) ?? [];
        list.push(val);
        kv.set(key, list);
    });

    const oneRaw = (key: string): string => (kv.get(key)?.[0] ?? '').trim();
    const oneClean = (key: string): string => cleanValue(oneRaw(key));

    let birthday = '';
    const bdRaw = oneRaw('生年月日').normalize('NFKC');
    const bdMatch = /(\d{4})\s*[年./-]\s*(\d{1,2})\s*[月./-]\s*(\d{1,2})\s*日?/.exec(bdRaw);
    if (bdMatch) {
        const m = Number(bdMatch[2]);
        const d = Number(bdMatch[3]);
        if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
            birthday = `${bdMatch[1]}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        }
    }

    const bloodRaw = oneClean('血液型').replace(/型/g, '').trim();
    const bloodType = isPlaceholderValue(bloodRaw) ? '' : bloodRaw.toUpperCase();

    const activeYears = oneClean('AV出演期間');
    const debutMatch = /(\d{4})/.exec(activeYears);
    const debutYear = debutMatch ? debutMatch[1] : '';

    const size = parseSize(oneRaw('サイズ'));

    const aliases: string[] = [];
    const aliasReadings: AliasReading[] = [];
    const readingKeys = new Set<string>();
    const selfNorm = normalizeActorName(minnanoName);

    for (const rawAlias of kv.get('別名') ?? []) {
        for (const rd of splitAlias(rawAlias)) {
            const nm = rd.name.trim();
            if (!nm || [...nm].length < 2) continue;
            if (selfNorm && normalizeActorName(nm) === selfNorm) continue;
            const rk = `${nm}\u0001${rd.kana}\u0001${rd.romaji}`;
            if (!readingKeys.has(rk)) {
                readingKeys.add(rk);
                aliasReadings.push(rd);
            }
            for (const cand of [nm, rd.romaji]) {
                const trimmed = cand.trim();
                if ([...trimmed].length >= 2 && !aliases.includes(trimmed)) {
                    aliases.push(trimmed);
                }
            }
        }
    }

    const tags: string[] = [];
    $('.tagarea a').each((_, a) => {
        const t = $(a).text().normalize('NFKC').replace(/\s+/g, ' ').trim();
        if (t && !isPlaceholderValue(t) && !tags.includes(t)) {
            tags.push(t);
        }
    });

    return {
        minnano_id: aid,
        minnano_name: minnanoName,
        kana,
        romaji,
        birthday,
        bloodType,
        heightCm: size.heightCm,
        bustCm: size.bustCm,
        waistCm: size.waistCm,
        hipCm: size.hipCm,
        cup: size.cup,
        birthplace: oneClean('出身地'),
        debutYear,
        agency: oneClean('所属事務所'),
        hobby: oneClean('趣味・特技'),
        activeYears,
        sizeRaw: size.sizeRaw,
        shoeSize: size.shoeSize,
        aliases,
        aliasReadings,
        tags,
    };
}
