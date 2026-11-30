<template>
    <!-- 全幅演员主页：顶栏精简为「更换头像」与「⋯」更多菜单；所有破坏性操作均带二次确认防呆；
         作品卡片操作统一为紧凑纯 icon 按钮组（播放 / 文件夹 / 视图 / 拆出）。 -->
    <div class="profile-page">
        <header class="profile-nav">
            <button type="button" class="back-btn" @click="emit('back')">
                <n-icon :component="ArrowBackOutline" :size="15" />
                <span>返回演员墙</span>
            </button>
            <div v-if="actor" class="nav-acts">
                <!-- 编辑模式必须有常驻标识：否则用户不知道"为什么突然多了两个红按钮" -->
                <span v-if="editing" class="edit-badge">编辑中</span>
                <button type="button" class="nav-btn" :disabled="filling" @click="openAvatarModal">
                    <n-icon :component="ImageOutline" :size="14" />
                    <span>{{ filling ? '正在匹配头像…' : '更换头像' }}</span>
                </button>
                <n-dropdown trigger="click" placement="bottom-end" :options="moreOptions" @select="onMoreSelect">
                    <button type="button" class="icon-menu-btn" v-tip="'更多操作'" aria-label="更多操作">
                        <n-icon :component="EllipsisHorizontal" :size="16" />
                    </button>
                </n-dropdown>
            </div>
        </header>

        <div class="profile-body">
            <div v-if="loading && !actor" class="profile-skeleton" aria-busy="true">
                <div class="sk sk-hero" />
                <div class="sk-works">
                    <div v-for="i in 6" :key="i" class="sk sk-work" />
                </div>
            </div>

            <div v-else-if="!actor" class="empty-card">
                <div class="empty-title">找不到这位演员的资料</div>
                <div class="empty-desc">可能已被合并或移除，返回演员墙查看最新列表。</div>
                <button type="button" class="nav-btn" @click="emit('back')">返回演员墙</button>
            </div>

            <template v-else>
                <section class="hero">
                    <div class="hero-avatar">
                        <img v-if="actor.avatarThumb" :src="thumbUrl(actor.avatarThumb)" alt="" />
                        <span v-else class="hero-initial">{{ actor.canonicalName.slice(0, 1) }}</span>
                    </div>

                    <div class="hero-info">
                        <div class="hero-title-row">
                            <h1>{{ actor.canonicalName }}</h1>
                            <span class="pill">{{ actor.workCount }} 部作品</span>
                            <span v-if="!actor.avatarThumb" class="pill pill-muted">暂无头像</span>
                        </div>

                        <div v-if="actor.aliases.length" class="meta-group">
                            <span class="meta-label">别名</span>
                            <div class="chips">
                                <span v-for="a in actor.aliases" :key="a.aliasNorm" class="chip"
                                    :title="`来源：${a.source}`">
                                    <span>{{ a.aliasRaw }}</span>
                                    <!-- 破坏性操作收进「编辑」里：平时只读，进编辑才露出移除 -->
                                    <n-popconfirm v-if="editing" positive-text="移除" negative-text="取消"
                                        @positive-click="removeAlias(a.aliasNorm)">
                                        <template #trigger>
                                            <button type="button" class="chip-del" v-tip="'移除此别名'">×</button>
                                        </template>
                                        确定移除别名「{{ a.aliasRaw }}」吗？
                                    </n-popconfirm>
                                </span>
                            </div>
                        </div>

                        <div v-if="actor.siteRefs.length" class="meta-group">
                            <span class="meta-label">站点锚点</span>
                            <div class="chips">
                                <span v-for="r in actor.siteRefs" :key="`${r.siteId}${r.externalKey}`"
                                    class="chip mono">
                                    {{ r.siteId }} · {{ r.externalKey }}
                                </span>
                            </div>
                        </div>
                    </div>
                </section>

                <section class="works-section">
                    <div class="section-head">
                        <h2>关联作品</h2>
                        <span class="section-count">{{ actor.works.length }} 部</span>
                    </div>

                    <div v-if="!actor.works.length" class="empty-card">
                        <div class="empty-title">暂无入库作品</div>
                        <div class="empty-desc">当包含该演员的作品写入资料库后，会自动出现在这里。</div>
                    </div>

                    <div v-else class="works-grid">
                        <article v-for="w in actor.works" :key="w.workKey" class="work-card">
                            <div class="work-cover" :class="{ clickable: Boolean(primaryLoc(w)) }"
                                @click="jumpToView(w)">
                                <img v-if="w.coverThumb" :src="thumbUrl(w.coverThumb)" alt="" loading="lazy" />
                                <div v-else class="cover-fallback">
                                    <n-icon :component="FilmOutline" :size="22" />
                                </div>
                                <span v-if="w.releaseDate" class="date-badge">{{ w.releaseDate }}</span>
                            </div>

                            <div class="work-info">
                                <div class="work-code-row">
                                    <span class="code-text mono">{{ w.workKey }}</span>
                                    <span v-if="!hasOnlineLoc(w)" class="off-pill"
                                        v-tip="primaryLoc(w)?.path || '所在磁盘当前未连接'">离线</span>
                                </div>

                                <h3 class="work-title" :title="w.title || w.workKey">{{ w.title || w.workKey }}</h3>

                                <div class="work-acts">
                                    <button v-if="w.playPath || hasOnlineLoc(w)" type="button" class="act-ico"
                                        v-tip="'播放影片'" aria-label="播放影片" @click="playWork(w)">
                                        <n-icon :component="PlayOutline" :size="15" />
                                    </button>
                                    <button v-if="hasOnlineLoc(w)" type="button" class="act-ico"
                                        v-tip="'打开所在文件夹'" aria-label="定位文件夹" @click="openFolder(w)">
                                        <n-icon :component="FolderOpenOutline" :size="15" />
                                    </button>
                                    <button v-if="w.locations.length" type="button" class="act-ico"
                                        v-tip="'在文件视图中定位'" aria-label="定位到视图" @click="jumpToView(w)">
                                        <n-icon :component="LocateOutline" :size="15" />
                                    </button>

                                    <span class="acts-spacer" />

                                    <!-- 两条破坏性动作都只在编辑模式出现：
                                         拆出 = 只断开"这部片 ↔ 这位演员"，片子资料还在、别的演员也不受影响；
                                         删除 = 清这部片的**资料**（文件与封面缓存不动），要单独二次确认。 -->
                                    <n-popconfirm v-if="editing" positive-text="拆出" negative-text="取消"
                                        @positive-click="unlinkWork(w)">
                                        <template #trigger>
                                            <button type="button" class="act-ico" v-tip="'从该演员名下拆出'"
                                                aria-label="拆出影片">
                                                <n-icon :component="UnlinkOutline" :size="14" />
                                            </button>
                                        </template>
                                        确定将「{{ w.workKey }}」从 {{ actor.canonicalName }} 名下拆出吗？
                                    </n-popconfirm>

                                    <button v-if="editing" type="button" class="act-ico is-danger"
                                        v-tip="'删除这部影片的资料'" aria-label="删除影片资料" @click="askDelete(w)">
                                        <n-icon :component="TrashOutline" :size="14" />
                                    </button>
                                </div>
                            </div>
                        </article>
                    </div>
                </section>
            </template>
        </div>

        <!-- 统一头像管理弹窗：自动匹配 / 选本地图 / 输网址 / 二次确认移除 -->
        <n-modal v-model:show="avatarModalShow" preset="card" :bordered="false" style="width: 420px" title="更换头像">
            <div class="avatar-modal-body">
                <div class="field-row">
                    <label class="field-lbl">自动从本地缓存与站点匹配</label>
                    <button type="button" class="nav-btn" :disabled="filling" @click="triggerAutoFill">
                        <n-icon :component="SparklesOutline" :size="14" />
                        <span>{{ filling ? '正在匹配…' : '自动匹配头像' }}</span>
                    </button>
                </div>

                <div class="field-row">
                    <label class="field-lbl">选择本地图片</label>
                    <input ref="fileInputRef" type="file" accept="image/*" class="hidden-file" @change="onPickLocalFile" />
                    <button type="button" class="nav-btn" :disabled="savingAvatar" @click="fileInputRef?.click()">
                        选择本地图片文件…
                    </button>
                </div>

                <div class="field-row">
                    <label class="field-lbl">输入图片网址</label>
                    <div class="url-row">
                        <n-input v-model:value="avatarUrlInput" size="small" placeholder="https://..." />
                        <n-button size="small" type="primary" :loading="savingAvatar" :disabled="!avatarUrlInput.trim()"
                            @click="saveAvatarUrl">确定</n-button>
                    </div>
                </div>

                <div v-if="actor?.avatarThumb || actor?.avatarUrl" class="field-row danger-row">
                    <n-popconfirm positive-text="确定移除" negative-text="取消" @positive-click="clearAvatar">
                        <template #trigger>
                            <button type="button" class="nav-btn" :disabled="savingAvatar">移除当前头像</button>
                        </template>
                        确定要移除「{{ actor?.canonicalName }}」的当前头像吗？
                    </n-popconfirm>
                </div>
            </div>
        </n-modal>

        <!-- 移出演员墙二次确认防呆弹窗 -->
        <n-modal v-model:show="hideConfirmShow" preset="card" :bordered="false" style="width: 400px" title="移出演员墙">
            <p class="confirm-desc">
                确定将「<b>{{ actor?.canonicalName }}</b>」标为男演员并移出演员墙吗？影片详情里的出演信息仍会保留。
            </p>
            <template #footer>
                <div class="confirm-foot">
                    <n-button size="small" @click="hideConfirmShow = false">取消</n-button>
                    <n-button size="small" type="primary" @click="confirmMarkMale">确定移出</n-button>
                </div>
            </template>
        </n-modal>
        <!-- 删除影片「资料」二次确认（不可撤销，必须把"不删什么"写出来） -->
        <n-modal v-model:show="deleteShow" preset="card" :bordered="false" style="width: 440px" title="删除影片资料">
            <div class="confirm-body">
                <p class="confirm-desc">
                    将清空「<b class="mono">{{ deleteTarget?.workKey }}</b>」的番号、标题、演员、类型等资料，
                    以及这部片的抓取缓存。
                </p>
                <p class="confirm-desc">
                    <b>影片文件、封面与缩略图缓存都不会动。</b>
                    删完后它会回到「待分配」清单，重新补一次资料就能回来。
                </p>
            </div>
            <template #footer>
                <div class="confirm-foot">
                    <n-button size="small" :disabled="deleting" @click="deleteShow = false">取消</n-button>
                    <n-button size="small" type="error" :loading="deleting" @click="confirmDelete">
                        删除资料
                    </n-button>
                </div>
            </template>
        </n-modal>
    </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ipcRenderer } from 'electron';
