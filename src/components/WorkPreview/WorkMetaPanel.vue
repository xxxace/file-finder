<template>
    <!-- 作品资料栏（**唯一实现**）：放大浮层的侧栏与详情浮层的主体共用这一份。
         克制排版：主标题独立突出，副信息一行收拢，导演/片商/系列紧凑同行，去掉调试性的来源站噪音。 -->
    <div class="mp">
        <div v-if="!work && loading" class="mp-skeleton" aria-busy="true">
            <div class="sk sk-title" />
            <div class="sk sk-title sk-short" />
            <div class="sk sk-sub" />
            <div class="sk sk-line" />
            <div class="sk sk-line" />
            <div class="sk sk-line sk-short" />
        </div>

        <!-- 有资料 -->
        <template v-else-if="work">
            <header class="mp-head">
                <!-- 复制 + 编辑：静息不可见，hover / focus 才现（与演员区的 ＋ 同一条规矩） -->
                <div class="mp-head-acts">
                    <CopyButton v-if="work.title" class="mp-copy" :text="work.title" label="复制标题" />
                    <button type="button" class="panel-act" v-tip="'编辑资料'" aria-label="编辑作品资料"
                        @click="emit('edit-meta')">
                        <n-icon :component="CreateOutline" :size="13" />
                    </button>
                </div>
                <h2 class="mp-title" :title="work.title || work.workKey">{{ work.title || work.workKey }}</h2>
                <div class="mp-sub">
                    <span class="code-wrap">
                        <span class="mono code-text">{{ work.workKey }}</span>
                        <CopyButton v-if="work.workKey" class="mp-copy" :text="originalWorkCode(work.workKey, work.locations)" label="复制番号" />
                    </span>
                    <template v-if="work.releaseDate">
                        <span class="dot">·</span>
                        <button v-if="releaseYear" type="button" class="meta-link"
                            :title="`在片库筛选 ${releaseYear} 年作品`" @click="emit('click-year', releaseYear)">
                            {{ work.releaseDate }}
                        </button>
                        <span v-else>{{ work.releaseDate }}</span>
                    </template>
                    <template v-if="work.duration">
                        <span class="dot">·</span>
                        <span>{{ durationLabel(work.duration) }}</span>
                    </template>
                </div>
            </header>

            <dl v-if="hasSpecs" class="mp-specs">
                <div v-if="work.director" class="spec-row">
                    <dt>导演</dt>
                    <dd :title="work.director">
                        <button type="button" class="meta-link" :title="`在片库筛选导演：${work.director}`"
                            @click="emit('click-director', work.director)">{{ work.director }}</button>
                    </dd>
                </div>
                <div v-if="work.studio" class="spec-row">
                    <dt>片商</dt>
                    <dd :title="work.studio">
                        <button type="button" class="meta-link" :title="`在片库筛选片商：${work.studio}`"
                            @click="emit('click-studio', work.studio)">{{ work.studio }}</button>
                    </dd>
                </div>
                <div v-if="work.series" class="spec-row">
                    <dt>系列</dt>
                    <dd :title="work.series">
                        <button type="button" class="meta-link" :title="`在片库筛选系列：${work.series}`"
                            @click="emit('click-series', work.series)">{{ work.series }}</button>
                    </dd>
                </div>
            </dl>

            <p v-if="work.summary" class="mp-summary" :title="work.summary">{{ work.summary }}</p>

            <!-- 与「类型」「位置」同一判据：没有内容就整块不出现。
                 原来这一块永远在、没有演员时写一句「暂无演员」—— 和空态卡片是同一类噪音
                 （2026-12-02 主人："用户知道的"）。 -->
            <section v-if="work.actors.length" class="mp-block">
                <div class="block-head">
                    <h3>演员</h3>
                    <!-- 静息不可见，hover 或键盘 focus 才现（2026-12-02）：
                         2026-11-29 那条「浮层不放编辑动作」要的是**一进来只看见片子本身**，
                         不是"永不可编辑"。改字段 / 清资料仍然不在这一层。
                         ⚠️ 整块 `v-if="work.actors.length"` 保留：0 演员的作品走「待分配」那条路，
                            不要为了挂这个按钮把空块留在资料卡上。 -->
                    <button type="button" class="panel-act" v-tip="'补演员 / 移除错的'"
                        aria-label="编辑本片演员" @click="emit('edit-actors')">
                        <n-icon :component="AddOutline" :size="13" />
                    </button>
                </div>
                <div class="actor-chips">
                    <button v-for="a in work.actors" :key="a.actorId" type="button" class="chip"
                        :class="{ 'is-self': activeActorId === a.actorId }"
                        :disabled="activeActorId === a.actorId"
                        :title="activeActorId === a.actorId ? `当前正在查看 ${a.canonicalName}` : `查看 ${a.canonicalName}`"
                        @click="emit('open-actor', a.actorId)">
                        <img v-if="a.avatarThumb && !failedAvatars.has(a.avatarThumb)" :src="thumbUrl(a.avatarThumb)" alt=""
                            @error="onAvatarError(a.avatarThumb)" />
                        <span v-else class="chip-avatar-fallback">{{ avatarInitial(a.canonicalName) }}</span>
                        <span class="chip-name">{{ a.canonicalName }}</span>
                        <!-- 性别：站点只在 javdb 那几部给得出（读 ♀/♂ 符号），javbus 一律没有，
                             所以库里 97% 的演员是 `unknown`。这个库的"演员"绝大多数是女性，
                             男性已在库里显式标成 `male`（走下面那支）—— 因此 unknown 按女性显示。
                             错标的代价（把男优画成女性）远小于"整栏一个图标都没有"的困惑；
                             要纠正就在「演员」页改，改完这里立刻跟着变。 -->
                        <n-icon v-if="a.gender !== 'male'" :component="FemaleOutline" :size="12"
                            class="gender-ico is-female" />
                        <n-icon v-else :component="MaleOutline" :size="12" class="gender-ico is-male" />
                    </button>
                </div>
            </section>

            <section v-if="work.tags.length" class="mp-block">
                <div class="block-head"><h3>类型</h3></div>
                <div class="mp-tags">
                    <button v-for="t in work.tags" :key="t" type="button" class="tag"
                        :title="`在片库筛选类型：${t}`" @click="emit('click-tag', t)">{{ t }}</button>
                </div>
            </section>

            <section v-if="work.locations.length" class="mp-block">
                <div class="block-head"><h3>位置</h3></div>
                <div class="loc-list">
                    <div v-for="loc in work.locations" :key="`${loc.serial}${loc.relPath}`"
                        class="loc-row" :class="{ off: !loc.online }">
                        <button type="button" class="loc-main" :title="loc.path" @click="openLocation(loc)">
                            <span class="loc-kind">{{ loc.kind === 'bare-file' ? '文件' : '目录' }}</span>
                            <!-- 离线时 serial 是一串没人认得的数字 ⇒ 用主人录的盘别名；
                                 `loc.path` 仍是真正的锚点（#serial/...），只是**显示**换了脸。 -->
                            <span class="loc-path mono">{{ loc.online ? loc.path : `#${loc.label || loc.serial}/${loc.relPath}` }}</span>
                            <span class="loc-act">{{ loc.online ? (loc.kind === 'bare-file' ? '播放' : '打开') : '离线' }}</span>
                        </button>
                        <button type="button" class="loc-locate" v-tip="'在文件页定位'" aria-label="在文件页定位"
                            @click="emit('locate-in-files', loc)">
                            <n-icon :component="LocateOutline" :size="12" />
                            <span>定位</span>
                        </button>
                    </div>
                </div>
            </section>
        </template>

        <!-- 2026-12-02：演员区多了一个 ＋（静息不可见）。除此之外仍然**没有任何编辑动作** ——
             原「分配 / 编辑」「清除资料」的移除（2026-11-29）继续有效：
             这是沉浸浏览的前台，一进来就该只看见片子本身。
             清除资料的端点（`/library/work/meta/clear`）保留，但不再挂在这个浮层上。 -->
    </div>
