<template>
    <!--
      **界面**跟着主题走：空状态（面板 + 反色主按钮）、加载态（`n-spin`）。
      **3D 场景恒定暗房**（主人 2026-12-04 定：浅色与暗色一模一样）；舞台上的 HUD
      用 `--ff-tunnel-hud-*`（明暗互为反向的磨砂玻璃），不随界面主题翻浅。
    -->
    <div class="tunnel-page">
        <!-- 加载中状态 -->
        <div v-if="loading" class="tunnel-loading">
            <n-spin />
            <div class="loading-text">正在汇聚全库已缓存封面…</div>
        </div>

        <!-- 空态本体在 `components/EmptyState.vue`（与演员墙同一套）；这里只给图标与动作 -->
        <div v-else-if="covers.length === 0" class="tunnel-empty">
            <EmptyState
                class="empty-full"
                :title="selectedSerial ? '当前磁盘暂无已缓存的封面' : '暂无已缓存的封面'"
            >
                <template #icon>
                    <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
                        <path fill="currentColor" d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H5V5h14v14zm-5-7l-3 3.72L9 13l-3 4h12l-4-5z" />
                    </svg>
                </template>
                <template #desc>
                    <template v-if="selectedSerial">
                        「{{ selectedDiskName }}」下还没有已缓存的作品封面，可切换回全部磁盘、改选其他磁盘，或前往「文件」扫描该磁盘目录。
                    </template>
                    <template v-else>
                        请先在「文件」中浏览移动硬盘或本地磁盘，扫描包含作品封面的目录。
                    </template>
                </template>
                <template #actions>
                    <template v-if="selectedSerial">
                        <button type="button" class="ffo-btn ffo-btn--outline" @click="handleSerialChange('')">
                            返回全部磁盘
                        </button>
                        <select
                            v-if="disks.length > 1"
                            class="empty-select"
                            aria-label="切换磁盘"
                            :value="selectedSerial"
                            @change="handleSerialChange(($event.target as HTMLSelectElement).value)"
                        >
                            <option value="">全部磁盘</option>
                            <option v-for="d in disks" :key="d.serial" :value="d.serial">{{ d.name }}</option>
                        </select>
                    </template>
                    <button type="button" class="ffo-btn ffo-btn--primary" @click="goHome">
                        前往文件浏览
                    </button>
                </template>
            </EmptyState>
        </div>

        <!-- 3D 封面漫游画廊主体（场景恒定暗房，不随主题变；跟着主题走的只有上面那两种状态） -->
        <AlbumCoverTunnel
            v-else
            :items="covers"
            :show-back="false"
            :disks="disks"
            :selected-serial="selectedSerial"
            @select="handleSelect"
            @navigate-dir="handleNavigateDir"
            @change-serial="handleSerialChange"
        />
    </div>
</template>

<script setup lang="ts">
import { computed, ref, onMounted, onActivated, onDeactivated, onBeforeUnmount } from 'vue';
import { useRouter } from 'vue-router';
import { ipcRenderer } from 'electron';
import { NSpin } from 'naive-ui';
import AlbumCoverTunnel from '@/components/AlbumCoverTunnel/AlbumCoverTunnel.vue';
import EmptyState from '@/components/EmptyState.vue';
import { dedupeCovers } from '@/components/AlbumCoverTunnel/types';
import type { TunnelCover } from '@/components/AlbumCoverTunnel/types';
import { formatDiskDisplay } from '@/utils';
import { fetchAllCovers } from '@/api/covers';
import { fetchDisks } from '@/api/disks';
import { assetUrl } from '@/utils/thumb';
import { openInFiles } from '@/views/FileFinder/target';
import { coverLocateTarget, openCover } from '@/views/FileFinder/openCover';
import { useShellHeader } from '@/views/Shell/useShellHeader';
import { useGlobalHistory } from '@/views/Shell/useGlobalHistory';
import useNotify from '@/hooks/useNotify';
import { useDataStamp } from '@/utils/dataFresh';

const router = useRouter();
const notify = useNotify();

const { registerHeader } = useShellHeader();
const globalHistory = useGlobalHistory();

const loading = ref(true);
const covers = ref<TunnelCover[]>([]);
const disks = ref<Array<{ serial: string; name: string }>>([]);
const selectedSerial = ref('');
const selectedDiskName = computed(() => {
    const hit = disks.value.find(d => d.serial === selectedSerial.value);
    return hit ? hit.name : selectedSerial.value;
});

