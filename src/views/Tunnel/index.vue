<template>
    <!--
      **界面**跟着主题走：空状态（面板 + 反色主按钮）、加载态（`n-spin`）、工具条（`--ff-media-bar-*`）。
      **3D 场景恒定暗房**（主人 2026-12-04 定：浅色与暗色一模一样），它不读任何主题令牌。
    -->
    <div class="tunnel-page">
        <!-- 加载中状态 -->
        <div v-if="loading" class="tunnel-loading">
            <n-spin />
            <div class="loading-text">正在汇聚全库已缓存封面…</div>
        </div>

        <!-- 封面空状态（结构与演员墙空状态同一套：面板 + 48px 圆底图标 + 标题/说明 + 28px 按钮） -->
        <div v-else-if="covers.length === 0" class="tunnel-empty">
            <div class="empty-card">
                <div class="empty-ico">
                    <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
                        <path fill="currentColor" d="M19 3H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm0 16H5V5h14v14zm-5-7l-3 3.72L9 13l-3 4h12l-4-5z" />
                    </svg>
                </div>
                <div class="empty-title">{{ selectedSerial ? '当前磁盘暂无已缓存的封面' : '暂无已缓存的封面' }}</div>
                <div class="empty-desc">
                    <template v-if="selectedSerial">
                        「{{ selectedDiskName }}」下还没有已缓存的作品封面，可切换回全部磁盘、改选其他磁盘，或前往「文件」扫描该磁盘目录。
                    </template>
                    <template v-else>
                        请先在「文件」中浏览移动硬盘或本地磁盘，扫描包含作品封面的目录。
                    </template>
                </div>
                <div class="empty-actions">
                    <template v-if="selectedSerial">
                        <button type="button" class="empty-btn empty-btn--ghost" @click="handleSerialChange('')">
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
                    <button type="button" class="empty-btn empty-btn--primary" @click="goHome">
                        前往文件浏览
                    </button>
                </div>
            </div>
        </div>

        <!-- 3D 封面漫游画廊主体（场景恒定暗房，不随主题变；跟着主题走的只有上面那两种状态） -->
        <AlbumCoverTunnel
            v-else
            :items="covers"
            :show-back="true"
            :disks="disks"
            :selected-serial="selectedSerial"
            @select="handleSelect"
            @navigate-dir="handleNavigateDir"
            @change-serial="handleSerialChange"
            @back="goHome"
        />
    </div>
</template>

<script setup lang="ts">
import { computed, ref, onMounted, onActivated, onDeactivated, onBeforeUnmount } from 'vue';
import { useRouter } from 'vue-router';
import { NSpin } from 'naive-ui';
import AlbumCoverTunnel from '@/components/AlbumCoverTunnel/AlbumCoverTunnel.vue';
import { dedupeCovers } from '@/components/AlbumCoverTunnel/types';
import type { TunnelCover } from '@/components/AlbumCoverTunnel/types';
import { formatDiskDisplay } from '@/utils';
import { API_BASE, getAction } from '@/utils/request';
import { assetUrl } from '@/utils/thumb';
import { openInFiles } from '@/views/FileFinder/target';
import { openCover } from '@/views/FileFinder/openCover';
import useNotify from '@/hooks/useNotify';
import { useDataStamp } from '@/utils/dataFresh';

const router = useRouter();
const notify = useNotify();

const loading = ref(true);
const covers = ref<TunnelCover[]>([]);
const disks = ref<Array<{ serial: string; name: string }>>([]);
const selectedSerial = ref('');
const selectedDiskName = computed(() => {
    const hit = disks.value.find(d => d.serial === selectedSerial.value);
    return hit ? hit.name : selectedSerial.value;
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
        const res = await getAction(`${API_BASE}/getDisks`);
        /**
         * ⚠️ 2026-11-15 修：这里原来读 `res.data?.disks`，而 `/getDisks` 的响应是
         * **平铺**的 `{ disks, duplicated, … }` —— 没有 `code`/`data` 包装（`sendJson`
         * 只做 `JSON.stringify(body)`，包不包由每个 controller 自己决定；`/getAllCovers`
         * 恰好包了）。条件恒假 ⇒ 页首的盘下拉**一直是空的**。
         * 判据只认 `Array.isArray(res?.disks)`：`assertOk` 已经保证非 200 会抛，不必再看 code。
         */
        if (Array.isArray(res?.disks)) {
            disks.value = res.disks.map((d: { serial: string; letter?: string; drive?: string; label?: string; name?: string; online?: boolean }) => ({
                serial: d.serial,
                name: formatDiskDisplay({
                    serial: d.serial,
                    drive: d.letter || d.drive,
                    label: d.label || d.name,
                    online: d.online !== false && !!(d.letter || d.drive),
                    offlinePrefix: '离线 · ',
                    offlineFallback: `${d.serial} (离线)`,
                }),
            }));
        }
    } catch {
        // ignore
    }
}