</template>

<script setup lang="ts">
import { computed, reactive } from 'vue';
import { ipcRenderer } from 'electron';
import { NIcon } from 'naive-ui';
import { AddOutline, CreateOutline, FemaleOutline, LocateOutline, MaleOutline } from '@vicons/ionicons5';
import useNotify from '@/hooks/useNotify';
import { thumbUrl } from '@/utils/thumb';
import { originalWorkCode } from '@/utils/workCode';
import { durationLabel } from './durationLabel';
import CopyButton from '@/components/CopyButton.vue';
import type { WorkDetailRow, WorkLocationRow } from '@/api/library';

const props = defineProps<{
    work: WorkDetailRow | null;
    loading?: boolean;
    /** 在演员主页内预览作品时传入，禁用跳转到当前演员自己 */
    activeActorId?: string;
}>();

const emit = defineEmits<{
    'open-actor': [string];
    'click-tag': [string];
    'click-studio': [string];
    'click-series': [string];
    'click-year': [string];
    'click-director': [string];
    'locate-in-files': [WorkLocationRow];
    'refresh-work': [];
    /** 演员区 ＋：交给宿主开编辑弹窗（这一层不持有"谁能改库"的判断） */
    'edit-actors': [];
    /** 标题区铅笔：编辑作品的资料字段 */
    'edit-meta': [];
}>();

