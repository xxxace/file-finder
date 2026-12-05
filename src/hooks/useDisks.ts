/**
 * 盘列表的页面级状态（取数 + loading + 可选"插拔后自动重取"）。
 *
 * 底层取数在 `@/api/disks`（唯一知道 `/getDisks` 响应形状的地方）；这里只负责
 * "一个页面怎么用这份数据"：
 *   - 挂载即取一次（`autoLoad`，默认开）
 *   - 请求序号保证连点只认最后一次
 *   - `reloadOnIpc` 给了就在 `ff-disks-changed` 时重取（**不碰盘**：主进程刚刷过盘表）
 *
 * ⚠️ 每个页面各持一份实例，**不做全局单例**：盘列表是"当前页面的视图数据"，
 * 共享一份反而会把"缓存页点刷新"变成"所有页一起重排"。
 */
import { onMounted, onUnmounted, ref, type Ref } from 'vue';
import { ipcRenderer } from 'electron';
import { fetchDisks, type DiskRow, type DiskStats } from '@/api/disks';

export interface UseDisksOptions {
    /** 挂载后自动取一次。默认 true */
    autoLoad?: boolean;
    /**
     * 插拔盘（`ff-disks-changed`）时是否重取。返回 false 就不取 ——
     * 后台页为一次看不见的刷新花一次请求没有意义。
     */
    reloadOnIpc?: () => boolean;
    /** 取数失败的处理；不给就只留在 `error` 里（调用方自己决定要不要弹） */
    onError?: (err: unknown) => void;
}

export interface UseDisksReturn {
    disks: Ref<DiskRow[]>;
    duplicated: Ref<string[]>;
    stats: Ref<DiskStats | null>;
    loading: Ref<boolean>;
    error: Ref<unknown>;
    /** `refresh = true` 才让服务端真去重探盘符（26 次 stat） */
    reload: (refresh?: boolean) => Promise<void>;
}

export function useDisks(options: UseDisksOptions = {}): UseDisksReturn {
    const { autoLoad = true, reloadOnIpc, onError } = options;

    const disks = ref<DiskRow[]>([]) as Ref<DiskRow[]>;
    const duplicated = ref<string[]>([]) as Ref<string[]>;
    const stats = ref<DiskStats | null>(null) as Ref<DiskStats | null>;
    const loading = ref(false);
    const error = ref<unknown>(null);

    /** 连点 / 与 IPC 撞车时只认最后一次 */
    let seq = 0;

    const reload = async (refresh = false): Promise<void> => {
        const my = ++seq;
        loading.value = true;
        try {
            const data = await fetchDisks(refresh);
            if (my !== seq) return;
            disks.value = data.disks;
            duplicated.value = data.duplicated;
            stats.value = data.stats;
            error.value = null;
        } catch (err) {
            if (my === seq) error.value = err;
            onError?.(err);
        } finally {
            if (my === seq) loading.value = false;
        }
    };

    if (reloadOnIpc) {
        const handler = () => {
            if (reloadOnIpc()) void reload();
        };
        onMounted(() => ipcRenderer.on('ff-disks-changed', handler));
        onUnmounted(() => ipcRenderer.off('ff-disks-changed', handler));
    }

    if (autoLoad) onMounted(() => void reload());

    return { disks, duplicated, stats, loading, error, reload };
}
