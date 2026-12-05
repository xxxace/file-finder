import { ref } from 'vue';

/**
 * 「服务端数据被整体换过了」的共享信号。
 *
 * 为什么必须有它：导入 / 还原 / 合并是唯一会**整体替换**缓存与资料库的操作，
 * 而外壳用 `<KeepAlive>` 包着所有页面 ⇒ 切页不会重新挂载；每个页面又都在内存里存着一份
 * 数据快照（3D 漫游的 covers、拆卡包的池子、收藏夹索引…）。没有这道信号，
 * 用户只能"关掉应用再开"才看得到新数据 —— 这就是 2026-12-04 报的那个现象。
 *
 * 用法（页面里四行）：
 * ```ts
 * const stamp = useDataStamp();
 * let loadedStamp = stamp.value;
 * onMounted(() => { ...首次加载...; loadedStamp = stamp.value; });
 * onActivated(() => {
 *     if (stamp.value === loadedStamp) return;
 *     loadedStamp = stamp.value;
 *     ...重新加载...
 * });
 * ```
 *
 * ⚠️ 判据是「版本号变了」，不是「页面被激活」：只按激活次数判断会让每次切页都重拉一遍
 *    （`/getAllCovers` 要解 232 个缓存文档），那是纯浪费。版本号只有导入真的成功才 +1。
 * ⚠️ 新页面要跟着刷新时，只要加这四行 —— 不要在各自页面里再监听别的通道（会变成第二套真相）。
 */
const stampRef = ref(0);

/** 服务端数据被整体替换过时调用（导入 / 还原 / 合并成功后） */
export function markDataChanged(): void {
    stampRef.value += 1;
}

/** 数据版本号（只读使用；页面自己记一份"我加载时的版本"来比对） */
export function useDataStamp() {
    return stampRef;
}
