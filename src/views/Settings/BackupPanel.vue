<template>
    <!-- ⚠️ 2026-11-09 重设计（主人："感觉都是文本"）：
         对齐 1Password / Telegram / Bitwarden 的备份动作范式——
         每动作一整行（图标+动词+后果说明在第二行），整行可点，危险动作红色标题，
         ≤5 个动作不折叠（折叠是"高级区"的工种，原来折叠还让标题出现了两次）。
         逻辑与文案（后果说明）一字未动；对外接口仍是 `migrated` 事件。 -->
    <div class="mi-list" role="group" aria-label="备份与迁移">
        <button type="button" class="mi-row" :disabled="anyBusy" @click="handleBackupToFile">
            <span class="mi-icon" aria-hidden="true">
                <n-spin v-if="backupLoading" :size="14" />
                <n-icon v-else :size="16" :component="ArchiveOutline" />
            </span>
            <span class="mi-text">
                <span class="mi-title">备份到一个文件…</span>
                <span class="mi-desc">导出紧凑 .ffbak 单文件（自动剔除孤儿图；关闭下方开关可导出仅含缩略图的轻量包）</span>
            </span>
        </button>

        <div class="mi-opt-row">
            <span class="mi-opt-label">备份时包含预览大图</span>
            <n-switch v-model:value="includePreviews" size="small" aria-label="备份时包含预览大图"
                :disabled="anyBusy" />
        </div>

        <div class="mi-opt-row">
            <span class="mi-opt-label">备份时包含抓取档案（作品 / 演员原始资料）</span>
            <n-switch v-model:value="includeScrapeArchives" size="small" aria-label="备份时包含抓取档案"
                :disabled="anyBusy" />
        </div>

        <button type="button" class="mi-row mi-row-danger" :disabled="anyBusy" @click="handleRestoreFromFile">
            <span class="mi-icon" aria-hidden="true">
                <n-spin v-if="restoreLoading" :size="14" />
                <n-icon v-else :size="16" :component="CloudDownloadOutline" />
            </span>
            <span class="mi-text">
                <span class="mi-title">从文件还原…</span>
                <span class="mi-desc">缓存整份替换；收藏夹只增不删</span>
            </span>
        </button>

        <button type="button" class="mi-row" :disabled="anyBusy" @click="handleMergeCache">
            <span class="mi-icon" aria-hidden="true">
                <n-spin v-if="bulkLoading" :size="14" />
                <n-icon v-else :size="16" :component="GitMergeOutline" />
            </span>
            <span class="mi-text">
                <span class="mi-title">合并缓存…</span>
                <span class="mi-desc">只增不删（新增 / 覆盖 / 跳过 会报给你）</span>
            </span>
        </button>

        <button type="button" class="mi-row" @click="openDataDir">
            <span class="mi-icon" aria-hidden="true">
                <n-icon :size="16" :component="FolderOpenOutline" />
            </span>
            <span class="mi-text">
                <span class="mi-title">打开存放文件夹</span>
                <span class="mi-desc">只打开文件夹、不动任何数据（缓存库、图片和备份都在这儿）</span>
            </span>
        </button>
    </div>

    <!-- 导入进度：导入期间盖住整屏、不许误触（还原是整份替换缓存，中途再点一次会打架）。
         z-index 明确压过 naive 的 dialog（默认 2000）—— 确认框虽然已经关掉，
         但保险起见别让它再有翻上来的机会。 -->
    <n-modal
        :show="showProgress"
        :mask-closable="false"
        :close-on-esc="false"
        :z-index="4000"
        transform-origin="center"
    >
        <n-card size="small" :bordered="false" class="ip-card">
            <div class="ip-title">{{ progressTitle }}</div>
            <n-progress type="line" :percentage="progressPct" :show-indicator="false" :height="4" />
            <div class="ip-detail">{{ progressDetail }}</div>
        </n-card>
    </n-modal>
</template>

<script setup lang="ts">
/**
 * 备份与迁移面板（自 Cache/index.vue 原样搬出，2026-11-08）。
 *
 * 依赖自持：notify / dialog / ipc 选路径都是全局能力，不依赖宿主页面的任何状态；
 * 唯一的对外接口是 `migrated` 事件 —— 还原/合并动了库内容之后宿主需要重取列表
 * （原页面的做法是直接调宿主那份"重取列表"，抽离后改成事件，宿主自己决定刷什么）。
 * 宿主的整页 spin 不再被这些动作点亮：按钮自己的 loading 转圈已经足够表达"在做"，
 * 且防止了「转着圈还能再点一次」。
 */