import { NButton, NDropdown, NIcon, NInput, NModal, NPopconfirm } from 'naive-ui';
import {
    ArrowBackOutline, EllipsisHorizontal, FilmOutline, FolderOpenOutline,
    ImageOutline, LocateOutline, PlayOutline, SparklesOutline, TrashOutline, UnlinkOutline,
} from '@vicons/ionicons5';
import useNotify from '@/hooks/useNotify';
import { thumbUrl } from '@/utils/thumb';
import { openInFiles } from '@/views/FileFinder/target';
import {
    clearWorkMetaApi, fetchActor, removeActorAliasApi, setActorAvatarApi, setActorGenderApi, unlinkWorkActorApi,
    type ActorDetailRow, type ActorWorkRow, type WorkLocationRow,
} from './libraryApi';

const props = defineProps<{
    actorId: string;
    filling?: boolean;
    refreshTick?: number;
}>();

const emit = defineEmits<{
    back: [];
    merge: [ActorDetailRow];
    'fill-avatar': [string];
    'removed-from-wall': [];
}>();

const router = useRouter();
const notify = useNotify();
const actor = ref<ActorDetailRow | null>(null);
const loading = ref(true);

/** 编辑模式：默认只读 —— 移除别名 / 拆出 / 删除这些破坏性动作藏在里面。
 *  判据（2026-11-30 主人要求）：进这个页面是**看人**，不是来改数据的。 */