registerHeader('tunnel', {
    title: '3D 漫游',
    subtitle: computed(() => loading.value
        ? '正在汇聚全库已缓存封面…'
        : `${selectedSerial.value ? selectedDiskName.value : '全部磁盘'} · ${covers.value.length} 张封面`),
    onRefresh: () => {
        void loadDisks();
        void loadAllCovers(selectedSerial.value || undefined);
    },
    refreshing: loading,
});

/**
 * 离开本页多久后把 3D 引擎**连同封面数据一起注销**。
 *
 * ⚠️ 为什么在父页做而不是去改组件：外壳用 KeepAlive，切页不会触发子组件的
 *    `onBeforeUnmount`，而那条路径里的 `controller.destroy()` 本来就已经把
 *    纹理/几何/材质 dispose + `renderer.forceContextLoss()` 做得干干净净。
 *    这里清空 `covers` ⇒ 模板走 `v-if` 的另一支 ⇒ 子组件真正卸载 ⇒ 复用那条销毁路径。
 *    顺带把封面数组也还回去，不用再发明第二套销毁接口。
 * ⚠️ 回来时重新加载（会看到"正在汇聚封面"），这是"2 分钟内回来秒开、超过就彻底还内存"的取舍。
 */
const IDLE_DISPOSE_MS = 2 * 60 * 1000;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let disposed = false;
/** 在途请求序号：注销后必须作废旧请求，否则它晚一步回来会把 covers 填回去、在后台偷偷重建 WebGL */
let loadSeq = 0;

/** 数据版本信号：导入/还原后 +1，见 `utils/dataFresh.ts` */
const dataStamp = useDataStamp();
/** 我这份 covers 是在哪个版本下加载的 */
let loadedStamp = dataStamp.value;

function shuffle<T>(arr: T[]): T[] {
    const res = [...arr];
    for (let i = res.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [res[i], res[j]] = [res[j], res[i]];
    }
    return res;
}

async function loadDisks() {
    try {
        // 响应形状（平铺的 `{disks,…}`）与两套历史字段名（letter/drive、name/label）
        // 都在 `@/api/disks` 里归一 —— 这里只看 DiskRow。
        const { disks: rows } = await fetchDisks();
        disks.value = rows.map((d) => ({
            serial: d.serial,
            name: formatDiskDisplay({
                serial: d.serial,
                drive: d.drive,
                label: d.label,
                online: d.online && !!d.drive,
                offlinePrefix: '离线 · ',
                offlineFallback: `${d.serial} (离线)`,
            }),
        }));
    } catch {
        // 取不到就当没有盘：页首下拉空着，封面照旧按「全部」列
    }
}

async function loadAllCovers(serial?: string) {
    const seq = ++loadSeq;
    loading.value = true;
    try {
        const res = await fetchAllCovers(serial);
        if (seq !== loadSeq) return;
        const rawItems = res.items;
        const list = rawItems.map((item) => ({
            id: item.id,
            title: item.name,
            sig: item.sig,
            src: assetUrl('thumb', `t-${item.sig}.enc`),
            previewSrc: item.sig ? assetUrl('preview', `p-${item.sig}.enc`) : undefined,
            raw: item,
        }));
        covers.value = shuffle(dedupeCovers(list));
    } catch (e) {
        if (seq !== loadSeq) return;
        console.error('[TunnelPage] Failed to load covers:', e);
        notify('error', '获取全库封面失败', String(e));
        covers.value = [];
    } finally {
        if (seq === loadSeq) loading.value = false;
    }
}

function handleSerialChange(serial: string) {
    selectedSerial.value = serial;
    void loadAllCovers(serial);
}

async function handleSelect(cover: TunnelCover) {
    const raw = cover.raw;
    if (!raw) return;

    // 「挑视频 → 拼锚点 → 解析 → 交给系统」已经收进 `openCover`（抽卡页共用同一份）。
    // 这里只负责把三种结果翻成人话，文案与抽取前逐字一致。
    const result = await openCover(raw);
    if (result.ok) return;

    if (result.reason === 'offline') {
        notify('warning', '磁盘未在线', `文件所在磁盘（序列号 ${result.serial}）当前未连接。`);
    } else if (result.stage === 'open') {
        notify('error', '打开失败', result.message);
    } else {
        notify('error', '打开出错', result.message);
    }
}

