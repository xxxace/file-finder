<template>
    <!-- 通用面板 —— 真正的「偏好」住这里（Microsoft 准则：低频、影响行为、不需要频繁调整）。 -->
    <div class="general-panel">
        <!-- 卡 · 界面音效：标题+说明在左，控件在右（SettingsCard 模式） -->
        <section class="set-card">
            <div class="set-row">
                <div class="set-text">
                    <span class="set-title">界面音效</span>
                    <span class="set-desc">切换 / 完成 / 提示时轻响一声；悬停与方向键刻意不配声</span>
                </div>
                <n-switch :value="sfxPrefs.on" aria-label="界面音效" @update:value="setSfxEnabled" />
            </div>
            <div class="set-row">
                <div class="set-text">
                    <span class="set-title">音量</span>
                </div>
                <n-slider class="sfx-vol" :value="sfxPrefs.vol" :min="0" :max="1" :step="0.05"
                    aria-label="界面音效音量"
                    :disabled="!sfxPrefs.on" @update:value="setSfxVolume" />
                <n-button size="small" :disabled="!sfxPrefs.on" @click="playSfx('success')">试听</n-button>
            </div>
        </section>

        <!-- 卡 · 彩蛋：纯装饰，默认开启。关掉即连那层全屏画布一起撤走 -->
        <section class="set-card">
            <div class="set-row">
                <div class="set-text">
                    <span class="set-title">文字选区开花</span>
                    <span class="set-desc">选中文字时沿字边长出小花小草，松手缩回；不影响复制和拖拽</span>
                </div>
                <n-switch :value="bloomPrefs.on" aria-label="文字选区开花" @update:value="setBloomEnabled" />
            </div>
        </section>

        <!-- 卡 · 备份与迁移：整块复用 BackupPanel（2026-11-08 抽离时就预留了"移进设置页"）。
             还原/合并成功后的 migrated 事件在设置页没有列表要刷，通知音已由 notify 承担。 -->
        <section class="set-card">
            <div class="set-row set-row-head">
                <div class="set-text">
                    <span class="set-title">备份与迁移</span>
                    <span class="set-desc">把缓存和收藏搬出去 / 搬回来 —— 每个动作下面写明了后果</span>
                </div>
            </div>
            <BackupPanel />
        </section>

        <!-- 卡 · 缓存与冗余清理：抽帧原件、无引用图片仓孤儿、旧封面备份与迁移残留均可在此预览后按需清除。 -->
        <section class="set-card">
            <div class="set-row set-row-head">
                <div class="set-text">
                    <span class="set-title">缓存与冗余清理</span>
                    <span class="set-desc">抽帧原件、无引用图片仓孤儿、旧封面备份与迁移残留均可在此预览后按需清除</span>
                </div>
            </div>
            <FrameCacheBlock />
        </section>

        <!-- 卡 · 数据与缓存目录：支持将缓存库、缩略图仓与抽帧缓存迁出 C 盘 -->
        <section class="set-card">
            <div class="set-row">
                <div class="set-text">
                    <span class="set-title">数据与缓存目录位置</span>
                    <span class="set-desc data-dir-path" :title="dataDir">
                        {{ dataDir || (dataDirLoadFailed ? '读取失败' : '加载中…') }}
                        <template v-if="!isDefaultDataDir">（已自定义）</template>
                    </span>
                </div>
                <n-button v-if="!isDefaultDataDir" size="small" quaternary :loading="dirMigrating"
                    @click="resetDefaultDataDir">
                    恢复默认
                </n-button>
                <n-button size="small" :loading="dirMigrating" @click="pickAndMigrateDataDir">
                    更改位置…
                </n-button>
            </div>
        </section>

        <!-- 卡 · 爬取网络代理：统一作用于作品资料与演员资料抓取，保存后热生效 -->
        <section class="set-card">
            <div class="set-row">
                <div class="set-text">
                    <span class="set-title">爬取网络代理</span>
                    <span class="set-desc">
                        用于「作品资料」与「演员资料」抓取 · 当前：{{ proxyStatusText }}
                    </span>
                </div>
                <n-button v-if="proxyDraft.mode !== 'custom'" size="small" secondary :loading="proxyTesting"
                    :disabled="proxySaving || proxyLoadFailed" @click="runProxyTest">
                    测试
                </n-button>
                <n-radio-group :value="proxyDraft.mode" size="small" aria-label="代理模式"
                    :disabled="proxySaving || proxyLoadFailed" @update:value="onChangeProxyMode">
                    <n-radio-button value="system">跟随系统</n-radio-button>
                    <n-radio-button value="custom">自定义</n-radio-button>
                    <n-radio-button value="direct">直连</n-radio-button>
                </n-radio-group>
            </div>
            <div v-if="proxyDraft.mode === 'custom'" class="set-row">
                <div class="set-text">
                    <span class="set-title">代理服务器</span>
                    <span class="set-desc">支持 HTTP / SOCKS5；可直接粘贴如 127.0.0.1:7890，保存后立即生效</span>
                </div>
                <div class="proxy-fields">
                    <n-select v-model:value="proxyDraft.protocol" class="proxy-proto-select" size="small"
                        :input-props="{ 'aria-label': '代理协议' }"
                        :options="proxyProtocolOptions" :disabled="proxySaving" />
                    <n-input :value="proxyDraft.host" class="proxy-host-input" size="small"
                        placeholder="127.0.0.1" :input-props="{ 'aria-label': '代理主机' }"
                        :disabled="proxySaving" @update:value="onProxyHostInput"
                        @keydown.enter="saveCustomProxy" />
                    <n-input-number v-model:value="proxyDraft.port" class="proxy-port-input" size="small"
                        :input-props="{ 'aria-label': '代理端口' }"
                        :min="1" :max="65535" :precision="0" :show-button="false" placeholder="端口"
                        :disabled="proxySaving" @keydown.enter="saveCustomProxy" />
                    <n-button size="small" secondary :loading="proxyTesting" :disabled="!canTestProxy || proxySaving"
                        @click="runProxyTest">
                        测试
                    </n-button>
                    <n-button size="small" type="primary" :loading="proxySaving" :disabled="!canSaveCustomProxy"
                        @click="saveCustomProxy">
                        保存
                    </n-button>
                </div>
            </div>
        </section>

        <!-- 卡 · 本地服务端口：默认自动分配空闲端口，也允许手动指定（下次启动生效） -->
        <section class="set-card">
            <div class="set-row">
                <div class="set-text">
                    <span class="set-title">本地服务端口</span>
                    <span class="set-desc">
                        <template v-if="portLoadFailed">当前端口配置读取失败</template>
                        <template v-else>
                            当前运行在 127.0.0.1:{{ activePort }}
                            <template v-if="fallbackFrom">（原配置 {{ fallbackFrom }} 被占用，已自动换用空闲端口）</template>
                            <template v-else-if="restartNeeded">（已保存，重启应用后生效）</template>
                        </template>
                    </span>
                </div>
                <n-button v-if="restartNeeded && !portLoadFailed" size="small" secondary @click="relaunchApp">立即重启</n-button>
                <span class="port-mode-label">自动空闲</span>
                <n-switch :value="autoPort" aria-label="自动分配空闲端口"
                    :disabled="portSaving || portLoadFailed" @update:value="onToggleAutoPort" />
            </div>
            <div v-if="!autoPort && !portLoadFailed" class="set-row">
                <div class="set-text">
                    <span class="set-title">指定端口号</span>
                    <span class="set-desc">1024 ~ 65535；若启动时被占用会自动回退到空闲端口</span>
                </div>
                <n-input-number v-model:value="customPort" class="port-input" size="small" :min="1024" :max="65535"
                    :input-props="{ 'aria-label': '指定端口号' }"
                    :precision="0" :show-button="false" placeholder="如 3060" />
                <n-button size="small" :loading="portSaving" :disabled="!canSaveCustomPort" @click="saveCustomPort">
                    保存
                </n-button>
            </div>
        </section>

        <!-- 卡 · 关于：设置页的固定收尾（Microsoft 指南建议）。
             「打开数据目录」不在这里 —— BackupPanel 里已有同一动作，不复制第二个入口。 -->
        <section class="set-card">
            <div class="set-row">
                <div class="set-text">
                    <span class="set-title">file-finder</span>
                    <span class="set-desc">v{{ version }} · 本地缓存库与图片存放在用户数据目录</span>
                </div>
            </div>
        </section>
    </div>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';