const notify = useNotify();
const failedAvatars = reactive(new Set<string>());

const onAvatarError = (key: string) => {
    failedAvatars.add(key);
};

// 用码点切分避免把 emoji / 代理对切成半个乱码字符
const avatarInitial = (name: string) => Array.from((name ?? '').trim())[0] || '?';

const releaseYear = computed(() => {
    const match = /^(\d{4})/.exec(props.work?.releaseDate ?? '');
    return match ? match[1] : '';
});

const hasSpecs = computed(() => Boolean(props.work?.director || props.work?.studio || props.work?.series));

async function openLocation(loc: WorkLocationRow) {
    if (!loc.online) {
        notify('info', '预览', `这块盘不在线：${loc.path}`);
        return;
    }
    const err = await ipcRenderer.invoke('openFile', loc.path);
    if (err) notify('error', '预览', String(err));
}
</script>

<style lang="less" scoped>
.mp {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-4);
    min-width: 0;
}

.mp-skeleton {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-2);
}

.sk {
    border-radius: 4px;
    background: var(--ff-raised);
    /* 不做脉冲动画：这块骨相常驻在 `backdrop-filter` 玻璃里，透明度动画会带着整片玻璃
       每帧重采样。它现在只在"本次会话第一次打开"出现几十毫秒，静态即可（2026-12-02）。 */
}

.sk-title { width: 92%; height: 20px; }
.sk-sub { width: 52%; height: 14px; margin-bottom: var(--ff-sp-2); }
.sk-line { width: 100%; height: 14px; }
.sk-short { width: 64%; }

.mp-head {
    position: relative;   /* 标题右上角动作组是绝对定位，不参与标题的排版 */
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.mp-title {
    margin: 0;
    padding-right: 42px;   /* 给右上角「复制标题 + 铅笔」两枚 18px 按钮留位 */
    font-size: 18px;
    font-weight: 600;
    line-height: 1.4;
    color: var(--ff-text-1);
    word-break: break-word;
}

.mp-sub {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
    font-variant-numeric: tabular-nums;
}

.code-wrap {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
    max-width: 100%;
}

.code-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--ff-text-1);
    font-weight: 500;
}

.dot { opacity: 0.5; }