const editing = ref(false);

const moreOptions = computed(() => [
    { label: editing.value ? '完成编辑' : '编辑资料', key: 'edit' },
    { label: '合并到其他演员', key: 'merge' },
    { label: '标为男演员并移出墙外', key: 'hide' },
]);

const hideConfirmShow = ref(false);
function onMoreSelect(key: string) {
    if (!actor.value) return;
    if (key === 'edit') editing.value = !editing.value;
    else if (key === 'merge') emit('merge', actor.value);
    else if (key === 'hide') hideConfirmShow.value = true;
}

// ── 删除影片资料（只清库里的资料，不动文件与封面缓存）──────────────────────
const deleteShow = ref(false);
const deleting = ref(false);
const deleteTarget = ref<ActorWorkRow | null>(null);

function askDelete(w: ActorWorkRow) {
    deleteTarget.value = w;
    deleteShow.value = true;
}

async function confirmDelete() {
    const w = deleteTarget.value;
    if (!w) return;
    deleting.value = true;
    try {
        const res = await clearWorkMetaApi(w.workKey);
        deleteShow.value = false;
        notify('success', '演员',
            `已清空「${w.workKey}」的资料（资料 ${res.works} 条 · 关联 ${res.actors} 条 · 类型 ${res.tags} 条），影片文件与封面缓存未动`);
        await reload();
    } catch (err) {
        notify('error', '演员', String(err));
    } finally {
        deleting.value = false;
    }
}

