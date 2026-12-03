/**
 * 资料编辑弹窗的**唯一尺寸规格**（合并 / 本片演员 / 作品资料）。
 *
 * 为什么单独抽一份：2026-12-02 主人反馈"两个弹窗风格不一致、一个又大又矮"——
 * 根因不是谁写错了，而是**几何量各写各的**（一个 480 一个 460，一个 14px 标题一个 naive 默认 18px）。
 * 只写数字还不够，行/脸/列表的样式在 `actorModal.less`，那一份也必须共用。
 */
export const META_MODAL_WIDTH = 480;
/** 演员资料表单有两列字段与性别分段，比单列检索弹窗略宽一档 */
export const ACTOR_EDIT_MODAL_WIDTH = 560;

/** naive `n-modal` 的 preset="card" 三件套：只给 header/title/content，不改别的 */
export const META_MODAL_CHROME = {
    headerStyle: { padding: '14px 16px 0' },
    titleStyle: { fontSize: '14px', fontWeight: '500' },
    contentStyle: { padding: '10px 16px 14px' },
} as const;