.mp-specs {
    margin: 0;
    padding: var(--ff-sp-2) 0;
    border-top: 1px solid var(--ff-line);
    border-bottom: 1px solid var(--ff-line);
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.spec-row {
    display: flex;
    align-items: baseline;
    gap: var(--ff-sp-3);
    font-size: var(--ff-fs-meta);
    line-height: 1.45;
    min-width: 0;

    dt {
        flex: 0 0 36px;
        color: var(--ff-text-2);
    }

    dd {
        margin: 0;
        flex: 1 1 auto;
        min-width: 0;
        display: flex;
        align-items: baseline;
        color: var(--ff-text-1);
    }
}

.meta-link {
    display: inline-block;
    max-width: 100%;
    padding: 0 4px;
    margin: 0 -4px;
    border: 0;
    border-radius: var(--ff-r-ctl);
    background: transparent;
    color: inherit;
    font: inherit;
    line-height: inherit;
    text-align: left;
    cursor: pointer;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    transition: color 140ms var(--ff-ease-move), background-color 140ms var(--ff-ease-move);

    &:hover,
    &:focus-visible {
        color: var(--ff-highlight);
        background: var(--ff-highlight-weak);
        outline: none;
    }
}

.mp-summary {
    margin: 0;
    font-size: var(--ff-fs-body);
    line-height: 1.65;
    color: var(--ff-text-2);
    display: -webkit-box;
    -webkit-line-clamp: 5;
    -webkit-box-orient: vertical;
    overflow: hidden;
    overflow-wrap: anywhere;
}

/* 资料卡上的编辑入口（演员区 ＋ / 标题区铅笔）：**静息不可见**，hover 或键盘 focus 才现。
   ⚠️ 不能用 display:none —— 那样键盘永远 tab 不到，等于对键盘用户不存在。
   判据（2026-11-29 主人裁决）：一进来看见的只有片子本身，不是一排按钮。 */
.panel-act {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    padding: 0;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--ff-text-2);
    cursor: pointer;
    opacity: 0;
    transition: opacity 140ms var(--ff-ease-move), color 140ms var(--ff-ease-move),
        background-color 140ms var(--ff-ease-move);

    &:hover {
        color: var(--ff-text-1);
        background: var(--ff-ctl-hover);
    }

    &:focus-visible { opacity: 1; }
}

.mp:hover .panel-act { opacity: 1; }
.mp:hover .mp-copy { opacity: 1; }

/* 标题右上角动作组：不占标题的排版位，标题再长也不会把按钮挤走 */
.mp-head-acts {
    position: absolute;
    top: -1px;
    right: 0;
    display: flex;
    align-items: center;
    gap: 2px;
}

.mp-block {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-2);
}

.block-head {
    display: flex;
    align-items: center;
    justify-content: space-between;


    h3 {
        margin: 0;
        font-size: var(--ff-fs-meta);
        font-weight: 500;
        color: var(--ff-text-2);
    }
}

.link-btn {
    border: 0;
    padding: 2px 6px;
    border-radius: var(--ff-r-pill);
    background: transparent;
    color: var(--ff-text-2);
    font-size: var(--ff-fs-meta);
    cursor: pointer;
    transition: background-color 140ms var(--ff-ease-move), color 140ms var(--ff-ease-move);

    &:hover {
        background: var(--ff-ctl-hover);
        color: var(--ff-text-1);
    }
}

.actor-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
}

.chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    max-width: 100%;
    padding: 3px 10px 3px 3px;
    /* 玻璃栏上的胶囊：相对薄涂 + 发丝边（判据见 tokens 的 `--ff-tag-glass-*`） */
    border: 1px solid var(--ff-tag-glass-line);
    border-radius: 999px;
    background: var(--ff-tag-glass-bg);
    color: var(--ff-text-1);
    cursor: pointer;
    font-size: var(--ff-fs-meta);
    transition: border-color 140ms var(--ff-ease-move), background-color 140ms var(--ff-ease-move);

    &:hover:not(:disabled) {
        border-color: var(--ff-highlight-line);
        background: var(--ff-highlight-weak);
    }

    &.is-self {
        cursor: default;
        border-color: var(--ff-highlight-line);
    }

    img, .chip-avatar-fallback {
        width: 22px;
        height: 22px;
        border-radius: 50%;
        flex: 0 0 22px;
    }

    img { object-fit: cover; }
}

