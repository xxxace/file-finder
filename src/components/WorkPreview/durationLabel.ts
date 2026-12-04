/**
 * 时长显示的唯一出口。
 *
 * 同一个 `works.duration` 字段有三种来路（2026-12-04 实测库内 1016 部）：
 *   javdb「150 分鍾」· javbus「120 minute(s)」· 主人手填「29」。
 * 原样渲染 ⇒ 资料卡上中英繁混排，手填的连单位都没有（主人 12-04 报"只显示 29"）。
 *
 * 只认「数字 + 已知单位」这一种形态，其余**原样返回** —— 认不出写法的不猜（如「2時間」）。
 * ⚠️ 编辑弹窗的初值也走这里：快照与比较必须共用同一口径，否则"打开没改"会被判成改过。
 */
const NUMBER_WITH_UNIT =
    /^\s*(\d+(?:\.\d+)?)\s*(?:分(?:钟|鍾|鐘)?|min(?:ute)?s?(?:\(s\))?|m)?\s*$/i;

export function durationLabel(raw?: string | null): string {
    const s = (raw ?? '').trim();
    if (!s) return '';
    const m = s.match(NUMBER_WITH_UNIT);
    return m ? `${m[1]} 分钟` : s;
}