import { ipcRenderer } from 'electron';
import { NButton, NInput, NInputNumber, NRadioButton, NRadioGroup, NSelect, NSlider, NSwitch } from 'naive-ui';
import { playSfx, sfxPrefs, setSfxEnabled, setSfxVolume } from '@/utils/sfx';
import { bloomPrefs, setBloomEnabled } from '@/components/SelectionFlower/pref';
import BackupPanel from './BackupPanel.vue';
import FrameCacheBlock from './FrameCacheBlock.vue';
import {
    fetchDataDir,
    fetchProxyConfig,
    fetchServerPort,
    migrateDataDir,
    saveProxyConfig,
    saveServerPort,
    testProxyConfig,
} from '@/api/system';
import type { ScrapeProxyConfig, ScrapeProxyMode, ScrapeProxyProtocol } from '../../../shared/contracts';
import useNotify from '@/hooks/useNotify';
import useConfirm from '@/hooks/useConfirm';
import pkg from '../../../package.json';

const version = pkg.version;
const notify = useNotify();
const dialog = useConfirm();

const dataDir = ref('');
const defaultDataDir = ref('');
const isDefaultDataDir = ref(true);
const dirMigrating = ref(false);
const dataDirLoadFailed = ref(false);

async function loadDataDir() {
    dataDirLoadFailed.value = false;
    try {
        const res = await fetchDataDir();
        dataDir.value = res.currentDir || '';
        defaultDataDir.value = res.defaultDir || '';
        isDefaultDataDir.value = res.isDefault !== false;
    } catch {
        dataDirLoadFailed.value = true;
    }
}