async function reload() {
    const id = props.actorId;
    if (!id) return;
    if (actor.value?.actorId !== id) {
        actor.value = null;
        // 换人必须退出编辑模式：上一位的"编辑中"不该继承过来
        editing.value = false;
    }
    loading.value = true;
    try {
        const res = await fetchActor(id);
        if (props.actorId === id) actor.value = res;
    } catch (e) {
        if (props.actorId === id) notify('error', '演员', String(e));
    } finally {
        if (props.actorId === id) loading.value = false;
    }
}

watch(() => [props.actorId, props.refreshTick] as const, () => {
    void reload();
}, { immediate: true });

function primaryLoc(w: ActorWorkRow): WorkLocationRow | undefined {
    return w.locations.find(l => l.online) ?? w.locations[0];
}

function hasOnlineLoc(w: ActorWorkRow): boolean {
    return w.locations.some(l => l.online);
}

async function playWork(w: ActorWorkRow) {
    const target = w.playPath ?? w.locations.find(l => l.online)?.path;
    if (!target) {
        notify('info', '演员', '所在磁盘当前不在线，无法播放');
        return;
    }
    const err = await ipcRenderer.invoke('openFile', target);
    if (err) notify('error', '演员', String(err));
}

async function openFolder(w: ActorWorkRow) {
    const loc = w.locations.find(l => l.online);
    if (!loc) {
        notify('info', '演员', '所在磁盘当前不在线，无法打开文件夹');
        return;
    }
    const dir = loc.kind === 'bare-file'
        ? loc.path.replace(/[\\/][^\\/]+$/, '')
        : loc.path;
    const err = await ipcRenderer.invoke('openFile', dir);
    if (err) notify('error', '演员', String(err));
}

function jumpToView(w: ActorWorkRow) {
    const loc = primaryLoc(w);
    if (!loc) return;
    const norm = loc.path.replace(/\\/g, '/').replace(/\/+$/, '');
    const cut = norm.lastIndexOf('/');
    const parentDir = cut > 0 ? norm.slice(0, cut) : norm;
    openInFiles({ kind: 'path', path: parentDir, focusKey: norm });
    void router.push('/');
}

const avatarModalShow = ref(false);
const avatarUrlInput = ref('');
const savingAvatar = ref(false);
const fileInputRef = ref<HTMLInputElement | null>(null);

function openAvatarModal() {
    avatarUrlInput.value = '';
    avatarModalShow.value = true;
}

function triggerAutoFill() {
    if (!actor.value) return;
    avatarModalShow.value = false;
    emit('fill-avatar', actor.value.actorId);
}

async function onPickLocalFile(e: Event) {
    const file = (e.target as HTMLInputElement).files?.[0] as (File & { path?: string }) | undefined;
    if (!file?.path || !actor.value) return;
    savingAvatar.value = true;
    try {
        await setActorAvatarApi(actor.value.actorId, { filePath: file.path });
        notify('success', '演员', '头像已更新');
        avatarModalShow.value = false;
        await reload();
    } catch (err) {
        notify('error', '演员', String(err));
    } finally {
        savingAvatar.value = false;
        if (fileInputRef.value) fileInputRef.value.value = '';
    }
}

async function saveAvatarUrl() {
    const url = avatarUrlInput.value.trim();
    if (!url || !actor.value) return;
    savingAvatar.value = true;
    try {
        await setActorAvatarApi(actor.value.actorId, { url });
        notify('success', '演员', '头像已更新');
        avatarModalShow.value = false;
        await reload();
    } catch (err) {
        notify('error', '演员', String(err));
    } finally {
        savingAvatar.value = false;
    }
}

