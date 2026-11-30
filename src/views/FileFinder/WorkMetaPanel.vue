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

        <div v-else-if="!work" class="mp-empty-state">
            <div class="mp-empty-title">暂无入库资料</div>
            <div class="mp-empty-desc">尚未写入资料库，可通过「补全影片资料」抓取信息。</div>
        </div>

        <template v-else>
            <header class="mp-head">
                <h2 class="mp-title" :title="work.title || work.workKey">{{ work.title || work.workKey }}</h2>
                <div class="mp-sub">
                    <span class="mono code-text">{{ work.workKey }}</span>
                    <template v-if="work.releaseDate">
                        <span class="dot">·</span>
                        <span>{{ work.releaseDate }}</span>
                    </template>
                    <template v-if="work.duration">
                        <span class="dot">·</span>
                        <span>{{ work.duration }}</span>
                    </template>
                </div>
            </header>

            <dl v-if="hasSpecs" class="mp-specs">
                <div v-if="work.director" class="spec-row">
                    <dt>导演</dt>
                    <dd :title="work.director">{{ work.director }}</dd>
                </div>
                <div v-if="work.studio" class="spec-row">
                    <dt>片商</dt>
                    <dd :title="work.studio">{{ work.studio }}</dd>
                </div>
                <div v-if="work.series" class="spec-row">
                    <dt>系列</dt>
                    <dd :title="work.series">{{ work.series }}</dd>
                </div>
            </dl>

            <p v-if="work.summary" class="mp-summary" :title="work.summary">{{ work.summary }}</p>

            <section class="mp-block">
                <div class="block-head">
                    <h3>演员</h3>
                </div>
                <div v-if="work.actors.length" class="actor-chips">
                    <button v-for="a in work.actors" :key="a.actorId" type="button" class="chip"
                        :title="`查看 ${a.canonicalName}`" @click="emit('open-actor', a.actorId)">
                        <img v-if="a.avatarThumb" :src="thumbUrl(a.avatarThumb)" alt="" />
                        <span v-else class="chip-avatar-fallback">{{ a.canonicalName.slice(0, 1) }}</span>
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
                <div v-else class="mp-empty">暂无演员</div>
            </section>

            <section v-if="work.tags.length" class="mp-block">
                <div class="block-head"><h3>类型</h3></div>
                <div class="mp-tags">
                    <span v-for="t in work.tags" :key="t" class="tag">{{ t }}</span>
                </div>
            </section>

            <section v-if="work.locations.length" class="mp-block">
                <div class="block-head"><h3>位置</h3></div>
                <div class="loc-list">
                    <button v-for="loc in work.locations" :key="`${loc.serial}${loc.relPath}`" type="button"
                        class="loc-row" :class="{ off: !loc.online }" :title="loc.path" @click="openLocation(loc)">
                        <span class="loc-kind">{{ loc.kind === 'bare-file' ? '文件' : '目录' }}</span>
                        <span class="loc-path mono">{{ loc.online ? loc.path : `#${loc.serial}/${loc.relPath}` }}</span>
                        <span class="loc-act">{{ loc.online ? (loc.kind === 'bare-file' ? '播放' : '打开') : '离线' }}</span>
                    </button>
                </div>
            </section>
        </template>

        <!-- 这里刻意**没有任何编辑动作**（原「分配 / 编辑」「清除资料」已移除，2026-11-29）：
             这是沉浸浏览的前台，一进来就该只看见片子本身。
             演员分配在「演员」页有入口；清除资料的端点（`/library/work/meta/clear`）保留，
             但不再挂在这个浮层上。 -->
    </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { ipcRenderer } from 'electron';
import { NIcon } from 'naive-ui';
import { FemaleOutline, MaleOutline } from '@vicons/ionicons5';
import useNotify from '@/hooks/useNotify';
import { thumbUrl } from '@/utils/thumb';
import type { WorkDetailRow, WorkLocationRow } from '@/views/Actors/libraryApi';

const props = defineProps<{
    work: WorkDetailRow | null;
    loading?: boolean;
}>();

const emit = defineEmits<{
    'open-actor': [string];
    'refresh-work': [];
}>();

const notify = useNotify();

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
    animation: mp-pulse 1.4s ease-in-out infinite;
}

.sk-title { width: 92%; height: 20px; }
.sk-sub { width: 52%; height: 14px; margin-bottom: var(--ff-sp-2); }
.sk-line { width: 100%; height: 14px; }
.sk-short { width: 64%; }

@keyframes mp-pulse {
    0%, 100% { opacity: 0.5; }
    50% { opacity: 0.9; }
}

.mp-empty-state {
    padding: var(--ff-sp-4) 0;
}

.mp-empty-title {
    font-size: var(--ff-fs-body);
    font-weight: 500;
    color: var(--ff-text-1);
    margin-bottom: 4px;
}

.mp-empty-desc {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
    line-height: 1.5;
}

.mp-head {
    display: flex;
    flex-direction: column;
    gap: 6px;
}

.mp-title {
    margin: 0;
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

.code-text {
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
        color: var(--ff-text-1);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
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
    border-radius: var(--ff-radius-pill, 6px);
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
    padding: 3px 10px 3px 3px;
    /* 玻璃栏上的胶囊：相对薄涂 + 发丝边（判据见 tokens 的 `--ff-tag-glass-*`） */
    border: 1px solid var(--ff-tag-glass-line);
    border-radius: 999px;
    background: var(--ff-tag-glass-bg);
    color: var(--ff-text-1);
    cursor: pointer;
    font-size: var(--ff-fs-meta);
    transition: border-color 140ms var(--ff-ease-move), background-color 140ms var(--ff-ease-move);

    &:hover {
        border-color: var(--ff-highlight-line);
        background: var(--ff-highlight-weak);
    }

    img, .chip-avatar-fallback {
        width: 22px;
        height: 22px;
        border-radius: 50%;
        flex: 0 0 22px;
    }

    img { object-fit: cover; }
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
    padding: 2px 8px;
    border-radius: var(--ff-radius-pill, 6px);
    /* ⚠️ 这一栏是**半透玻璃**（`--ff-tip-bg`，背后就是封面），不是实心面板：
       绝对灰在这里会翻面 —— 亮海报下不透明 #313131 反而比面板更暗，整片标签读作
       "背景脏了一块"（主人 2026-11-30 第二次报"tag 还是很难看清"）。
       ⇒ 相对薄涂 + 1px 发丝边，永远跟底走，不赌背后多亮。 */
    background: var(--ff-tag-glass-bg);
    box-shadow: inset 0 0 0 1px var(--ff-tag-glass-line);
    font-size: var(--ff-fs-eyebrow);
    font-weight: 500;
    color: var(--ff-text-1);
}

.mp-empty {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.loc-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
}

.loc-row {
    display: flex;
    align-items: center;
    gap: var(--ff-sp-2);
    padding: 5px 8px;
    border: 0;
    border-radius: var(--ff-radius-ctl);
    /* 同一条判据：这一行也长在玻璃栏上 ⇒ 相对薄涂，不用 `--ff-raised`（会随封面亮度翻面） */
    background: var(--ff-tag-glass-bg);
    box-shadow: inset 0 0 0 1px var(--ff-tag-glass-line);
    color: var(--ff-text-1);
    text-align: left;
    cursor: pointer;
    font-size: var(--ff-fs-meta);
    transition: background-color 140ms var(--ff-ease-move);

    &:hover:not(.off) {
        background: var(--ff-highlight-weak);
        .loc-act { color: var(--ff-highlight); }
    }

    &.off {
        opacity: 0.65;
        color: var(--ff-text-2);
        cursor: default;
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