import { computed, onBeforeUnmount, ref } from 'vue';
import { ipcRenderer } from 'electron';
import { NIcon, NCard, NModal, NProgress, NSpin, NSwitch } from 'naive-ui';
import { ArchiveOutline, CloudDownloadOutline, FolderOpenOutline, GitMergeOutline } from '@vicons/ionicons5';
import useNotify from '@/hooks/useNotify';
import useConfirm from '@/hooks/useConfirm';
import { refreshIndex } from '@/views/FileFinder/playlist';
import { backupToFile, fetchImportProgress, mergeCacheFromFile, restoreFromFile } from '@/api/system';
import type { AuxiliaryMergeError } from '@/api/system';
import { markDataChanged } from '@/utils/dataFresh';

const AUX_PART_LABEL: Record<AuxiliaryMergeError['part'], string> = {
    disks: '盘注册表',
    playlists: '收藏夹',
    hits: '命中记录',
    siteRules: '站点规则',
};
/** 附属数据部分并入失败时的提示正文：逐块列出真实失败原因，不把失败装成 0 计数 */
function auxWarningText(errors: AuxiliaryMergeError[] | undefined, libraryError?: string): string {
    const lines = (errors ?? []).map(e => `${AUX_PART_LABEL[e.part] ?? e.part}：${e.message}`);
    if (libraryError) lines.push(`领域库：${libraryError}`);
    return lines.join('；');
}

const emit = defineEmits<{ migrated: [] }>();

const notify = useNotify();
const dialog = useConfirm();

const backupLoading = ref(false);
const bulkLoading = ref(false);
const includePreviews = ref(true);
const includeScrapeArchives = ref(true);
/** 还原/合并期间的本地忙碌位（原来点亮宿主页的整页 spin，抽离后自己管自己） */
const busy = ref(false);
const restoreLoading = computed(() => busy.value && !bulkLoading.value);
/** 导出/还原/合并三者互斥：长导出期间禁止并发触发还原或合并 */
const anyBusy = computed(() => backupLoading.value || busy.value || bulkLoading.value);

/**
 * 导入进度。
 *
 * 为什么要它：一份全量包有几千张图，逐帧写进 bin 要几十秒。原来界面上只有按钮里一个小转圈，
 * 用户分不清"在干活"和"卡死了"。进度来自服务端 `/importProgress`，**是真数字不是假动画**。
 */
interface ImportProgress {
    active: boolean;
    phase: string;
    done: number;
    total: number;
    message?: string;
}
const importProgress = ref<ImportProgress | null>(null);
const showProgress = computed(() => importProgress.value?.active === true);

const PHASE_LABEL: Record<string, string> = {
    reading: '正在校验备份包',
    cache: '正在替换扫描缓存',
    images: '正在导入封面',
    library: '正在并入作品与演员资料',
};

const progressTitle = computed(() => {
    const phase = importProgress.value?.phase ?? '';
    return PHASE_LABEL[phase] ?? '正在导入';
});

const progressDetail = computed(() => {
    const p = importProgress.value;
    if (!p) return '';
    if (p.phase === 'images' && p.total) return `${p.done} / ${p.total} 张`;
    if (p.phase === 'cache' && p.total) return `${p.total} 个目录`;
    return '完成后会自动继续下一步';
});

const progressPct = computed(() => {
    const p = importProgress.value;
    if (!p) return 0;
    if (p.phase === 'library') return 100;
    if (!p.total) return 0;
    // 留 1% 给最后一步，避免进度条先跑满再干等
    return Math.min(99, Math.round((p.done / p.total) * 100));
});

let pollTimer: number | null = null;

const stopPolling = () => {
    if (pollTimer !== null) {
        window.clearInterval(pollTimer);
        pollTimer = null;
    }
};

const pollProgress = async () => {
    try {
        const res = await fetchImportProgress();
        if (res?.progress) importProgress.value = res.progress;
    } catch {
        // 轮询失败不该打断导入本身；下一拍再试
    }
};

const startPolling = () => {
    stopPolling();
    void pollProgress();
    pollTimer = window.setInterval(() => void pollProgress(), 300);
};

// 面板被 KeepAlive 缓存：卸载也停掉 300ms 轮询（导入本身在主进程继续跑）
onBeforeUnmount(stopPolling);

/** 主进程两个「选路径」通道的返回约定（见 electron/main/index.ts） */
type PickResult = { canceled: boolean; filePath: string };

const pickPath = async (channel: 'pickCacheSavePath' | 'pickCacheOpenPath') => {
    const res = await ipcRenderer.invoke(channel) as PickResult;
    return res?.canceled ? '' : (res?.filePath || '');
}

/**
 * 「备份到一个文件…」—— 打包在服务端做，这里只挑路径 + 报结果。
 * 2026-10-04 起导出的是**一个 zip 包**（库 + 图片），资源管理器双击就能打开看里面有什么。
 *
 * 为什么复制不放这里：主进程碰不到 nedb 那个模块的状态，硬在这儿复制
 * 等于把"库在哪"再抄一份出来。分工与 `openDirectory` 一致：**需要系统能力的
 * 那一步进主进程，数据本身的操作留服务端**。
 */