async function confirmMarkMale() {
    if (!actor.value) return;
    hideConfirmShow.value = false;
    try {
        await setActorGenderApi(actor.value.actorId, 'male');
        notify('success', '演员', `已将「${actor.value.canonicalName}」移出演员墙`);
        emit('removed-from-wall');
    } catch (err) {
        notify('error', '演员', String(err));
    }
}

async function clearAvatar() {
    if (!actor.value) return;
    savingAvatar.value = true;
    try {
        await setActorAvatarApi(actor.value.actorId, { clear: true });
        notify('success', '演员', '已移除头像');
        avatarModalShow.value = false;
        await reload();
    } catch (err) {
        notify('error', '演员', String(err));
    } finally {
        savingAvatar.value = false;
    }
}

async function unlinkWork(w: ActorWorkRow) {
    if (!actor.value) return;
    try {
        await unlinkWorkActorApi(w.workKey, actor.value.actorId);
        notify('success', '演员', `已拆出「${w.workKey}」`);
        await reload();
    } catch (err) {
        notify('error', '演员', String(err));
    }
}

async function removeAlias(aliasNorm: string) {
    if (!actor.value) return;
    try {
        await removeActorAliasApi(actor.value.actorId, aliasNorm);
        notify('success', '演员', '已移除别名');
        await reload();
    } catch (err) {
        notify('error', '演员', String(err));
    }
}
</script>

<style lang="less" scoped>
/* 与演员墙同一套骨架：导航在上、内容在下，各占各的位置。
   ⚠️ 导航**不透明、不叠在内容上**（2026-11-30 主人裁决）：
      半透导航压出来的颜色会和左侧菜单 / 窗口原生 bar 差一档，顶栏那条会出接缝；
      叠上去还会让滚动条从导航背后穿过。毛玻璃只留给浮层（详情 / 预览）。 */
.profile-page {
    display: flex;
    flex-direction: column;
    flex: 1 1 auto;
    min-height: 0;
    background: var(--ff-canvas);
    animation: pf-enter 200ms var(--ff-ease-enter);
}

@keyframes pf-enter {
    from { opacity: 0; transform: translateY(6px); }
    to { opacity: 1; transform: translateY(0); }
}

/* 与演员墙 / 文件视图同一套：`--ff-header-h`(44) + border-box，不画底边线。
   导航里的控件都是 30 高 ⇒ 上下各 7px 留白，装得下。 */
.profile-nav {
    flex: 0 0 auto;
    height: var(--ff-header-h);
    box-sizing: border-box;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--ff-sp-3);
    padding: 0 var(--ff-sp-6);
    background: var(--ff-chrome-bg);
}

.back-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 30px;
    padding: 0 10px;
    border: 0;
    border-radius: var(--ff-radius-ctl);
    background: transparent;
    color: var(--ff-text-1);
    font-size: var(--ff-fs-body);
    font-weight: 500;
    cursor: pointer;
    transition: background-color 140ms var(--ff-ease-move);

    &:hover { background: var(--ff-ctl-hover); }
}

.nav-acts {
    display: flex;
    align-items: center;
    gap: var(--ff-sp-2);
}

/* 编辑模式的常驻标识：导航是实心 chrome 面板 ⇒ 小片用 `--ff-tag-bg`（不用玻璃那套） */
.edit-badge {
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--ff-tag-bg);
    color: var(--ff-tag-text);
    font-size: var(--ff-fs-eyebrow);
}

.nav-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 30px;
    padding: 0 12px;
    border: 1px solid var(--ff-line);
    border-radius: var(--ff-radius-ctl);
    background: var(--ff-panel);
    color: var(--ff-text-1);
    font-size: var(--ff-fs-meta);
    font-weight: 500;
    cursor: pointer;
    transition: border-color 140ms var(--ff-ease-move), background-color 140ms var(--ff-ease-move);

    &:hover:not(:disabled) {
        border-color: var(--ff-highlight-line);
        background: var(--ff-highlight-weak);
    }

    &:disabled { opacity: 0.55; cursor: not-allowed; }
}

.icon-menu-btn {
    width: 30px;
    height: 30px;
    padding: 0;
    border: 1px solid var(--ff-line);
    border-radius: var(--ff-radius-ctl);
    background: var(--ff-panel);
    color: var(--ff-text-1);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background-color 140ms var(--ff-ease-move);

    &:hover { background: var(--ff-ctl-hover); }
}

