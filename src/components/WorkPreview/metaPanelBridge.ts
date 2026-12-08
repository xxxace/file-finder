/**
 * `WorkMetaPanel` 的事件桥 —— 详情浮层与放大浮层共用**这一份**映射。
 *
 * 判据：这两个浮层各包一层 `WorkMetaPanel`，把它的事件原样上抛给宿主。
 * 之前两边各写 10 条 `@xxx="(v) => emit('xxx', v)"`，连注释都是复制来的：
 * `WorkMetaPanel` 新增一个事件，必须改两处，漏一处不报错，只表现为
 * "一个浮层点得动、另一个点不动"。
 *
 * 现在：事件名清单在 `MetaPanelEmits` 一处，映射在 `metaPanelBindings` 一处；
 * 两个浮层模板只写 `v-bind="metaBindings"`。要加事件只改这个文件。
 *
 * ⚠️ 个别浮层对某个事件有前置动作（预览层"点演员先关掉自己"），用 `overrides` 覆盖，
 *    不要为了差异把整份映射复制一遍。
 *
 * ⚠️ `WorkGridCanvas` 那层也包着 `WorkMetaPanel`，但它的 5 个点击道具都带同一组前置动作
 *    （关详情 + 空值守卫），语义是"关掉这一层再上抛"，不是纯转发 ⇒ 走它自己的
 *    `forwardMetaClick`，不纳入这里。
 */
import type { WorkLocationRow } from '../../../shared/contracts';

/** `WorkMetaPanel` 对外事件的唯一清单（浮层对外契约直接复用它） */
export interface MetaPanelEmits {
    'open-actor': [string];
    'click-tag': [string];
    'click-studio': [string];
    'click-series': [string];
    'click-year': [string];
    'click-director': [string];
    'locate-in-files': [WorkLocationRow];
    'refresh-work': [];
    'edit-actors': [];
    'edit-meta': [];
}

type MetaEmit = <K extends keyof MetaPanelEmits>(event: K, ...args: MetaPanelEmits[K]) => void;

/** `WorkMetaPanel` 的监听器键名（Vue 把 `click-tag` 读作 `onClickTag`） */
export type MetaPanelBindings = {
    onOpenActor: (id: string) => void;
    onClickTag: (value: string) => void;
    onClickStudio: (value: string) => void;
    onClickSeries: (value: string) => void;
    onClickYear: (value: string) => void;
    onClickDirector: (value: string) => void;
    onLocateInFiles: (loc: WorkLocationRow) => void;
    onRefreshWork: () => void;
    onEditActors: () => void;
    onEditMeta: () => void;
};

export function metaPanelBindings(
    emit: MetaEmit,
    overrides?: Partial<MetaPanelBindings>,
): MetaPanelBindings {
    return {
        onOpenActor: (id) => emit('open-actor', id),
        onClickTag: (v) => emit('click-tag', v),
        onClickStudio: (v) => emit('click-studio', v),
        onClickSeries: (v) => emit('click-series', v),
        onClickYear: (v) => emit('click-year', v),
        onClickDirector: (v) => emit('click-director', v),
        onLocateInFiles: (loc) => emit('locate-in-files', loc),
        onRefreshWork: () => emit('refresh-work'),
        onEditActors: () => emit('edit-actors'),
        onEditMeta: () => emit('edit-meta'),
        ...overrides,
    };
}