.chip-name {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.chip-avatar-fallback {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    /**
     * 底要跟所在面**拉开明度差**，而这里的所在面是**半透玻璃**（`--ff-tip-bg`，背后是封面）
     * ⇒ 只能给相对值：白/黑薄涂 + 发丝边，永远跟着底走（2026-11-30 第二次修）。
     */
    background: var(--ff-tag-glass-bg);
    color: var(--ff-text-1);
    /* 照片头像靠像素定界，占位圆得自己画一圈边才立得住 */
    box-shadow: inset 0 0 0 1px var(--ff-tag-glass-line);
    font-size: var(--ff-fs-eyebrow);
    font-weight: 500;
}

.gender-ico {
    flex: 0 0 auto;
    &.is-female { color: var(--ff-gender-female); }
    &.is-male { color: var(--ff-gender-male); }
}

.mp-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
}

.tag {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    padding: 2px 8px;
    border: 0;
    border-radius: var(--ff-r-pill);
    /* ⚠️ 这一栏是**半透玻璃**（`--ff-tip-bg`，背后就是封面），不是实心面板：
       绝对灰在这里会翻面 —— 亮海报下不透明 #313131 反而比面板更暗，整片标签读作
       "背景脏了一块"（主人 2026-11-30 第二次报"tag 还是很难看清"）。
       ⇒ 相对薄涂 + 1px 发丝边，永远跟底走，不赌背后多亮。 */
    background: var(--ff-tag-glass-bg);
    box-shadow: inset 0 0 0 1px var(--ff-tag-glass-line);
    font-family: inherit;
    font-size: var(--ff-fs-eyebrow);
    font-weight: 500;
    line-height: 1.5;
    color: var(--ff-text-1);
    cursor: pointer;
    transition: background-color 140ms var(--ff-ease-move), box-shadow 140ms var(--ff-ease-move),
        color 140ms var(--ff-ease-move);

    &:hover,
    &:focus-visible {
        background: var(--ff-highlight-weak);
        box-shadow: inset 0 0 0 1px var(--ff-highlight-line);
        color: var(--ff-highlight);
        outline: none;
    }
}

.loc-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
}

.loc-row {
    display: flex;
    align-items: stretch;
    border-radius: var(--ff-r-ctl);
    /* 同一条判据：这一行也长在玻璃栏上 ⇒ 相对薄涂，不用 `--ff-raised`（会随封面亮度翻面） */
    background: var(--ff-tag-glass-bg);
    box-shadow: inset 0 0 0 1px var(--ff-tag-glass-line);
    color: var(--ff-text-1);
    font-size: var(--ff-fs-meta);
    overflow: hidden;
}

.loc-main {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: var(--ff-sp-2);
    padding: 5px 8px;
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition: background-color 140ms var(--ff-ease-move);

    &:hover,
    &:focus-visible {
        background: var(--ff-highlight-weak);
        outline: none;
        .loc-act { color: var(--ff-highlight); }
    }

    .loc-row.off & {
        opacity: 0.65;
        color: var(--ff-text-2);
        cursor: default;

        &:hover,
        &:focus-visible {
            background: transparent;
            .loc-act { color: var(--ff-text-2); }
        }
    }
}

.loc-locate {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    gap: 3px;
    padding: 0 8px;
    border: 0;
    border-left: 1px solid var(--ff-tag-glass-line);
    background: transparent;
    color: var(--ff-text-2);
    font-family: inherit;
    font-size: var(--ff-fs-eyebrow);
    cursor: pointer;
    transition: background-color 140ms var(--ff-ease-move), color 140ms var(--ff-ease-move);

    &:hover,
    &:focus-visible {
        background: var(--ff-highlight-weak);
        color: var(--ff-highlight);
        outline: none;
    }
}

.loc-kind {
    flex: 0 0 auto;
    color: var(--ff-text-2);
    font-size: var(--ff-fs-eyebrow);
}

.loc-path {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--ff-fs-eyebrow);
}

.loc-act {
    flex: 0 0 auto;
    color: var(--ff-text-2);
    font-size: var(--ff-fs-eyebrow);
}

.mono { font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace; }
</style>