/* 唯一滚动容器。⚠️ 不再用 `max-width + margin:auto` 收窄**整个容器** ——
   那样滚动条会停在 1280px 的右缘、在大窗口里浮在屏幕中间。
   收窄交给左右 padding：`max(24px, (100% - 1280px)/2)`，滚动条永远贴窗口。 */
.profile-body {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    box-sizing: border-box;
    padding: var(--ff-sp-6) max(var(--ff-sp-6), calc((100% - 1280px) / 2));
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-6);
}

.profile-skeleton {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-6);
}

.sk {
    border-radius: var(--ff-radius-card);
    background: var(--ff-raised);
    animation: pf-pulse 1.4s ease-in-out infinite;
}

.sk-hero { height: 168px; }
.sk-works { display: grid; grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); gap: var(--ff-sp-3); }
.sk-work { height: 132px; }

@keyframes pf-pulse {
    0%, 100% { opacity: 0.55; }
    50% { opacity: 0.95; }
}

.hero {
    display: flex;
    gap: var(--ff-sp-6);
    align-items: flex-start;
    padding: var(--ff-sp-6);
    border-radius: var(--ff-radius-card);
    /* 与演员墙的卡同一套玻璃材质：身份卡是"形象面"，不是数据面 */
    background: var(--ff-glass-bg);
    box-shadow: var(--ff-glass-shadow);
}

.hero-avatar {
    width: 124px;
    height: 124px;
    flex: 0 0 124px;
    border-radius: var(--ff-radius-card);
    overflow: hidden;
    background: var(--ff-raised);
    box-shadow: inset 0 0 0 1px var(--ff-card-outline);
    display: flex;
    align-items: center;
    justify-content: center;

    img { width: 100%; height: 100%; object-fit: cover; display: block; }
}

.hero-initial {
    font-size: 38px;
    font-weight: 600;
    color: var(--ff-text-2);
}

.hero-info {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-3);
}

.hero-title-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--ff-sp-2);

    h1 {
        margin: 0 var(--ff-sp-1) 0 0;
        font-size: 22px;
        font-weight: 600;
        color: var(--ff-text-1);
    }
}

/* 小信息块一律"相对值 + 发丝边"：它们压在玻璃 hero 上，绝对灰会随背后的底色翻面
   （`--ff-tag-bg` 那套是给实心面板的，见 tokens 里两条注释的分工）。 */
.pill {
    padding: 2px 9px;
    border-radius: 999px;
    background: var(--ff-tag-glass-bg);
    box-shadow: inset 0 0 0 1px var(--ff-tag-glass-line);
    color: var(--ff-text-1);
    font-size: var(--ff-fs-meta);
}

.pill-muted { color: var(--ff-text-2); }

.meta-group {
    display: flex;
    align-items: flex-start;
    gap: var(--ff-sp-3);
}

.meta-label {
    flex: 0 0 56px;
    padding-top: 3px;
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}

.chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 10px;
    border-radius: var(--ff-radius-pill, 6px);
    background: var(--ff-tag-glass-bg);
    box-shadow: inset 0 0 0 1px var(--ff-tag-glass-line);
    color: var(--ff-text-1);
    font-size: var(--ff-fs-meta);
}

.chip-del {
    border: 0;
    padding: 0 2px;
    background: transparent;
    color: var(--ff-text-2);
    font-size: 13px;
    line-height: 1;
    cursor: pointer;

    &:hover { color: var(--ff-text-1); }
}

.works-section {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-3);
}

.section-head {
    display: flex;
    align-items: baseline;
    gap: var(--ff-sp-2);

    h2 {
        margin: 0;
        font-size: var(--ff-fs-title);
        font-weight: 600;
        color: var(--ff-text-1);
    }
}

.section-count {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.works-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(360px, 1fr));
    gap: var(--ff-sp-3);
}

.work-card {
    display: flex;
    gap: var(--ff-sp-3);
    padding: var(--ff-sp-2);
    border-radius: var(--ff-radius-card);
    background: var(--ff-panel);
    box-shadow: inset 0 0 0 1px var(--ff-card-outline);
    transition: transform 160ms var(--ff-ease-move), box-shadow 160ms var(--ff-ease-move);

    &:hover {
        transform: translateY(-1px);
        box-shadow: var(--ff-shadow-1), inset 0 0 0 1px var(--ff-highlight-line);
    }
}

