/**
 * 演员名的归一写法：去空白与标点、小写。
 *
 * ⚠️ 与 `electron/server/assistant/textNormalize.ts` 的 `normalizeActorName` **同口径**，
 *    改一处必须改两处。之所以不共享一份：主进程与渲染层是两个构建，把 Node 侧模块
 *    import 进渲染层会把整条依赖拖进去 —— 这是 2 行纯函数，复制比跨进程共享便宜。
 *
 * 用途：`三上 悠亜` 与 `三上悠亜` 应当被当成同一个写法（搜索、别名查重都要这个口径）。
 */
export function normalizeActorName(name: string): string {
    return name
        .replace(/[\s\u3000]+/g, '')
        .replace(/[·・.,，。!！?？~～\-—–_/\\()（）]/g, '')
        .toLowerCase();
}