const handleBackupToFile = async () => {
    if (anyBusy.value) return;
    const file = await pickPath('pickCacheSavePath');
    if (!file) return;

    // n-button 的 `loading` 自带禁用 ⇒ 不用另写 `:disabled`，也就不会出现「转着圈还能再点一次」
    backupLoading.value = true;
    try {
        const res = await backupToFile(file, includePreviews.value, includeScrapeArchives.value);
        // 附属数据容错时包里会缺东西 ⇒ 必须说出来，不能只报"已备份"（否则用户以为完整）
        const warnings = res?.manifest?.warnings ?? [];
        if (warnings.length) {
            notify('warning', '已备份，但不完整', warnings.join('；'));
        } else {
            notify('success', '成功', `已备份到 ${file}`);
        }
    } catch (err) {
        notify('error', '错误', `备份失败：${err}`);
    } finally {
        backupLoading.value = false;
    }
}

/**
 * 「从文件还原…」—— **整份顶掉**当前缓存，和「合并」是两件事。
 * （合并只增不删，所以它不弹确认；这一条是唯一会让记录消失的，必须问。）
 *
 * ⚠️ 顺序：**先选文件，再确认**。反过来的话，用户在文件选择器里点了取消，
 *    确认框已经没了、什么也没发生 —— 看起来就像"点了没反应"（2026-12-04 反馈）。
 *
 * ⚠️ 确认框**不能等导入结束**（那正是上一版被压住的原因）：
 *    把导入的 Promise 交给 `onPositiveClick` 会让 naive 一直把确认框压在最上层，
 *    我们自己的进度遮罩就被它盖住了。这里点确认 = 放行并关框，进度交给遮罩表达。
 *
 * 文案的语气在这一版改过 —— 原来写的是"现在这些记录会不见"，那是**数据安全**的语言，
 * 会让人以为要丢东西。但缓存是**可重建的派生物**：丢了重扫一遍就回来了。
 * 所以真正的代价不是"丢数据"，是**你花在读移动硬盘上的时间**。
 */
const handleRestoreFromFile = async () => {
    if (anyBusy.value) return;
    const file = await pickPath('pickCacheOpenPath');
    if (!file) return;

    const confirmText = `这份备份会整体替换当前缓存库：${file}`
        + '。替换后，本机独有的目录记录要重新读一遍移动硬盘才能回来。'
        + '还原前会自动留一份快照（数据目录里的 cache-before-restore.sqlite），还原后立即生效、不用重启。'
        + '备份包里的图片、作品与演员资料（含类型归一、移出演员墙标记、抓取档案）、收藏夹、刮削命中记录与站点规则会增量并入（只补不删）。';

    dialog.warning({
        title: '从文件还原',
        content: confirmText,
        positiveText: '开始还原',
        negativeText: '取消',
        maskClosable: false,
        onPositiveClick() {
            void onRestoreFromFile(file);
        }
    })
}

const onRestoreFromFile = async (file: string) => {

    busy.value = true;
    let ok = false;
    let merged = '';
    let libraryError = '';
    let auxErrors: AuxiliaryMergeError[] = [];
    // 立刻把遮罩立起来：等第一个轮询回来（约 300ms）才显示，用户会以为"点了没反应"
    importProgress.value = { active: true, phase: 'reading', done: 0, total: 0 };
    startPolling();
    try {
        const r = await restoreFromFile(file);
        const parts: string[] = [];
        if (r?.library) {
            const archTip = r.library.scrapeArchives ? ` / ${r.library.scrapeArchives} 条抓取档案` : '';
            parts.push(`并入 ${r.library.works} 部作品 / ${r.library.actors} 个演员${archTip}`);
        }
        if (r?.playlists || r?.playlistItems) {
            parts.push(`并入 ${r.playlists ?? 0} 个收藏夹 / ${r.playlistItems ?? 0} 个条目`);
        }
        if (r?.siteRules) {
            parts.push(`并入 ${r.siteRules} 条站点规则`);
        }
        merged = parts.length ? `；${parts.join('，')}` : '';
        libraryError = r?.libraryError ?? '';
        auxErrors = r?.auxiliaryErrors ?? [];
        ok = true;
    } catch (err) {
        // 服务端在还原失败时已经尽力回滚过了，错误文案里会写明"已回滚"还是"回滚也失败"
        notify('error', '还原失败', `${err}`)
    } finally {
        stopPolling();
        importProgress.value = null;
        busy.value = false;
    }

    if (!ok) return;
    // 缓存与资料都换了 ⇒ 所有在内存里存着快照的页面（3D 漫游 / 拆卡包 / …）必须作废旧数据
    markDataChanged();
    if (libraryError || auxErrors.length) {
        // 缓存已还原是事实，但附属数据有失败块就不能报"已还原"全成功
        notify(
            'warning',
            libraryError && !auxErrors.length ? '缓存已还原，资料库未并入' : '缓存已还原，部分附属数据未并入',
            auxWarningText(auxErrors, libraryError),
        )
    } else {
        notify('success', '已还原', `缓存已整份替换${merged}`)
    }
    // 还原换的是库内容，没换"插着哪些盘" ⇒ 宿主重取列表时**不重探盘符**。
    // 收藏夹也可能被并进来了 ⇒ 重取索引（星标 / 货架的数字都读它）
    void refreshIndex().catch(() => undefined);
    emit('migrated');
}