.work-cover {
    position: relative;
    flex: 0 0 156px;
    aspect-ratio: 16 / 10;
    border-radius: var(--ff-radius-ctl);
    overflow: hidden;
    background: var(--ff-raised);
    display: flex;
    align-items: center;
    justify-content: center;

    &.clickable { cursor: pointer; }

    img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
    }
}

.cover-fallback {
    color: var(--ff-text-2);
    opacity: 0.6;
}

.date-badge {
    position: absolute;
    left: 6px;
    bottom: 6px;
    padding: 1px 6px;
    border-radius: var(--ff-radius-pill, 6px);
    background: var(--ff-badge-bg);
    backdrop-filter: var(--ff-badge-blur);
    color: var(--ff-on-highlight);
    font-size: 10px;
    font-variant-numeric: tabular-nums;
}

.work-info {
    flex: 1 1 auto;
    min-width: 0;
    padding: 2px 4px 2px 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.work-code-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
}

.code-text {
    font-size: var(--ff-fs-eyebrow);
    font-weight: 500;
    color: var(--ff-text-2);
}

.off-pill {
    padding: 1px 6px;
    border-radius: 999px;
    /* 10px 小字 + 暗色近底色 = 读不出来，所以跟类型标签共用同一组 token（2026-11-29） */
    background: var(--ff-tag-bg);
    color: var(--ff-tag-text);
    font-size: 10px;
}

.work-title {
    margin: 0;
    font-size: var(--ff-fs-body);
    font-weight: 500;
    line-height: 1.4;
    color: var(--ff-text-1);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
}

.work-acts {
    margin-top: auto;
    display: flex;
    align-items: center;
    gap: 4px;
}

.acts-spacer { flex: 1 1 auto; }

.act-ico {
    width: 28px;
    height: 28px;
    padding: 0;
    border: 0;
    border-radius: var(--ff-radius-ctl);
    /* ⚠️ 底不能再用 `--ff-raised`：它压在 `--ff-panel` 的卡片上只差 5 级，
       深色下四颗按钮和卡面糊成一片（主人 2026-11-30："静态背景色太浅，没有对比"）。
       小面积块压在不透明面板上 ⇒ 用 `--ff-field`（`--ff-tag-bg` 的同一个值，
       判据就是"靠和所在面的明度差定界"，不是靠描边）。 */
    background: var(--ff-field);
    color: var(--ff-text-1);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background-color 140ms var(--ff-ease-move), transform 140ms var(--ff-ease-enter);

    /* 底已经是 `--ff-field` ⇒ 悬停只能再离一档，用 `--ff-ctl-on`
       （深色下 `--ff-ctl-hover` == `--ff-field` 同一个 #313131，悬停等于没反应） */
    &:hover { background: var(--ff-ctl-on); }
    &:active { transform: scale(0.94); }

    /* 删除：只染图标和悬停底，**不涂整块红**（一块红在卡片里比内容还响） */
    &.is-danger {
        color: var(--ff-danger);

        &:hover { background: var(--ff-danger-weak); }
    }
}

.empty-card {
    padding: var(--ff-sp-6);
    border-radius: var(--ff-radius-card);
    background: var(--ff-panel);
    box-shadow: inset 0 0 0 1px var(--ff-card-outline);
    text-align: center;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--ff-sp-2);
}

.empty-title {
    font-size: var(--ff-fs-title);
    font-weight: 500;
    color: var(--ff-text-1);
}

.empty-desc {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.mono { font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace; }

.avatar-modal-body {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-4);
}

.field-row {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-2);
}

.danger-row {
    padding-top: var(--ff-sp-2);
    border-top: 1px solid var(--ff-line);
}

.field-lbl {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.hidden-file { display: none; }

.url-row {
    display: flex;
    gap: var(--ff-sp-2);
}

.confirm-desc {
    margin: 0;
    font-size: var(--ff-fs-body);
    line-height: 1.6;
    color: var(--ff-text-2);

    /* 句子里被强调的那半句（"什么不会动"）要压过正文，否则整段都是灰的没人读 */
    b {
        color: var(--ff-text-1);
        font-weight: 500;
    }
}

.confirm-body {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-2);
}

.confirm-foot {
    display: flex;
    justify-content: flex-end;
    gap: var(--ff-sp-2);
}
</style>