function confirmAndMigrateDir(targetDir: string, title: string, content: string) {
    dialog.warning({
        title,
        content,
        positiveText: '开始迁移并重启',
        negativeText: '取消',
        maskClosable: false,
        async onPositiveClick() {
            dirMigrating.value = true;
            try {
                const res = await migrateDataDir(targetDir);
                if (res.cleanupWarnings) {
                    notify('warning', '迁移完成（部分旧文件未清理）', '新目录已生效，正在重启应用…');
                } else {
                    notify('success', '数据迁移完成', '正在重启应用以切换目录…');
                }
                setTimeout(() => { void ipcRenderer.invoke('ff-relaunch'); }, 600);
            } catch (e) {
                notify('error', '迁移数据目录失败', String(e));
            } finally {
                dirMigrating.value = false;
            }
        },
    });
}

async function pickAndMigrateDataDir() {
    const picked = await ipcRenderer.invoke('pickDataDir') as { canceled: boolean; filePath: string };
    if (picked?.canceled || !picked?.filePath) return;
    confirmAndMigrateDir(
        picked.filePath,
        '迁移数据与缓存目录？',
        `将把当前目录中的缓存库、图片仓、收藏夹、站点规则与抽帧缓存完整复制到「${picked.filePath}」并清理原目录，完成后自动重启应用。`,
    );
}

function resetDefaultDataDir() {
    if (!defaultDataDir.value) return;
    confirmAndMigrateDir(
        defaultDataDir.value,
        '恢复默认数据目录？',
        `将把数据与缓存迁回默认位置「${defaultDataDir.value}」，完成后自动重启应用。`,
    );
}

const activePort = ref<number>(3060);
const configuredPort = ref<number | null>(null);
const fallbackFrom = ref<number | null>(null);
const autoPort = ref(true);
const customPort = ref<number | null>(3060);
const portSaving = ref(false);
const portLoadFailed = ref(false);

const restartNeeded = computed(() =>
    configuredPort.value !== null && configuredPort.value !== activePort.value,
);

const canSaveCustomPort = computed(() =>
    !portLoadFailed.value
    && typeof customPort.value === 'number'
    && Number.isInteger(customPort.value)
    && customPort.value >= 1024
    && customPort.value <= 65535
    && customPort.value !== configuredPort.value,
);

async function loadPortConfig() {
    portLoadFailed.value = false;
    try {
        const res = await fetchServerPort();
        activePort.value = res.activePort || 3060;
        configuredPort.value = res.configuredPort ?? null;
        fallbackFrom.value = res.fallbackFrom ?? null;
        autoPort.value = configuredPort.value === null;
        if (configuredPort.value !== null) {
            customPort.value = configuredPort.value;
        } else if (!customPort.value) {
            customPort.value = activePort.value;
        }
    } catch {
        portLoadFailed.value = true;
    }
}

async function submitPort(port: number | null) {
    portSaving.value = true;
    try {
        const res = await saveServerPort(port);
        configuredPort.value = res.configuredPort ?? null;
        activePort.value = res.activePort || activePort.value;
        fallbackFrom.value = res.fallbackFrom ?? null;
        autoPort.value = configuredPort.value === null;
        notify('success', '端口设置已保存', port === null ? '已设为自动寻找空闲端口（下次启动生效）' : `已设为 ${port}（重启应用后生效）`);
    } catch (e) {
        notify('error', '保存端口失败', String(e));
    } finally {
        portSaving.value = false;
    }
}

function onToggleAutoPort(val: boolean) {
    autoPort.value = val;
    if (val) {
        if (configuredPort.value !== null) {
            void submitPort(null);
        }
    } else if (!customPort.value) {
        customPort.value = activePort.value;
    }
}