function handleNavigateDir(cover: TunnelCover) {
    const raw = cover.raw;
    if (!raw) return;

    const { path: targetPath, focusKey } = coverLocateTarget(raw);
    openInFiles({ kind: 'path', path: targetPath, focusKey, fromRoute: 'tunnel' });
    void router.push('/');
}

/** 空态跳转「文件」页浏览（建立跨页返回边，可用顶栏后退返回 3D 漫游） */
function goHome() {
    globalHistory.pushRailPortal('tunnel', 'files');
    void router.push('/');
}

/** 注销：作废旧请求 + 清数据 ⇒ 子组件卸载 ⇒ 它自己的 `onBeforeUnmount` 释放 WebGL 与显存 */
function disposeIdle() {
    idleTimer = null;
    disposed = true;
    loadSeq++;              // 在途的 loadAllCovers 不许晚一步把数据写回来（那会在后台偷偷重建引擎）
    covers.value = [];
    loading.value = true;   // 回来时先显示"正在汇聚"，不闪那张空状态卡
}

/** 插拔盘：页首盘下拉的「离线 · 」前缀来自本页 `disks` 快照，只在前台时刷新 */
let pageActive = false;
const onDisksChangedIpc = () => {
    if (pageActive) void loadDisks();
};

onMounted(() => {
    pageActive = true;
    ipcRenderer.on('ff-disks-changed', onDisksChangedIpc);
    void loadDisks();
    void loadAllCovers();
    // 首次加载拿到的就是当时最新的数据 ⇒ 游标对齐，避免切页回来白重拉一次
    loadedStamp = dataStamp.value;
    globalHistory.markShown('tunnel');
});

onDeactivated(() => {
    pageActive = false;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(disposeIdle, IDLE_DISPOSE_MS);
});

onActivated(() => {
    pageActive = true;
    if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
    }
    globalHistory.markShown('tunnel');
    /**
     * 导入 / 还原 / 合并把缓存整体换过 ⇒ **不管有没有被回收都要重拉**。
     * 原来只在 `disposed` 时重拉，于是"导入完切过来看"还是旧封面，得关掉应用再开
     * （2026-12-04 报的问题）。判据是版本号变了，不是"隔了多久"。
     */
    if (dataStamp.value !== loadedStamp) {
        loadedStamp = dataStamp.value;
        disposed = false;
        void loadDisks();
        void loadAllCovers(selectedSerial.value || undefined);
        return;
    }
    // 首次进入也会触发 onActivated：那时 disposed=false，不会重复拉一次数据
    if (disposed) {
        disposed = false;
        void loadAllCovers(selectedSerial.value || undefined);
    }
});

onBeforeUnmount(() => {
    ipcRenderer.off('ff-disks-changed', onDisksChangedIpc);
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
});
</script>

<style scoped>
.tunnel-page {
    position: relative;
    flex: 1 1 auto;
    min-height: 0;
    width: 100%;
    overflow: hidden;
    background: var(--ff-canvas);
}

/* ── 加载中（`n-spin` = 全站同一份加载态，颜色跟主操作走，两套主题都看得见） ── */
.tunnel-loading {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 100%;
    gap: var(--ff-sp-3);
    background: var(--ff-canvas);
}

.loading-text {
    font-size: var(--ff-fs-body);
    color: var(--ff-text-2);
}

.tunnel-empty {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 100%;
    background: var(--ff-canvas);
}

/* 空态卡本体在 `components/EmptyState.vue`；这里只管"在这一页多宽"（图标/按钮样式仍归本页） */
.empty-full {
    width: 100%;
    max-width: var(--ff-w-empty);
}

/* 动作按钮一律 `.ffo-btn`（`Overlay/overlay.css` 全局那一套）：28px 高 / 8px 圆角 / 主操作反色。
   本页只补一条：下拉（`.empty-select`）—— 它没有全局对应件。 */

.empty-select {
    height: var(--ff-h-ctl);
    padding: 0 8px;
    border: 1px solid var(--ff-line-strong);
    border-radius: var(--ff-r-ctl);
    background: var(--ff-field);
    box-sizing: border-box;
    color: var(--ff-text-1);
    font-family: inherit;
    font-size: var(--ff-fs-meta);
    cursor: pointer;
}

.empty-select:hover {
    background: var(--ff-raised-hover);
}

.empty-select:focus-visible {
    outline: 2px solid var(--ff-focus-ring);
    outline-offset: 2px;
}
</style>