async function loadAllCovers(serial?: string) {
    const seq = ++loadSeq;
    loading.value = true;
    try {
        const url = `${API_BASE}/getAllCovers${serial ? `?serial=${encodeURIComponent(serial)}` : ''}`;
        const res = await getAction(url);
        if (seq !== loadSeq) return;
        if (res && res.code === 200 && Array.isArray(res.data?.items)) {
            const rawItems = res.data.items as Array<{
                id: string;
                name: string;
                dir: string;
                relPath?: string;
                key?: string;
                serial: string;
                sig: string;
                type: string;
                ext?: string;
                size?: number;
                files?: Array<{ name: string; size: number }>;
            }>;

            const list = rawItems.map((item) => ({
                id: item.id,
                title: item.name,
                sig: item.sig,
                src: assetUrl('thumb', `t-${item.sig}.enc`),
                previewSrc: item.sig ? assetUrl('preview', `p-${item.sig}.enc`) : undefined,
                raw: item,
            }));
            covers.value = shuffle(dedupeCovers(list));
        } else {
            covers.value = [];
        }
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

    // 定位目标目录：对应实际扫描收录并具备 NeDB 缓存的目录层级 (doc.relPath)。
    // 若封面属于收敛作品目录（如 Movies/Actor/ABC-123），其实际缓存所在目录是上一层父目录（Movies/Actor）。
    const relPath = raw.relPath !== undefined
        ? raw.relPath
        : (raw.dir && raw.dir.includes('/') ? raw.dir.substring(0, raw.dir.lastIndexOf('/')) : '');
    const targetPath = `#${raw.serial}${relPath ? `/${relPath}` : ''}`;

    // 该作品在网格里的唯一身份标识 keyOf(item) = `${item.dir}/${item.name}`
    const focusKey = raw.key || `${raw.dir || ''}/${raw.name}`;

    openInFiles({ kind: 'path', path: targetPath, focusKey });
    void router.push('/');
}

function goHome() {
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

onMounted(() => {
    void loadDisks();
    void loadAllCovers();
    // 首次加载拿到的就是当时最新的数据 ⇒ 游标对齐，避免切页回来白重拉一次
    loadedStamp = dataStamp.value;
});

onDeactivated(() => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(disposeIdle, IDLE_DISPOSE_MS);
});

onActivated(() => {
    if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
    }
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
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
});
</script>

<style scoped>
.tunnel-page {
    position: relative;
    width: 100%;
    height: 100%;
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

/* 与 `Actors/index.vue` 的 `.empty-card` 同一套：面板底 + 10px 圆角 + 发丝内描边 + 48px 圆底图标 */
.empty-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--ff-sp-2);
    width: 100%;
    max-width: 440px;
    padding: var(--ff-sp-6);
    border-radius: var(--ff-r-card);
    box-sizing: border-box;
    background: var(--ff-panel);
    box-shadow: inset 0 0 0 1px var(--ff-card-outline);
    text-align: center;
}

.empty-ico {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 48px;
    height: 48px;
    margin-bottom: var(--ff-sp-1);
    border-radius: 50%;
    background: var(--ff-raised);
    color: var(--ff-text-2);
}

.empty-title {
    font-size: var(--ff-fs-title);
    font-weight: 500;
    color: var(--ff-text-1);
}

.empty-desc {
    font-size: var(--ff-fs-meta);
    line-height: 1.6;
    color: var(--ff-text-2);
}

.empty-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: var(--ff-sp-2);
    margin-top: var(--ff-sp-1);
}

/* 按钮 = 全局那一套（`Overlay/overlay.css` 的 `.ffo-btn`）：28px 高 / 8px 圆角 / 主操作反色。
   ⚠️ 不引 `n-button`：它自带一套高度/圆角/内边距，混进"面板 + 480px 卡片"这套尺寸里会差 2px。 */
.empty-btn {
    height: var(--ff-h-ctl);
    padding: 0 12px;
    border: 1px solid transparent;
    border-radius: var(--ff-r-ctl);
    font-family: inherit;
    box-sizing: border-box;
    font-size: var(--ff-fs-body);
    line-height: 1;
    cursor: pointer;
    transition:
        background-color var(--ff-dur-hover) var(--ff-ease-move),
        border-color var(--ff-dur-hover) var(--ff-ease-move);
}

.empty-btn--primary {
    background: var(--ff-action);
    color: var(--ff-on-action);
}

.empty-btn--primary:hover {
    background: var(--ff-action-hover);
}

.empty-btn--primary:active {
    background: var(--ff-action-pressed);
}

.empty-btn--ghost {
    border-color: var(--ff-line-strong);
    background: transparent;
    color: var(--ff-text-1);
}

.empty-btn--ghost:hover {
    background: var(--ff-ctl-hover);
}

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

.empty-btn:focus-visible,
.empty-select:focus-visible {
    outline: 2px solid var(--ff-highlight);
    outline-offset: 2px;
}
</style>