function saveCustomPort() {
    if (!canSaveCustomPort.value || customPort.value === null) return;
    void submitPort(customPort.value);
}

function relaunchApp() {
    void ipcRenderer.invoke('ff-relaunch');
}

const DEFAULT_PROXY: ScrapeProxyConfig = {
    mode: 'system',
    protocol: 'http',
    host: '127.0.0.1',
    port: null,
};

const savedProxy = ref<ScrapeProxyConfig>({ ...DEFAULT_PROXY });
const proxyDraft = reactive<ScrapeProxyConfig>({ ...DEFAULT_PROXY });
const proxySaving = ref(false);
const proxyTesting = ref(false);

const proxyProtocolOptions: { label: string; value: ScrapeProxyProtocol }[] = [
    { label: 'HTTP', value: 'http' },
    { label: 'SOCKS5', value: 'socks5' },
];

function isValidProxyHost(raw: string): boolean {
    const h = raw.trim();
    if (!h) return false;
    return !/[\s/\\@?#;,"'`]|:\/\//.test(h);
}

function isValidProxyPort(port: number | null): port is number {
    return typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535;
}

function isSameProxyConfig(a: ScrapeProxyConfig, b: ScrapeProxyConfig): boolean {
    return (
        a.mode === b.mode
        && a.protocol === b.protocol
        && a.host.trim() === b.host.trim()
        && (a.port ?? null) === (b.port ?? null)
    );
}

const proxyLoadFailed = ref(false);

const proxyStatusText = computed(() => {
    if (proxyLoadFailed.value) return '读取失败';
    const cur = savedProxy.value;
    if (cur.mode === 'direct') return '直连（不使用代理）';
    if (cur.mode === 'custom' && cur.host && cur.port !== null) {
        return `${cur.protocol.toUpperCase()} ${cur.host}:${cur.port}`;
    }
    return '跟随系统代理';
});

const canTestProxy = computed(() => {
    if (proxyLoadFailed.value) return false;
    if (proxyDraft.mode !== 'custom') return true;
    return isValidProxyHost(proxyDraft.host) && isValidProxyPort(proxyDraft.port);
});

const canSaveCustomProxy = computed(() => {
    if (proxyLoadFailed.value) return false;
    if (proxyDraft.mode !== 'custom') return false;
    if (!isValidProxyHost(proxyDraft.host) || !isValidProxyPort(proxyDraft.port)) return false;
    return !isSameProxyConfig(proxyDraft, savedProxy.value);
});

function syncProxyDraft(cfg: ScrapeProxyConfig) {
    proxyDraft.mode = cfg.mode;
    proxyDraft.protocol = cfg.protocol;
    proxyDraft.host = cfg.host || '127.0.0.1';
    proxyDraft.port = cfg.port ?? null;
}

async function loadProxyConfig() {
    proxyLoadFailed.value = false;
    try {
        const res = await fetchProxyConfig();
        savedProxy.value = { ...res };
        syncProxyDraft(res);
    } catch {
        proxyLoadFailed.value = true;
    }
}

function onProxyHostInput(raw: string) {
    const trimmed = raw.trim();
    // 支持直接粘贴如 `http://127.0.0.1:7890` / `socks5://127.0.0.1:10808` / `127.0.0.1:7890`
    const m = /^(?:(https?|socks5h?):\/\/)?(\[[^\]]+\]|[^:\s/]+):(\d{1,5})\/?$/i.exec(trimmed);
    if (m) {
        const protoRaw = (m[1] || '').toLowerCase();
        if (protoRaw.startsWith('socks')) {
            proxyDraft.protocol = 'socks5';
        } else if (protoRaw.startsWith('http')) {
            proxyDraft.protocol = 'http';
        }
        const hostPart = m[2].startsWith('[') && m[2].endsWith(']') ? m[2].slice(1, -1) : m[2];
        const portNum = Number(m[3]);
        proxyDraft.host = hostPart;
        if (Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535) {
            proxyDraft.port = portNum;
        }
        return;
    }
    proxyDraft.host = raw;
}

async function submitProxyConfig(next: ScrapeProxyConfig, tipTitle: string, tipDesc: string) {
    proxySaving.value = true;
    try {
        const saved = await saveProxyConfig({
            mode: next.mode,
            protocol: next.protocol,
            host: next.host.trim() || '127.0.0.1',
            port: next.port ?? null,
        });
        savedProxy.value = { ...saved };
        syncProxyDraft(saved);
        notify('success', tipTitle, tipDesc);
    } catch (e) {
        syncProxyDraft(savedProxy.value);
        notify('error', '保存代理设置失败', String(e));
    } finally {
        proxySaving.value = false;
    }
}