/**
 * 「合并缓存…」—— 两边都留，按主键并起来。
 * 不做二次确认：它只增不删（同主键冲突时取 `create_at` 新的），没有可撤销性可言。
 */
const handleMergeCache = async () => {
    if (anyBusy.value) return;
    const file = await pickPath('pickCacheOpenPath');
    if (!file) return;

    busy.value = true;
    bulkLoading.value = true;
    let result: {
        added: number; replaced: number; skipped: number; siteRules?: number;
        library?: { works: number; actors: number; scrapeArchives?: number };
        libraryError?: string;
        auxiliaryErrors?: AuxiliaryMergeError[];
    } | null = null;
    importProgress.value = { active: true, phase: 'reading', done: 0, total: 0 };
    startPolling();
    try {
        result = await mergeCacheFromFile(file);
    } catch (err) {
        notify('error', '合并失败', `${err}`)
    } finally {
        stopPolling();
        importProgress.value = null;
        busy.value = false;
        bulkLoading.value = false;
    }

    if (!result) return;
    markDataChanged();
    const ruleTip = result.siteRules ? `，并入 ${result.siteRules} 条站点规则` : '';
    const archTip = result.library?.scrapeArchives ? ` / ${result.library.scrapeArchives} 条抓取档案` : '';
    const libTip = result.library
        ? `，并入 ${result.library.works} 部作品 / ${result.library.actors} 个演员${archTip}`
        : '';
    const auxErrors = result.auxiliaryErrors ?? [];
    if (result.libraryError || auxErrors.length) {
        notify(
            'warning',
            result.libraryError && !auxErrors.length ? '缓存已合并，资料库未并入' : '缓存已合并，部分附属数据未并入',
            auxWarningText(auxErrors, result.libraryError),
        )
    } else {
        notify('success', '合并完成',
            `新增 ${result.added} 条、覆盖 ${result.replaced} 条、跳过 ${result.skipped} 条${ruleTip}${libTip}`)
    }
    emit('migrated');
}

const openDataDir = async () => {
    const err = await ipcRenderer.invoke('openDataDir');
    if (err) notify('error', '打开失败', err);
}
</script>

<style scoped>
/* 动作行：图标+标题+说明两层，整行可点；激活态与全站同族（圆角 8 灰底）。
   ⚠️ 还原这行的红 = 标题级红文字（--ff-danger），HIG 的破坏性动作模型。 */
.mi-list {
    display: flex;
    flex-direction: column;
    margin-top: 4px;
}

.mi-row {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 9px 10px;
    border: 0;
    border-radius: var(--ff-r-ctl);
    background: transparent;
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition: background-color var(--ff-dur-hover) ease;
}

.mi-row:hover:not(:disabled) { background: var(--ff-ctl-hover); }
.mi-row:disabled { opacity: .55; cursor: default; }

.mi-icon {
    flex: 0 0 auto;
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
    border-radius: var(--ff-r-pill);
    background: var(--ff-field);
    color: var(--ff-text-1);
}

.mi-text {
    flex: 1 1 auto;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
}

.mi-opt-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 6px 10px 8px 50px;
}

.mi-opt-label {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
    white-space: nowrap;
}

.mi-title {
    font-size: var(--ff-fs-body);
    font-weight: 500;
    color: var(--ff-text-1);
}

.mi-row-danger .mi-title { color: var(--ff-danger); }

.mi-desc {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}
</style>

<style>
/* n-modal 的内容 teleport 到 body ⇒ 拿不到 scoped 作用域，所以这段不带 scoped，
   靠 .ip-* 前缀隔离（同项目其他浮层的处理方式）。颜色一律继承，不写色值。 */
.ip-card {
    width: 300px;
}

.ip-title {
    font-size: 14px;
    font-weight: 500;
    margin-bottom: 12px;
}

.ip-detail {
    margin-top: 10px;
    font-size: 12px;
    opacity: 0.6;
}
</style>