function onChangeProxyMode(nextMode: ScrapeProxyMode) {
    proxyDraft.mode = nextMode;
    if (nextMode === 'system') {
        void submitProxyConfig(
            { ...proxyDraft, mode: 'system' },
            '已切换为跟随系统代理',
            '作品资料与演员资料抓取将使用系统代理设置（立即生效）',
        );
        return;
    }
    if (nextMode === 'direct') {
        void submitProxyConfig(
            { ...proxyDraft, mode: 'direct' },
            '已切换为直连模式',
            '作品资料与演员资料抓取将不使用代理（立即生效）',
        );
        return;
    }
    if (!proxyDraft.host.trim()) {
        proxyDraft.host = '127.0.0.1';
    }
    if (isValidProxyHost(proxyDraft.host) && isValidProxyPort(proxyDraft.port)) {
        void submitProxyConfig(
            { ...proxyDraft, mode: 'custom' },
            '自定义代理已启用',
            `当前使用 ${proxyDraft.protocol.toUpperCase()} ${proxyDraft.host.trim()}:${proxyDraft.port}（立即生效）`,
        );
    }
}

function saveCustomProxy() {
    if (!canSaveCustomProxy.value) return;
    void submitProxyConfig(
        { ...proxyDraft, mode: 'custom' },
        '代理设置已保存',
        `后续爬取将使用 ${proxyDraft.protocol.toUpperCase()} ${proxyDraft.host.trim()}:${proxyDraft.port}（立即生效）`,
    );
}

async function runProxyTest() {
    if (!canTestProxy.value || proxyTesting.value) return;
    proxyTesting.value = true;
    try {
        const res = await testProxyConfig({
            mode: proxyDraft.mode,
            protocol: proxyDraft.protocol,
            host: proxyDraft.host.trim() || '127.0.0.1',
            port: proxyDraft.port ?? null,
        });
        notify(res.ok ? 'success' : 'warning', res.ok ? '代理测试通过' : '代理连接异常', res.message);
    } catch (e) {
        notify('error', '代理测试失败', String(e));
    } finally {
        proxyTesting.value = false;
    }
}

onMounted(() => {
    void loadDataDir();
    void loadPortConfig();
    void loadProxyConfig();
});
</script>

<style lang="less" scoped>
.general-panel {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    scrollbar-gutter: stable;
    width: 100%;
    /* ⚠️ 收窄内容不能给滚动容器本体加 max-width + margin:auto ——
       那样滚动条会跟着停在 900px 的右缘、在大窗口里浮在屏幕中间。
       改由 padding 承担：内容最长 900px 且居中，滚动条永远贴窗口最右缘。
       顶部与 .page 左侧缩进同值（--ff-content-inset）；左右/底部 12px 给玻璃卡落影留位（贴边会被 overflow-y 裁掉）。 */
    padding: var(--ff-content-inset) max(var(--ff-sp-3), calc((100% - 900px) / 2)) var(--ff-sp-3);
    box-sizing: border-box;
}

/* SettingsCard 模式：玻璃板（半透明 + 顶亮底暗渐变 + 发丝边）。
   ⚠️ 不挂 backdrop-filter：卡背后是纯色画布，模糊纯色零变化，白付合成成本。见 tokens 的 --ff-glass-* */
.set-card {
    background: var(--ff-glass-bg);
    border-radius: var(--ff-r-card);
    box-shadow: var(--ff-glass-shadow);
    padding: 6px 16px;
    margin-bottom: 16px;
}

.set-row {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 10px 0;
    min-height: 44px;
    box-sizing: border-box;
}

.set-row + .set-row {
    border-top: 1px solid var(--ff-line);
}

.set-row-head {
    padding-bottom: 2px;
}

.set-text {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
}

.set-title {
    font-size: 13px;
    font-weight: 500;
    color: var(--ff-text-1);
}

.set-desc {
    font-size: 12px;
    color: var(--ff-text-2);
}

.sfx-vol {
    width: 200px;
}

.port-mode-label {
    font-size: 12px;
    color: var(--ff-text-2);
    white-space: nowrap;
}

.port-input {
    width: 120px;
}

.proxy-fields {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
    justify-content: flex-end;
}

.proxy-proto-select {
    width: 96px;
}

.proxy-host-input {
    width: 156px;
}

.proxy-port-input {
    width: 92px;
}

.data-dir-path {
    word-break: break-all;
}
</style>
