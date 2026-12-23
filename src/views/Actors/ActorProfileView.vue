<template>
    <!-- 全幅演员主页：动作按钮通过 Teleport 并入 ShellHeader 右侧动作槽；所有破坏性操作均带二次确认防呆；
         作品卡片操作统一为紧凑纯 icon 按钮组（播放 / 文件夹 / 视图 / 拆出）。 -->
    <div class="profile-page">
        <svg class="pf-sprite" aria-hidden="true">
            <symbol id="pf-ico-film" viewBox="0 0 512 512">
                <rect x="48" y="96" width="416" height="320" rx="28" ry="28" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="32" />
                <rect x="384" y="336" width="80" height="80" rx="28" ry="28" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="32" />
                <rect x="384" y="256" width="80" height="80" rx="28" ry="28" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="32" />
                <rect x="384" y="176" width="80" height="80" rx="28" ry="28" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="32" />
                <rect x="384" y="96" width="80" height="80" rx="28" ry="28" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="32" />
                <rect x="48" y="336" width="80" height="80" rx="28" ry="28" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="32" />
                <rect x="48" y="256" width="80" height="80" rx="28" ry="28" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="32" />
                <rect x="48" y="176" width="80" height="80" rx="28" ry="28" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="32" />
                <rect x="48" y="96" width="80" height="80" rx="28" ry="28" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="32" />
                <path d="M128 256h256" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="32" />
            </symbol>
            <symbol id="pf-ico-play" viewBox="0 0 512 512">
                <path d="M112 111v290c0 17.44 17 28.52 31 20.16l247.9-148.37c12.12-7.25 12.12-26.33 0-33.58L143 90.84c-14-8.36-31 2.72-31 20.16z" fill="none" stroke="currentColor" stroke-miterlimit="10" stroke-width="32" />
            </symbol>
            <symbol id="pf-ico-folder" viewBox="0 0 512 512">
                <path d="M64 192v-72a40 40 0 0 1 40-40h75.89a40 40 0 0 1 22.19 6.72l27.84 18.56a40 40 0 0 0 22.19 6.72H408a40 40 0 0 1 40 40v40" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="32" />
                <path d="M47.99 226.23L63.8 392.41A32 32 0 0 0 95.67 422h320.66a32 32 0 0 0 31.87-29.59l15.81-166.18A32 32 0 0 0 432.14 192H79.86a32 32 0 0 0-31.87 34.23z" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="32" />
            </symbol>
            <symbol id="pf-ico-locate" viewBox="0 0 512 512">
                <path d="M256 96V56M256 456v-40M416 256h40M56 256h40" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="32" />
                <circle cx="256" cy="256" r="144" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="32" />
                <circle cx="256" cy="256" r="48" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="32" />
            </symbol>
            <symbol id="pf-ico-unlink" viewBox="0 0 512 512">
                <path d="M208 352h-64a96 96 0 0 1 0-192h64" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="36" />
                <path d="M304 160h64a96 96 0 0 1 0 192h-64" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="36" />
            </symbol>
            <symbol id="pf-ico-trash" viewBox="0 0 512 512">
                <path d="M112 112l20 320c.95 18.49 14.4 32 32 32h184c17.67 0 30.87-13.51 32-32l20-320" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="32" />
                <path d="M80 112h352" fill="none" stroke="currentColor" stroke-linecap="round" stroke-miterlimit="10" stroke-width="32" />
                <path d="M192 112V72a23.93 23.93 0 0 1 24-24h80a23.93 23.93 0 0 1 24 24v40" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="32" />
                <path d="M256 176v224M184 176l8 224M328 176l-8 224" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="32" />
            </symbol>
        </svg>
        <Teleport v-if="headerOwner && actor" :to="SHELL_HEADER_SLOTS.actions">
            <div class="nav-acts">
                <!-- 在片库查看作品：切回作品视角并置为 [演员: 该人] -->
                <button type="button" class="nav-btn" @click="emit('view-in-library', actor.actorId)">
                    <n-icon :component="FilmOutline" :size="14" />
                    <span>在片库查看作品</span>
                </button>
                <!-- 编辑模式必须有常驻标识：否则用户不知道"为什么突然多了两个红按钮" -->
                <span v-if="editing" class="edit-badge">编辑中</span>
                <!-- 编辑资料放顶栏常驻（保留唯一明显入口，不再在 ⋯ 菜单里重复）。 -->
                <button type="button" class="nav-btn" @click="profileEditor = true">
                    <n-icon :component="CreateOutline" :size="14" />
                    <span>编辑资料</span>
                </button>
                <button type="button" class="nav-btn"
                    :class="{ 'is-paused': profileJobStatus === 'paused' }"
                    @click="emit('fill-profile', actor.actorId)">
                    <n-icon :component="SparklesOutline" :size="14" />
                    <span>{{ profileButtonLabel }}</span>
                </button>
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
        </Teleport>

        <div ref="bodyRef" class="profile-body" @scroll.passive="onBodyScroll" @wheel.passive="cancelSnap"
            @pointerdown.passive="onBodyPointerDown">
            <div v-if="loading && !actor" class="profile-skeleton" aria-busy="true">
                <div class="sk sk-hero" />
                <div class="sk-works">
                    <div v-for="i in 6" :key="i" class="work-card sk-work-card">
                        <div class="work-cover sk" />
                        <div class="work-info">
                            <span class="sk sk-wcode" />
                            <span class="sk sk-wtitle" />
                            <span class="sk sk-wtitle sk-wshort" />
                        </div>
                    </div>
                </div>
            </div>

            <EmptyState
                v-else-if="!actor"
                title="找不到这位演员的资料"
                desc="可能已被合并或移除，返回演员墙查看最新列表。"
            >
                <template #actions>
                    <button type="button" class="ffo-btn ffo-btn--outline" @click="emit('back')">返回演员墙</button>
                </template>
            </EmptyState>

            <template v-else>
                <section ref="heroRef" class="hero">
                    <!-- 环境底：拿**本人头像**自己糊自己（与详情浮层同一套手法），
                         没有头像就不画这一层 —— 空图会糊出一块纯灰，比没有更难看。 -->
                    <div v-if="actor.avatarThumb" class="hero-ambient" aria-hidden="true">
                        <img :src="thumbUrl(actor.avatarThumb)" alt="" />
                        <div class="hero-scrim" />
                    </div>

                    <div class="hero-avatar">
                        <img v-if="faceUrl" :src="faceUrl" alt="" />
                        <span v-else class="hero-initial">{{ actor.canonicalName.slice(0, 1) }}</span>
                    </div>

                    <div class="hero-info">
                        <div class="hero-title-row">
                            <!-- 改名在「编辑资料…」弹窗里（与新建同一张表单，2026-12-02 主人：
                                 "不要把同一个功能拆成两个"） -->
                            <h1>{{ actor.canonicalName }}</h1>
                            <span class="pill">{{ actor.workCount }} 部作品</span>
                            <span v-if="zodiac" class="zodiac" :class="`is-${zodiac.el}`"
                                :title="`星座：${zodiac.name}（${ELEMENT_LABEL[zodiac.el]}）`">
                                <span class="zodiac-glyph" aria-hidden="true">{{ zodiac.glyph }}</span>
                                <span>{{ zodiac.name }}</span>
                            </span>
                            <!-- 已标记「抓不到」：常驻可点，恢复入口就在她原来的位置 -->
                            <!-- 原生 button 自带 Enter/Space 激活；.stop 只为不让 window 上的网格选择器把回车/空格当成开作品 -->
                            <button v-if="actor.avatarSkip" type="button" class="pill pill-muted pill-click"
                                v-tip="'恢复后她重新进入自动补头像队列'"
                                @click="unskipAutoFill"
                                @keydown.enter.stop @keydown.space.stop>已跳过自动补 · 点击恢复</button>
                            <span v-else-if="!actor.avatarThumb" class="pill pill-muted">暂无头像</span>
                            <button v-if="actor.override?.deprecated" type="button" class="pill pill-muted pill-click"
                                v-tip="'恢复后她重新进入自动补资料队列'"
                                @click="toggleProfileDeprecated(false)"
                                @keydown.enter.stop @keydown.space.stop>已不再自动补资料 · 点击恢复</button>
                        </div>

                        <!-- 读音行：站点给的「かな / Romaji」，同一个人的另外两种写法 -->
                        <div v-if="readingLine" class="hero-reading">{{ readingLine }}</div>

                        <!-- 资料规格：5 列 × 2 行**固定槽位**。缺哪项就留一个洞，
                             后面的格子不会往前挤 —— 换个人看时位置是同一处，眼睛不用重新找。 -->
                        <div v-if="specCells.length" class="spec-block">
                            <div class="spec-grid">
                                <div v-for="c in specCells" :key="c.label" class="spec-cell"
                                    :style="{ gridRow: c.row, gridColumn: `${c.slot} / span ${c.span ?? 1}` }"
                                    :title="c.title || c.value">
                                    <span class="spec-lbl">{{ c.label }}</span>
                                    <span class="spec-val" :class="{ 'is-empty': !c.value }">
                                        {{ c.value || '—' }}<span v-if="c.sub" class="spec-sub">{{ c.sub }}</span>
                                    </span>
                                </div>
                            </div>
                        </div>

                        <div v-if="actor.aliases.length || editing" class="meta-group">
                            <span class="meta-label">别名</span>
                            <div class="chips">
                                <span v-for="a in actor.aliases" :key="a.aliasNorm" class="chip"
                                    :title="a.source === 'merge' ? '来源：合并（可拆出）' : `来源：${a.source}`">
                                    <span>{{ a.aliasRaw }}</span>
                                    <span v-if="kanaOf(a.aliasRaw)" class="chip-kana">{{ kanaOf(a.aliasRaw) }}</span>
                                    <!-- 破坏性操作收进「编辑」里：平时只读，进编辑才露出移除 -->
                                    <n-popconfirm v-if="editing" positive-text="移除" negative-text="取消"
                                        @positive-click="removeAlias(a.aliasNorm)">
                                        <template #trigger>
                                            <button type="button" class="chip-del" v-tip="'移除此别名'"
                                                :aria-label="`移除别名 ${a.aliasRaw}`">×</button>
                                        </template>
                                        确定移除别名「{{ a.aliasRaw }}」吗？
                                    </n-popconfirm>
                                    <!-- 合并来的别名才有账可拆：拆出会把她当时带过来的作品一起还回去。
                                         与「移除」是两件事：移除只是不再匹配这个写法，不恢复任何人。 -->
                                    <n-popconfirm v-if="editing && a.source === 'merge'" positive-text="拆出"
                                        negative-text="取消" @positive-click="splitAlias(a)">
                                        <template #trigger>
                                            <button type="button" class="chip-act"
                                                v-tip="'拆回独立演员，合并时并进来的作品一起还回去'">拆出</button>
                                        </template>
                                        把「{{ a.aliasRaw }}」拆回独立演员？合并时并进来的作品会一起还回去。
                                    </n-popconfirm>
                                </span>
                                <button v-if="editing" type="button" class="chip chip-add"
                                    v-tip="'选一位已有演员并进来，或加一个新的写法'" @click="askAlias">
                                    ＋ 别名
                                </button>
                            </div>
                        </div>

                        <div v-if="tags.length" class="meta-group">
                            <span class="meta-label">类型</span>
                            <div class="chips">
                                <span v-for="t in tags" :key="t" class="chip chip-plain">{{ t }}</span>
                            </div>
                        </div>

                        <div v-if="actor.siteRefs.length || actor.override?.manualUrl || actor.override?.selectedMinnanoId || actor.override?.searchWord" class="meta-group">
                            <span class="meta-label">站点锚点</span>
                            <div class="chips">
                                <span v-for="r in actor.siteRefs" :key="`${r.siteId}${r.externalKey}`"
                                    class="chip mono">
                                    {{ r.siteId }} · {{ r.externalKey }}
                                </span>
                                <span v-if="actor.override?.selectedMinnanoId" class="chip mono">
                                    指定ID · {{ actor.override.selectedMinnanoId }}
                                </span>
                                <span v-if="actor.override?.manualUrl" class="chip mono">
                                    指定链接 · {{ actor.override.manualUrl }}
                                </span>
                                <span v-if="actor.override?.searchWord" class="chip">
                                    搜索词 · {{ actor.override.searchWord }}
                                </span>
                            </div>
                        </div>
                    </div>
                </section>

                <section ref="worksSectionRef" class="works-section">
                    <div ref="worksBarRef" class="works-bar" :class="{ 'is-pinned': heroPinned }">
                        <div class="works-bar-left">
                            <div class="section-head-left">
                                <h2>关联作品</h2>
                                <span class="section-count">
                                    {{ trimmedWorkQuery ? `${filteredWorks.length} / ${actor.works.length} 部` : `${actor.works.length} 部` }}
                                </span>
                            </div>

                            <div class="works-bar-actor" :class="{ 'is-clickable': heroPinned }"
                                :tabindex="heroPinned ? 0 : -1" :aria-hidden="!heroPinned" role="button"
                                v-tip="heroPinned ? '回到顶部查看完整资料' : ''"
                                @click="heroPinned && scrollToHero()"
                                @keydown.enter="onBarActivate"
                                @keydown.space="onBarActivate">
                                <div class="bar-avatar">
                                    <img v-if="faceUrl" :src="faceUrl" alt="" />
                                    <span v-else class="bar-initial">{{ actor.canonicalName.slice(0, 1) }}</span>
                                </div>
                                <div class="bar-identity">
                                    <div class="bar-name-row">
                                        <span class="bar-name">{{ actor.canonicalName }}</span>
                                        <span v-if="zodiac" class="zodiac bar-zodiac" :class="`is-${zodiac.el}`"
                                            :title="`星座：${zodiac.name}（${ELEMENT_LABEL[zodiac.el]}）`">
                                            <span class="zodiac-glyph" aria-hidden="true">{{ zodiac.glyph }}</span>
                                            <span>{{ zodiac.name }}</span>
                                        </span>
                                    </div>
                                    <div v-if="compactSummary" class="bar-summary">{{ compactSummary }}</div>
                                </div>
                            </div>
                        </div>

                        <div class="works-bar-right">
                            <span class="bar-count">
                                {{ trimmedWorkQuery ? `${filteredWorks.length} / ${actor.works.length} 部` : `${actor.works.length} 部` }}
                            </span>
                            <SearchBox
                                v-if="actor.works.length > 1"
                                v-model="workQuery"
                                placeholder="搜番号或标题"
                                clear-aria="清空搜索"
                                @focusin="onSearchFocus"
                            />
                        </div>
                    </div>

                    <EmptyState
                        v-if="!actor.works.length"
                        title="暂无入库作品"
                        desc="当包含该演员的作品写入资料库后，会自动出现在这里。"
                    />

                    <EmptyState
                        v-else-if="!filteredWorks.length"
                        title="没有匹配的作品"
                        desc="试试换个番号或标题关键词，或者清空搜索查看全部关联作品。"
                    >
                        <template #actions>
                            <button type="button" class="ffo-btn ffo-btn--outline" @click="workQuery = ''">清空搜索</button>
                        </template>
                    </EmptyState>

                    <VirtualGrid
                        v-else
                        ref="workGridRef"
                        :items="filteredWorks"
                        :get-key="(w) => w.workKey"
                        :min-col-width="380"
                        :row-height="WORK_CARD_HEIGHT"
                        :gap-x="12"
                        :gap-y="12"
                        :overscan-rows="6"
                        :retain-overscan-rows="10"
                        :external-scroll-host="bodyRef"
                        :scroll-margin="gridScrollMargin"
                        :top-inset="worksBarHeight + 12"
                        :bottom-inset="16"
                        :data-version="worksDataVersion"
                        :slot-version="editing ? 1 : 0"
                        @visible-range="onWorksVisibleRange"
                        @layout-change="onGridLayoutChange"
                    >
                        <template #skeleton>
                            <div class="work-card pf-vg-sk" aria-hidden="true">
                                <div class="work-cover work-cover-sk" />
                                <div class="work-info">
                                    <span class="sk-static sk-wcode" />
                                    <span class="sk-static sk-wtitle" />
                                    <div class="work-acts-sk">
                                        <span /><span /><span />
                                    </div>
                                </div>
                            </div>
                        </template>

                        <template #item="{ item: w, index, lightweight }">
                            <article
                                v-memo="[w, editing, lightweight, index]"
                                :data-key="w.workKey"
                                class="work-card"
                                @click="onWorkCardClick(index)"
                            >
                                <button type="button" class="work-cover clickable" :aria-label="`查看作品详情：${w.workKey}`" @click.stop="onWorkCoverClick(w, index)">
                                    <div v-if="lightweight" class="work-cover-sk" aria-hidden="true" />
                                    <img
                                        v-else-if="w.coverThumb"
                                        :key="w.coverThumb"
                                        :ref="mountThumbImg"
                                        class="work-cover-img"
                                        :src="thumbUrl(w.coverThumb)"
                                        alt=""
                                        decoding="async"
                                        @load="handleThumbLoad"
                                        @error="handleThumbError"
                                    />
                                    <div v-else class="cover-fallback">
                                        <svg width="22" height="22" aria-hidden="true"><use href="#pf-ico-film" /></svg>
                                    </div>
                                    <span v-if="!lightweight && w.releaseDate" class="date-badge">{{ w.releaseDate }}</span>
                                </button>

                                <div class="work-info">
                                    <div class="work-code-row">
                                        <span class="work-code-wrap">
                                            <span class="code-text mono">{{ w.workKey }}</span>
                                            <CopyButton v-if="w.workKey" class="work-copy" :text="originalWorkCode(w.workKey, w.locations)" label="复制番号" />
                                        </span>
                                        <!-- 提示同样用盘别名（有录的话）：serial 是一串没人认得的数字 -->
                                        <span v-if="!lightweight && !hasOnlineLoc(w)" class="off-pill"
                                            :title="primaryLoc(w) ? `#${primaryLoc(w)!.label || primaryLoc(w)!.serial}/${primaryLoc(w)!.relPath}` : '所在磁盘当前未连接'">离线</span>
                                    </div>

                                    <div v-if="w.title" class="work-title-row">
                                        <h3 class="work-title" :title="w.title">{{ w.title }}</h3>
                                        <CopyButton class="work-copy" :text="w.title" label="复制标题" />
                                    </div>
                                    <span v-else-if="lightweight" class="sk-static sk-wtitle" aria-hidden="true" />

                                    <div v-if="lightweight" class="work-acts-sk" aria-hidden="true">
                                        <span /><span /><span />
                                    </div>
                                    <!-- ⚠️ 每个动作按钮都要 `.stop`：卡片体自己挂了点击落光标，
                                         不拦就会"点一下动作顺带改选中"，与片库网格的行为相反。 -->
                                    <div v-else class="work-acts">
                                        <button v-if="w.playPath || hasOnlineLoc(w)" type="button" class="act-ico"
                                            title="播放影片" aria-label="播放影片" @click.stop="playWork(w)">
                                            <svg width="15" height="15" aria-hidden="true"><use href="#pf-ico-play" /></svg>
                                        </button>
                                        <button v-if="hasOnlineLoc(w)" type="button" class="act-ico"
                                            title="打开所在文件夹" aria-label="定位文件夹" @click.stop="openFolder(w)">
                                            <svg width="15" height="15" aria-hidden="true"><use href="#pf-ico-folder" /></svg>
                                        </button>
                                        <button v-if="w.locations.length" type="button" class="act-ico"
                                            title="在文件视图中定位" aria-label="定位到视图" @click.stop="jumpToView(w)">
                                            <svg width="15" height="15" aria-hidden="true"><use href="#pf-ico-locate" /></svg>
                                        </button>

                                        <span class="acts-spacer" />

                                        <!-- 两条破坏性动作都只在编辑模式出现：
                                             拆出 = 只断开"这部片 ↔ 这位演员"，片子资料还在、别的演员也不受影响；
                                             删除 = 清这部片的**资料**（文件与封面缓存不动），要单独二次确认。 -->
                                        <n-popconfirm v-if="editing" positive-text="拆出" negative-text="取消"
                                            @positive-click="unlinkWork(w)">
                                            <template #trigger>
                                                <button type="button" class="act-ico" title="从该演员名下拆出"
                                                    aria-label="拆出影片" @click.stop>
                                                    <svg width="14" height="14" aria-hidden="true"><use href="#pf-ico-unlink" /></svg>
                                                </button>
                                            </template>
                                            确定将「{{ w.workKey }}」从 {{ actor.canonicalName }} 名下拆出吗？
                                        </n-popconfirm>

                                        <button v-if="editing" type="button" class="act-ico is-danger"
                                            title="删除这部影片的资料" aria-label="删除影片资料" @click.stop="askDelete(w)">
                                            <svg width="14" height="14" aria-hidden="true"><use href="#pf-ico-trash" /></svg>
                                        </button>
                                    </div>
                                </div>
                            </article>
                        </template>
                    </VirtualGrid>
                </section>
            </template>
        </div>

        <!-- 统一头像管理弹窗：自动匹配 / 选本地图 / 输网址 / 二次确认移除 -->
        <n-modal v-model:show="avatarModalShow" preset="card" :bordered="false" style="width: 420px" title="更换头像">
            <div class="avatar-modal-body">
                <!-- 合并/换头像都会把旧那张留档：三个别名其实是同一个人时，脸该用哪张由他点 -->
                <div v-if="avatarCandidates.length" class="field-row">
                    <label class="field-lbl">用过的头像<span class="field-note">点头像就换成那张</span></label>
                    <div class="cand-row">
                        <button v-for="c in avatarCandidates" :key="c.sig" type="button" class="cand"
                            :class="{ cur: c.sig === actor?.avatarSig }" :disabled="savingAvatar"
                            :title="c.sig === actor?.avatarSig ? '当前头像' : '换成这张'"
                            :aria-label="c.sig === actor?.avatarSig ? '当前头像' : '换成这张头像'"
                            :aria-pressed="c.sig === actor?.avatarSig" @click="useAvatar(c.sig)">
                            <img v-if="c.avatarThumb" :src="thumbUrl(c.avatarThumb)" alt="" loading="lazy"
                                decoding="async" />
                        </button>
                    </div>
                </div>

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
                        <n-input v-model:value="avatarUrlInput" size="small" placeholder="https://..."
                            :input-props="{ 'aria-label': '头像图片地址' }" />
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

        <!-- 移出演员墙二次确认防呆弹窗（男女共用一份：同一句话只差一个字，别写两个弹窗） -->
        <n-modal v-model:show="hideConfirmShow" preset="card" :bordered="false" style="width: 400px" title="移出演员墙">
            <p class="confirm-desc">
                确定将「<b>{{ actor?.canonicalName }}</b>」标为{{ hideGender === 'male' ? '男' : '女' }}演员并移出演员墙吗？影片详情里的出演信息仍会保留。
            </p>
            <template #footer>
                <div class="confirm-foot">
                    <n-button size="small" @click="hideConfirmShow = false">取消</n-button>
                    <n-button size="small" type="primary" @click="confirmHide">确定移出</n-button>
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

        <!-- 演员资料编辑（与演员页的 ＋ 是**同一张表单**）：保存后主页重取，主名变了再让父层刷墙 -->
        <ActorEditModal v-model:show="profileEditor" :actor="actor" @saved="onProfileSaved" />

        <!-- 关联作品资料预览浮层（与文件视图共用同一套交互与编辑弹窗） -->
        <WorkDetailOverlay
            :show="previewVisible"
            :src="previewSrc"
            :name="previewItem?.workKey ?? ''"
            :index="Math.max(0, previewIndex)"
            :total="filteredWorks.length"
            :zoom="zoomScale"
            :work="previewWork"
            :loading="detailLoading"
            :bursting="bursting"
            :burst-chain="burstChain" :burst-dir="burstDir" :step-seq="stepSeq"
            :keys-paused="keysPaused"
            :show-locate="Boolean(previewItem)"
            :active-actor-id="actorId"
            locate-tip="在关联作品中定位"
            @close="locateFromPreview"
            @prev="stepPreview(-1, $event)"
            @next="stepPreview(1, $event)"
            @locate-grid="locateFromPreview"
            @zoom="stepZoom"
            @open-actor="openActorFromPreview"
            @click-tag="(v) => emitLibraryFilter({ tags: { values: [v], mode: 'all' } })"
            @click-studio="(v) => emitLibraryFilter({ studios: [v] })"
            @click-series="(v) => emitLibraryFilter({ series: [v] })"
            @click-year="(v) => emitLibraryFilter({ years: [v] })"
            @click-director="(v) => emitLibraryFilter({ directors: [v] })"
            @locate-in-files="locateLocationFromPreview"
            @refresh-work="previewItem && loadPreviewWorkByKey(previewItem.workKey)"
            @edit-actors="openActorEditor"
            @edit-meta="metaEditor = true"
        />
        <WorkEditModals
            :actor-editor="actorEditor"
            :meta-editor="metaEditor"
            :work="previewWork"
            @update:meta-editor="metaEditor = $event"
            @saved="reloadPreviewDetail"
        />
    </div>
</template>

<script setup lang="ts">
import SearchBox from './SearchBox.vue';
import EmptyState from '@/components/EmptyState.vue';
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { ipcRenderer, webUtils } from 'electron';
import { NButton, NDropdown, NIcon, NInput, NModal, NPopconfirm } from 'naive-ui';
import type { DropdownOption } from 'naive-ui';
import {
    CheckmarkOutline, CreateOutline, EllipsisHorizontal, EyeOutline, FemaleOutline,
    FilmOutline, GitMergeOutline, ImageOutline, MaleOutline, SparklesOutline,
} from '@vicons/ionicons5';
import { SHELL_HEADER_SLOTS } from '@/views/Shell/useShellHeader';
import useNotify from '@/hooks/useNotify';
import { useVirtualGridCursor } from '@/hooks/useVirtualGridCursor';
import VirtualGrid from '@/components/VirtualGrid.vue';
import CopyButton from '@/components/CopyButton.vue';
import type { VirtualGridExpose, VirtualRangePayload } from '@/utils/virtualGrid';
import { previewUrl, thumbUrl } from '@/utils/thumb';
import { clearThumbPrefetch, handleThumbError, handleThumbLoad, mountThumbImg, prefetchPayloadThumbs } from '@/utils/thumbPipeline';
import { normalizeActorName } from '@/utils/actorName';
import { originalWorkCode } from '@/utils/workCode';
import { menuIcon } from '@/utils/dropdown';
import { openInFiles } from '@/views/FileFinder/target';
import WorkDetailOverlay from '@/components/WorkPreview/WorkDetailOverlay.vue';
import WorkEditModals from '@/components/WorkPreview/WorkEditModals.vue';
import { locateInFiles } from '@/components/WorkPreview/locationTarget';
import type { LibraryFilterState } from '../../../shared/contracts';
import { useWorkDetailSession } from '@/components/WorkPreview/useWorkDetailSession';
import { useBurstStep } from '@/components/WorkPreview/useBurstStep';
import { useSharpLoader } from '@/components/WorkPreview/useSharpLoader';
import { useZoomScale } from '@/components/WorkPreview/useZoomScale';
import { actorFaceUrl } from './actorFace';
import ActorEditModal from './ActorEditModal.vue';
import { saveActorProfileOverride } from '@/api/assistant';
import {
    clearWorkMetaApi, fetchActor, fetchAvatarCandidates, fetchWorkDetail, removeActorAliasApi,
    splitActorAliasApi, setActorAvatarApi, setActorAvatarSkipApi, setActorWallHiddenApi,
    unlinkWorkActorApi,
    type ActorDetailRow, type ActorWorkRow, type AvatarCandidateRow, type WorkLocationRow,
} from '@/api/library';

const props = defineProps<{
    actorId: string;
    filling?: boolean;
    profileFilling?: boolean;
    profileJobStatus?: '' | 'running' | 'paused' | 'done' | 'error' | 'cancelled';
    refreshTick?: number;
    headerOwner?: boolean;
}>();

const profileButtonLabel = computed(() => {
    if (props.profileJobStatus === 'paused') return '补资料已暂停';
    if (props.profileFilling || props.profileJobStatus === 'running') return '补资料中…';
    return '补资料';
});

const emit = defineEmits<{
    back: [];
    merge: [ActorDetailRow];
    /** 改过主名：父层要重取墙上那份（名字变了） */
    renamed: [];
    /** 主名（加载完成 / 改名后）—— 父层顶栏面包屑的最后一段 */
    'actor-name': [string];
    loading: [boolean];
    'fill-avatar': [string];
    'fill-profile': [string];
    'override-changed': [];
    'removed-from-wall': [];
    'open-actor': [string];
    'view-in-library': [string];
    'filter-library': [LibraryFilterState];
    'locate-in-files': [payload: { workKey: string; path: string; focusKey?: string }];
}>();

const router = useRouter();
const notify = useNotify();
const actor = ref<ActorDetailRow | null>(null);
const loading = ref(true);

const workQuery = ref('');
const trimmedWorkQuery = computed(() => workQuery.value.trim().toLowerCase());
watch(workQuery, () => {
    const m = measureMorphBounds();
    if (!m || !m.canSnap) return;
    // 已越过吸顶阈值时只回到作品列表首行（snapTop），不弹回 Hero 区
    if (m.body.scrollTop > m.snapTop) {
        cancelSnap();
        m.body.scrollTop = m.snapTop;
        syncHeroMorph(false);
    }
});
const filteredWorks = computed<ActorWorkRow[]>(() => {
    const works = actor.value?.works ?? [];
    const q = trimmedWorkQuery.value;
    if (!q) return works;
    return works.filter((w) => w.workKey.toLowerCase().includes(q) || (w.title ?? '').toLowerCase().includes(q));
});

const WORK_CARD_HEIGHT = 144;

/** 光标 key → 索引反查表。方向键每次都要反查，缺表就退化成 findIndex 线性扫描，
 *  开销直接压在滚动动画帧里（片库/文件视图同一套做法）。 */
const workIndexByKey = computed(() => {
    const map = new Map<string, number>();
    const list = filteredWorks.value;
    for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (item) map.set(item.workKey, i);
    }
    return map;
});

const worksDataSeq = ref(0);
watch(() => actor.value?.works, () => { worksDataSeq.value += 1; });

const worksDataVersion = computed(() => {
    const first = filteredWorks.value[0];
    return `${actor.value?.actorId ?? ''}:${worksDataSeq.value}:${filteredWorks.value.length}:${trimmedWorkQuery.value}:${first ? first.workKey : ''}`;
});

// ── 关联作品网格光标（方向键 / 回车 / 空格 / 定位闪烁） ──
const bodyRef = ref<HTMLElement | null>(null);
const heroRef = ref<HTMLElement | null>(null);
const worksSectionRef = ref<HTMLElement | null>(null);
const worksBarRef = ref<HTMLElement | null>(null);
const workGridRef = ref<VirtualGridExpose | null>(null);
const gridScrollMargin = ref(0);
const worksBarHeight = ref(56);
const heroPinned = ref(false);
const pageActive = ref(true);

function measureGridLayout() {
    const works = worksSectionRef.value;
    const bar = worksBarRef.value;
    if (!works || !actor.value) {
        gridScrollMargin.value = 0;
        return;
    }
    const barH = bar?.offsetHeight ?? 56;
    worksBarHeight.value = barH;
    // works-section 为 flex column，gap: 12px，VirtualGrid 紧随 .works-bar 之后
    gridScrollMargin.value = works.offsetTop + barH + 12;
}

const {
    focusCursorByIndex,
    revealCursor,
    revealCursorByIndex,
    setCursorKey,
    refreshMark,
    onGridLayoutChange,
} = useVirtualGridCursor<ActorWorkRow>({
    fileList: filteredWorks,
    keyOf: (w) => w.workKey,
    gridRef: workGridRef,
    indexOfKey: (k) => workIndexByKey.value.get(k) ?? -1,
    edgeAlign: false,
    isPreviewOpen: () => previewVisible.value || keysPaused.value,
    isActive: () => pageActive.value
        && !profileEditor.value
        && !avatarModalShow.value
        && !deleteShow.value
        && !hideConfirmShow.value,
    onConfirm: (w) => openWorkDetail(w),
    onPreview: (w) => openWorkDetail(w),
    dataVersion: worksDataVersion,
});

function onWorksVisibleRange(payload: VirtualRangePayload) {
    prefetchPayloadThumbs('actor-works', payload, (idx) => {
        const w = filteredWorks.value[idx];
        return w?.coverThumb ? thumbUrl(w.coverThumb) : undefined;
    });
    refreshMark();
}

/**
 * 单击卡片任意非交互区 = 把光标落到这一格 —— 与片库网格、文件页 `onItemClick` 同一条判据。
 *
 * ⚠️ 闭包里用了 `index` ⇒ `v-memo` 必须把它列进去：这页列表是客户端 `filteredWorks`，
 * 搜索/筛选会让条目挪位，memo 漏了 index 就会复用旧闭包、把光标落到隔壁那格。
 */
function onWorkCardClick(index: number) {
    focusCursorByIndex(index, { scroll: false });
}

function onWorkCoverClick(w: ActorWorkRow, index: number) {
    focusCursorByIndex(index, { scroll: false });
    openWorkDetail(w);
}

// ── 关联作品资料预览浮层（复用 WorkDetailOverlay + useWorkDetailSession） ──
const previewOpen = ref(false);
const previewKey = ref('');
const previewIndex = computed(() =>
    previewKey.value ? (workIndexByKey.value.get(previewKey.value) ?? -1) : -1,
);
const previewItem = computed<ActorWorkRow | null>(() =>
    previewIndex.value >= 0 ? filteredWorks.value[previewIndex.value] : null,
);
const previewVisible = computed(() => previewOpen.value && previewIndex.value >= 0);

const { zoomScale, resetZoom, stepZoom } = useZoomScale();
const { bursting, burstChain, burstDir, stepSeq, noteStep, resetBurst } = useBurstStep();
let burstWorkDirty = false;
const {
    sharpKey,
    sharpUrl,
    sharpSrc,
    schedule: scheduleSharp,
    cancel: cancelSharp,
    reset: resetSharp,
} = useSharpLoader(() => previewKey.value);

/** 当前预览条目的大图地址；同一条目刷新后封面指纹变了，旧 blob 必须作废 */
const previewBigUrl = computed(() => {
    const item = previewItem.value;
    return item ? previewUrl(item.coverPreview ?? undefined) : '';
});

function scheduleSharpUpgrade(item: ActorWorkRow) {
    scheduleSharp(item.workKey, previewUrl(item.coverPreview ?? undefined));
}

const previewSrc = computed(() => {
    const item = previewItem.value;
    if (!item) return '';
    // 高清版是加载器下的 blob（一张图只请求一次），见 `useSharpLoader` 文件头
    if (item.coverPreview && sharpKey.value === item.workKey && sharpUrl.value === previewBigUrl.value && sharpSrc.value) {
        return sharpSrc.value;
    }
    return thumbUrl(item.coverThumb ?? undefined);
});

// 浮层开着时同一条目被刷新（封面变了）：大图地址变了就重新取清晰版，别一直贴旧 blob
watch(previewBigUrl, () => {
    if (!previewVisible.value) return;
    const item = previewItem.value;
    if (item) scheduleSharpUpgrade(item);
    else resetSharp();
});

const {
    work: previewWork,
    loading: detailLoading,
    actorEditor,
    metaEditor,
    keysPaused,
    load: loadPreviewWorkByKey,
    clear: clearWorkDetail,
    openActorEditor,
    reloadDetail: reloadPreviewDetail,
} = useWorkDetailSession({
    fetcher: fetchWorkDetail,
    onUpdated: () => {
        void reload();
        emit('renamed');
    },
});

watch(bursting, (b) => {
    if (b || !previewVisible.value) return;
    if (burstWorkDirty) {
        burstWorkDirty = false;
        void loadPreviewWorkByKey(previewKey.value);
    }
    const item = previewItem.value;
    if (item) scheduleSharpUpgrade(item);
});

function openWorkDetail(w: ActorWorkRow) {
    resetBurst();
    burstWorkDirty = false;
    previewKey.value = w.workKey;
    previewOpen.value = true;
    resetZoom();
    scheduleSharpUpgrade(w);
    void loadPreviewWorkByKey(w.workKey);
}

function closeWorkDetail() {
    previewOpen.value = false;
    cancelSharp();
    resetBurst();
    burstWorkDirty = false;
}

function stepPreview(delta: -1 | 1, holding = false) {
    const list = filteredWorks.value;
    if (list.length <= 1 || previewIndex.value < 0) return;
    noteStep(delta, holding);
    const next = list[(previewIndex.value + delta + list.length) % list.length];
    previewKey.value = next.workKey;
    setCursorKey(next.workKey);
    resetZoom();
    if (bursting.value) {
        resetSharp();
        burstWorkDirty = true;
        return;
    }
    scheduleSharpUpgrade(next);
    burstWorkDirty = false;
    void loadPreviewWorkByKey(next.workKey);
}

async function locateFromPreview() {
    const item = previewItem.value;
    const idx = previewIndex.value;
    closeWorkDetail();
    if (!item) return;
    if (idx >= 0) {
        await revealCursorByIndex(idx, 'center');
    } else {
        await revealCursor(item.workKey, 'center');
    }
}

function openActorFromPreview(targetActorId: string) {
    closeWorkDetail();
    if (targetActorId && targetActorId !== props.actorId) {
        emit('open-actor', targetActorId);
    }
}

function emitLibraryFilter(filter: LibraryFilterState) {
    closeWorkDetail();
    emit('filter-library', filter);
}

function locateLocationFromPreview(loc: WorkLocationRow) {
    const workKey = previewItem.value?.workKey ?? previewWork.value?.workKey;
    if (!workKey) return;
    locateInFiles(loc, {
        beforeNavigate: closeWorkDetail,
        navigate: (target) => emit('locate-in-files', { workKey, path: target.path, focusKey: target.focusKey }),
    });
}

/** 大头像三态：真图 → 已跳过的内置占位图 → 首字 */
const faceUrl = computed(() => (actor.value ? actorFaceUrl(actor.value) : null));

/** 编辑模式：默认只读 —— 移除别名 / 拆出 / 删除这些破坏性动作藏在里面。
 *  判据（2026-11-30 主人要求）：进这个页面是**看人**，不是来改数据的。 */
const editing = ref(false);

/** 资料编辑弹窗（编辑当前这位；新建走演员页头部的 ＋） */
const profileEditor = ref(false);
const moreOptions = computed<DropdownOption[]>(() => {
    const base: DropdownOption[] = [
        {
            label: editing.value ? '完成整理' : '整理作品与别名',
            key: 'edit',
            icon: menuIcon(editing.value ? CheckmarkOutline : CreateOutline),
        },
        {
            label: '别名 / 合并…',
            key: 'merge',
            icon: menuIcon(GitMergeOutline),
        },
        actor.value?.override?.deprecated
            ? { label: '恢复自动补资料', key: 'profile-undeprecate', icon: menuIcon(SparklesOutline) }
            : { label: '不再自动补资料', key: 'profile-deprecate', icon: menuIcon(SparklesOutline) },
    ];
    // 已在墙外：只给「恢复」—— 再摆两条"移出"是死路，点多少次都不会有变化
    if (actor.value && actor.value.onWall === false) {
        return [
            ...base,
            { type: 'divider', key: 'd-sep' },
            { label: '恢复到演员墙', key: 'restore', icon: menuIcon(EyeOutline) },
        ];
    }
    // 两条只差一个字，中间必须有分隔：误点一次就是把人在墙上弄丢了
    return [
        ...base,
        { type: 'divider', key: 'd-sep' },
        { label: '标为男演员并移出墙外', key: 'hide-male', icon: menuIcon(MaleOutline) },
        { label: '标为女演员并移出墙外', key: 'hide-female', icon: menuIcon(FemaleOutline) },
    ];
});

const hideConfirmShow = ref(false);
/** 本次要标成什么性别 —— 确认弹窗与落库只差这一个字，不另开一套 */
const hideGender = ref<'male' | 'female'>('male');

defineExpose({
    hasOpenOverlay: () => Boolean(
        previewVisible.value
        || profileEditor.value
        || avatarModalShow.value
        || deleteShow.value
        || hideConfirmShow.value
        // ⚠️ `actorEditor` 是 `{ show, workKey, title }` 对象：写 `|| actorEditor.value`
        // 会恒为真（对象永远 truthy）⇒ 父页的 `onBackShortcut` 永远 `return true` 却什么都不做
        // ⇒ 演员主页里"点返回不动"、前进/刷新也一起失效。
        || actorEditor.value.show
        || metaEditor.value,
    ),
    /**
     * 关掉最上面那层浮层，返回"有没有真关掉什么"。
     * 父页的 `onBackShortcut` 靠它保证 `return true` 一定伴随动作 ——
     * 否则"有浮层"时按后退会静默无响应（消费了却没做事 = 死键）。
     */
    closeTopOverlay: () => {
        if (actorEditor.value.show) { actorEditor.value = { ...actorEditor.value, show: false }; return true; }
        if (metaEditor.value) { metaEditor.value = false; return true; }
        if (previewVisible.value) { closeWorkDetail(); return true; }
        if (profileEditor.value) { profileEditor.value = false; return true; }
        if (avatarModalShow.value) { avatarModalShow.value = false; return true; }
        if (deleteShow.value) { deleteShow.value = false; return true; }
        if (hideConfirmShow.value) { hideConfirmShow.value = false; return true; }
        return false;
    },
});

function onMoreSelect(key: string) {
    if (!actor.value) return;
    if (key === 'edit') {
        // 「整理」= 编辑模式：别名移除 / 拆出 / 删资料这些破坏性动作藏在这里
        editing.value = !editing.value;
    }
    else if (key === 'merge') emit('merge', actor.value);
    else if (key === 'profile-deprecate') void toggleProfileDeprecated(true);
    else if (key === 'profile-undeprecate') void toggleProfileDeprecated(false);
    else if (key === 'restore') void restoreFromWall();
    else if (key === 'hide-male' || key === 'hide-female') {
        hideGender.value = key === 'hide-male' ? 'male' : 'female';
        hideConfirmShow.value = true;
    }
}

async function toggleProfileDeprecated(deprecated: boolean) {
    if (!actor.value) return;
    try {
        await saveActorProfileOverride({ actorId: actor.value.actorId, deprecated });
        notify('success', '演员资料', deprecated ? '已标记不再自动补资料' : '已恢复自动补资料');
        await reload();
        emit('override-changed');
    } catch (e) {
        notify('error', '演员资料', String(e));
    }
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

let reloadSeq = 0;

async function reload() {
    const id = props.actorId;
    if (!id) return;
    const my = ++reloadSeq;
    if (actor.value?.actorId !== id) {
        actor.value = null;
        // 换人必须退出编辑模式并清空搜索/预览：上一位的状态不该继承过来
        editing.value = false;
        workQuery.value = '';
        previewOpen.value = false;
        previewKey.value = '';
        resetSharp();
        resetBurst();
        burstWorkDirty = false;
        clearWorkDetail();
    }
    loading.value = true;
    try {
        const res = await fetchActor(id);
        if (my === reloadSeq && props.actorId === id) actor.value = res;
    } catch (e) {
        if (my === reloadSeq && props.actorId === id) notify('error', '演员', String(e));
    } finally {
        if (my === reloadSeq && props.actorId === id) loading.value = false;
    }
}


/** 资料保存完：主页重取；主名可能变了 ⇒ 父层把墙上那份也刷了（`@renamed` → refreshAll） */
async function onProfileSaved() {
    await reload();
    emit('renamed');
}
watch(() => [props.actorId, props.refreshTick] as const, () => {
    void reload();
}, { immediate: true });

/**
 * 回到这一页就重取一次演员详情。
 *
 * ⚠️ 本页在 KeepAlive 里 ⇒ 从文件页返回时**不会重新 mount**，数据停在"上次打开那一刻"。
 *    而补封面 / 清资料 / 合并这些改库的动作全发生在**别的页面**上 ⇒ 不重取就只能重启应用
 *    才看得见新封面（2026-11-30 业主报的："每次都要重启应用，因为我之前打开过一次某演员详情"）。
 *
 * 判据取"这一页重新可见"，不逐个去挂"封面写完了 / 资料删掉了"的回调 ——
 * 后者每新增一个改库的入口就漏一次（与首页「进屏即重取」同一条纪律）。
 * `actor.value` 为空时跳过：首次挂载那个 `immediate` watch 本来就会取一次，不必重复。
 */
watch(() => props.actorId, () => {
    setCursorKey('');
    resetHeroMorph();
});

watch(loading, (v) => emit('loading', v), { immediate: true });

watch(actor, () => {
    emit('actor-name', actor.value?.canonicalName ?? '');
    void nextTick(() => {
        measureGridLayout();
        syncHeroMorph(false);
    });
});

watch(editing, () => {
    void nextTick(() => {
        measureGridLayout();
        syncHeroMorph(false);
    });
});

let layoutObserver: ResizeObserver | null = null;
watch([heroRef, worksBarRef], ([hero, bar]) => {
    layoutObserver?.disconnect();
    layoutObserver = new ResizeObserver(() => {
        measureGridLayout();
        syncHeroMorph(false);
    });
    if (hero) layoutObserver.observe(hero);
    if (bar) layoutObserver.observe(bar);
    measureGridLayout();
}, { flush: 'post' });

onActivated(() => {
    pageActive.value = true;
    if (actor.value) void reload();
    void nextTick(() => measureGridLayout());
});
onDeactivated(() => {
    pageActive.value = false;
    clearThumbPrefetch('actor-works');
    releasePointerDrag();
    cancelSnap();
});
/** 插拔盘：打开着的作品详情浮层持有一份独立的 locations 快照，需单独重取 */
const onDisksChangedIpc = () => {
    if (pageActive.value && previewOpen.value) void reloadPreviewDetail();
};
onMounted(() => ipcRenderer.on('ff-disks-changed', onDisksChangedIpc));
onBeforeUnmount(() => {
    ipcRenderer.off('ff-disks-changed', onDisksChangedIpc);
    clearThumbPrefetch('actor-works');
    layoutObserver?.disconnect();
    layoutObserver = null;
    releasePointerDrag();
    cancelSnap();
});

/** 资料块（来自 actors.bio_json，采集器写入；手填的也走这里）。
 *  ⚠️ 只读渲染，缺项返回空串 ⇒ 外层过滤掉那一格，绝不打 "—" 占位（满屏横线更像坏数据）。 */
interface SpecCell { label: string; value: string; sub?: string; title?: string; row: number; slot: number; span?: number; }

/** 与后端 normalizeActorName 同一口径：去空白与标点后小写，别名与读音才对得上。
 *  实现只有一份（`@/utils/actorName`）—— 搜索那边也认这个口径，各写一份必然漂。 */
const normKey = normalizeActorName;
type Element = 'fire' | 'earth' | 'air' | 'water';
interface Zodiac { name: string; glyph: string; el: Element; }

/** 十二星座：[月, 起始日, 名称, 符号, 元素]。区间都是**当月起始日**，跨年的两档由 zodiacOf 兜。
 *  符号后面那个 `\uFE0E` 是文本变体选择符 —— 没有它，Windows 会拿彩色 emoji 字体画（截图里那个紫方块）。 */
const ELEMENT_LABEL: Record<Element, string> = {
    fire: '火象', earth: '土象', air: '风象', water: '水象',
};

const ZODIACS: Array<[number, number, string, string, Element]> = [
    [1, 20, '水瓶座', '♒', 'air'], [2, 19, '双鱼座', '♓', 'water'], [3, 21, '白羊座', '♈', 'fire'],
    [4, 20, '金牛座', '♉', 'earth'], [5, 21, '双子座', '♊', 'air'], [6, 22, '巨蟹座', '♋', 'water'],
    [7, 23, '狮子座', '♌', 'fire'], [8, 23, '处女座', '♍', 'earth'], [9, 23, '天秤座', '♎', 'air'],
    [10, 24, '天蝎座', '♏', 'water'], [11, 23, '射手座', '♐', 'fire'], [12, 22, '摩羯座', '♑', 'earth'],
];

/** 生日只认 `YYYY-MM-DD`（也吃 `/`）。`1995-11` / `1995` 这种半截的不算 —— 算年龄靠猜就等于写错。 */
function parseBirthday(raw: string): { y: number; m: number; d: number } | null {
    const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(raw.trim());
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return { y, m: mo, d };
}

/** 周岁：今年生日还没到就减一岁 */
function ageOf(bd: { y: number; m: number; d: number }, now: Date): number {
    const beforeBirthday = now.getMonth() + 1 < bd.m
        || (now.getMonth() + 1 === bd.m && now.getDate() < bd.d);
    return now.getFullYear() - bd.y - (beforeBirthday ? 1 : 0);
}

function zodiacOf(bd: { m: number; d: number }): Zodiac {
    // 从 12 月起往前找最后一个「起始日 <= 生日」的档；1 月初会落到 12-22 的摩羯
    for (let i = ZODIACS.length - 1; i >= 0; i -= 1) {
        const [m, start, name, glyph, el] = ZODIACS[i];
        if (bd.m > m || (bd.m === m && bd.d >= start)) return { name, glyph: `${glyph}\uFE0E`, el };
    }
    return { name: '摩羯座', glyph: '♑\uFE0E', el: 'earth' };
}

const bio = computed<Record<string, unknown> | null>(() => {
    const raw = actor.value?.bioJson;
    if (!raw) return null;
    try {
        const parsed: unknown = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
    } catch {
        return null;  // JSON 坏了就当没有，不要把整页搞崩
    }
});

function txt(v: unknown): string {
    return typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '';
}

const birthday = computed(() => {
    const raw = txt(bio.value?.birthday);
    return raw ? parseBirthday(raw) : null;
});

const zodiac = computed<Zodiac | null>(() => (birthday.value ? zodiacOf(birthday.value) : null));

const ageText = computed(() => {
    const bd = birthday.value;
    if (!bd) return '';
    const age = ageOf(bd, new Date());
    return age > 0 && age < 120 ? `${age} 岁` : '';
});

/** 站点的「かな / Romaji」——**只在站点主名与本地名是同一个名字时才显示**。
 *  ⚠️ 有 19 位在站点上的主名跟库里的名字不是一个（改名 / 一人两条目，比如库里叫 A、站点主名是 B）。
 *     那种情况下这行会读成"她的名字是 B"，比不显示更糟 ⇒ 只在名字归一后相等时才铺出来。 */
const readingLine = computed(() => {
    const b = bio.value;
    const site = txt(b?.minnano_name);
    if (!b || !site) return '';
    const canonical = actor.value?.canonicalName ?? '';
    if (normKey(site) !== normKey(canonical)) return '';
    return [txt(b.kana), txt(b.romaji)].filter(Boolean).join(' · ');
});

/** 别名 → 读音（来自 bio.aliasReadings）。按归一后的名字查，原文不匹配也能对上。 */
const readingMap = computed(() => {
    const map = new Map<string, string>();
    const list = bio.value?.aliasReadings;
    if (!Array.isArray(list)) return map;
    for (const raw of list) {
        if (!raw || typeof raw !== 'object') continue;
        const r = raw as Record<string, unknown>;
        const name = txt(r.name);
        const kana = txt(r.kana);
        if (name && kana) map.set(normKey(name), kana);
    }
    return map;
});

/** 站点给的类型标签（`巨乳` / `人妻` / `流出`…）—— 采集回来了一直没露过面 */
const tags = computed<string[]>(() => {
    const list = bio.value?.tags;
    if (!Array.isArray(list)) return [];
    const out: string[] = [];
    for (const t of list) {
        const v = txt(t);
        if (v && !out.includes(v)) out.push(v);
    }
    return out;
});

function kanaOf(aliasRaw: string): string {
    return readingMap.value.get(normKey(aliasRaw)) ?? '';
}

/** 官网的尺寸原文；老记录没有 sizeRaw 时按 T/B/W/H + 罩杯拼一份（S 鞋码缺就省掉那一段） */
function sizeLine(b: Record<string, unknown>): string {
    const raw = txt(b.sizeRaw);
    // 官网原文里允许 `( Iカップ )` 和光秃秃的 `/ S`（站点自己没填数字）——
    // 只整理成 `(I)` 与删掉空 S，其余一个字不动，保持"就是官网那行"。
    if (raw) {
        return raw
            .replace(/[（(]\s*([A-Z]{1,3})カップ\s*[)）]/g, '($1)')
            .replace(/\s*\/\s*S\s*$/, '')
            .replace(/\s*\/\s*/g, ' / ')
            .trim();
    }
    const t = txt(b.heightCm);
    const parts = [
        t ? `T${t}` : '',
        txt(b.bustCm) ? `B${txt(b.bustCm)}${txt(b.cup) ? `(${txt(b.cup)})` : ''}` : '',
        txt(b.waistCm) ? `W${txt(b.waistCm)}` : '',
        txt(b.hipCm) ? `H${txt(b.hipCm)}` : '',
        txt(b.shoeSize) ? `S${txt(b.shoeSize)}` : '',
    ].filter(Boolean);
    return parts.join(' / ');
}

const specCells = computed<SpecCell[]>(() => {
    const b = bio.value;
    if (!b) return [];
    const year = txt(b.debutYear);
    // ⚠️ 不再按"有没有值"过滤：**每一格都画**，空的显示 `—`。
    //    判据（主人 2026-11-30）：缺项就少一块会让人以为是渲染坏了，标题常驻才知道"这项没采到"。
    const defs: Array<Omit<SpecCell, 'row' | 'slot'>> = [
        { label: '尺寸', value: sizeLine(b), span: 3 },
        { label: '血液型', value: txt(b.bloodType) },
        { label: '生日', value: txt(b.birthday), sub: ageText.value, title: txt(b.birthday) },
        { label: '出身地', value: txt(b.birthplace) },
        { label: '所属', value: txt(b.agency), title: txt(b.agency) },
        { label: '出道', value: year ? `${year} 年` : '' },
        { label: '出演期间', value: txt(b.activeYears).replace(/年/g, '').trim() },
        { label: '趣味', value: txt(b.hobby), title: txt(b.hobby) },
    ];
    const cells: SpecCell[] = [];
    let row = 1;
    let slot = 1;
    for (const d of defs) {
        const span = d.span ?? 1;
        if (slot + span - 1 > 5) { row += 1; slot = 1; }
        cells.push({ ...d, row, slot });
        slot += span;
    }
    return cells;
});

const compactSummary = computed(() => {
    const b = bio.value;
    if (!b) return '';
    return [
        ageText.value,
        txt(b.heightCm) ? `${txt(b.heightCm)}cm` : '',
        txt(b.cup) ? `${txt(b.cup)}罩杯` : '',
        txt(b.birthplace),
    ].filter(Boolean).slice(0, 3).join(' · ');
});

// ── 资料卡 → 关联作品融合 Bar 滚动过渡与临界磁吸阻尼 ──
let scrollRaf = 0;
let snapRaf = 0;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let snapping = false;
let pointerDragging = false;
let ignoreScrollUntil = 0;
let lastScrollTop = 0;
let lastScrollTime = 0;
let lastScrollDir = 1;
let scrollVelocity = 0; // px/s，用于弹簧动量继承
/** 系统「减少动态效果」：磁吸是**自主位移**（用户没要求页面动），这类最招人烦 ⇒ 一律不吸。
 *  `matchMedia` 返回的是活对象，系统设置改了自动跟上，不必每次重查。 */
const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
const prefersReducedMotion = () => reducedMotion?.matches === true;

function clearIdleTimer() {
    if (idleTimer !== null) {
        clearTimeout(idleTimer);
        idleTimer = null;
    }
}

function releasePointerDrag() {
    pointerDragging = false;
    window.removeEventListener('pointerup', releasePointerDrag);
    window.removeEventListener('pointercancel', releasePointerDrag);
}

function onBodyPointerDown() {
    pointerDragging = true;
    cancelSnap();
    window.addEventListener('pointerup', releasePointerDrag);
    window.addEventListener('pointercancel', releasePointerDrag);
}

function cancelSnap() {
    clearIdleTimer();
    if (scrollRaf) {
        cancelAnimationFrame(scrollRaf);
        scrollRaf = 0;
    }
    if (snapRaf) {
        cancelAnimationFrame(snapRaf);
        snapRaf = 0;
    }
    snapping = false;
}

/** 计算过渡区间与吸顶坐标；返回 null 表示当前不可测量或无需磁吸 */
function measureMorphBounds() {
    const body = bodyRef.value;
    const works = worksSectionRef.value;
    if (!body || !works || !actor.value) return null;
    const snapTop = works.offsetTop;
    const startTop = Math.max(0, snapTop - 220);
    const maxScroll = body.scrollHeight - body.clientHeight;
    return {
        body,
        snapTop,
        startTop,
        canSnap: maxScroll >= snapTop + 24,
    };
}

/**
 * 磁吸目标：向下滚刚进入临界带 ⇒ 吸到 `snapTop`；向上滚回到顶部附近 ⇒ 吸回 0；其余 `null`。
 * ⚠️ 调度（`syncHeroMorph`）与执行（`settleSnap`，晚 70~110ms 才跑）**必须共用这一份判据** ——
 *    两处各写一遍，改阈值时必然漏一处，症状是"预约了却不吸"或"没预约却突然跳一屏"。
 */
function snapTargetAt(top: number, snapTop: number, startTop: number): number | null {
    if (lastScrollDir > 0 && top >= Math.max(startTop + 6, snapTop - 64) && top < snapTop - 0.5) return snapTop;
    if (lastScrollDir < 0 && top > 0.5 && top <= 56) return 0;
    return null;
}

function syncHeroMorph(allowIdleSnap = true) {
    const m = measureMorphBounds();
    if (!m) return;
    const { body, snapTop, startTop, canSnap } = m;
    const top = body.scrollTop;
    const now = performance.now();
    const dt = Math.max(1, now - lastScrollTime);
    const delta = top - lastScrollTop;

    if (Math.abs(delta) > 0.5) {
        lastScrollDir = delta > 0 ? 1 : -1;
        // 指数平滑瞬时速度，过滤单帧毛刺
        const instV = (delta / dt) * 1000;
        scrollVelocity = scrollVelocity * 0.4 + instV * 0.6;
    } else if (dt > 80) {
        scrollVelocity = 0;
    }
    lastScrollTop = top;
    lastScrollTime = now;

    const span = Math.max(1, snapTop - startTop);
    const rawP = Math.min(1, Math.max(0, (top - startTop) / span));
    // 非线性磁场势能映射：前段沉稳推进，接近临界卡点最后 30% 加速吸入
    const p = rawP < 0.7
        ? rawP * 0.78
        : 0.546 + ((rawP - 0.7) / 0.3) * 0.454;
    body.style.setProperty('--hero-p', p.toFixed(4));
    // 0.5px 容差仅兜底高 DPI 亚像素取整，避免提前 2px 点亮露缝
    heroPinned.value = top >= snapTop - 0.5;

    if (!allowIdleSnap || snapping || pointerDragging || !canSnap) return;
    if (now < ignoreScrollUntil || prefersReducedMotion()) return;

    clearIdleTimer();
    if (snapTargetAt(top, snapTop, startTop) !== null) {
        // 速度较低时快速接管（70ms），高速甩动时多给一点观察窗口（110ms）避免误拦
        const speed = Math.abs(scrollVelocity);
        const delay = speed < 260 ? 70 : 110;
        idleTimer = setTimeout(() => settleSnap(), delay);
    }
}

function settleSnap() {
    if (pointerDragging || snapping) return;
    const m = measureMorphBounds();
    if (!m || !m.canSnap) return;
    const { body, snapTop, startTop } = m;
    const target = snapTargetAt(body.scrollTop, snapTop, startTop);
    if (target !== null) snapTo(target);
}

/** 指数阻尼磁吸（Exponential Decay）：严格单调逼近目标，绝不过冲回弹 */
function snapTo(target: number) {
    const body = bodyRef.value;
    if (!body) return;
    cancelSnap();

    let pos = body.scrollTop;
    if (Math.abs(target - pos) < 0.5) {
        body.scrollTop = target;
        ignoreScrollUntil = performance.now() + 80;
        syncHeroMorph(false);
        return;
    }

    snapping = true;
    const decay = 22;
    let prev = performance.now();

    const step = (now: number) => {
        if (!snapping) return;
        const dt = Math.min(0.032, Math.max(0.004, (now - prev) / 1000));
        prev = now;

        pos += (target - pos) * (1 - Math.exp(-decay * dt));
        body.scrollTop = pos;
        syncHeroMorph(false);

        if (Math.abs(target - pos) < 0.5) {
            body.scrollTop = target;
            syncHeroMorph(false);
            snapRaf = 0;
            snapping = false;
            scrollVelocity = 0;
            ignoreScrollUntil = performance.now() + 90;
        } else {
            snapRaf = requestAnimationFrame(step);
        }
    };
    snapRaf = requestAnimationFrame(step);
}

function onBodyScroll() {
    if (snapping) return;
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        syncHeroMorph(true);
    });
}

function resetHeroMorph() {
    releasePointerDrag();
    cancelSnap();
    lastScrollTop = 0;
    lastScrollTime = 0;
    lastScrollDir = 1;
    scrollVelocity = 0;
    ignoreScrollUntil = 0;
    heroPinned.value = false;
    if (bodyRef.value) {
        bodyRef.value.scrollTop = 0;
        bodyRef.value.style.setProperty('--hero-p', '0');
    }
}

function scrollToHero() {
    // 减少动态效果下直接落位：这是用户显式点的，但也别用弹簧替他演一遍
    if (prefersReducedMotion()) {
        const body = bodyRef.value;
        if (!body) return;
        cancelSnap();
        body.scrollTop = 0;
        syncHeroMorph(false);
        return;
    }
    snapTo(0);
}

/**
 * 玻璃条上的"回到顶部"。
 * ⚠️ 必须在这里吃掉 Enter / Space：`useVirtualGridCursor` 的监听挂在 `window` 上，且
 *    `isGridKeyBlocked` 只挡输入类控件 —— 不吃的话"回车回顶部"会顺手打开当前光标那部作品。
 *    未吸顶时不吃：那时它 `tabindex=-1` 不可交互，键该交回网格。
 */
function onBarActivate(e: KeyboardEvent) {
    if (!heroPinned.value) return;
    e.stopPropagation();
    e.preventDefault();
    scrollToHero();
}

function onSearchFocus() {
    if (prefersReducedMotion()) return;
    const m = measureMorphBounds();
    if (!m || !m.canSnap) return;
    const top = m.body.scrollTop;
    if (top > m.startTop && top < m.snapTop - 2) {
        snapTo(m.snapTop);
    }
}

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

/** 卡片上的「定位」按钮：地址换算只走 `locationTarget` 一份（离线给只读锚点，照样能进文件页） */
function jumpToView(w: ActorWorkRow) {
    const loc = primaryLoc(w);
    if (!loc) return;
    locateInFiles(loc, {
        navigate: (target) => {
            openInFiles({ kind: 'path', path: target.path, focusKey: target.focusKey, fromRoute: 'library' });
            void router.push('/');
        },
    });
}

const avatarModalShow = ref(false);
const avatarUrlInput = ref('');
const savingAvatar = ref(false);
const fileInputRef = ref<HTMLInputElement | null>(null);
/** 这人用过的头像（含合并带过来的）—— 打开弹窗时取一次 */
const avatarCandidates = ref<AvatarCandidateRow[]>([]);

async function openAvatarModal() {
    avatarUrlInput.value = '';
    avatarModalShow.value = true;
    if (!actor.value) return;
    try {
        avatarCandidates.value = await fetchAvatarCandidates(actor.value.actorId);
    } catch {
        avatarCandidates.value = [];
    }
}

async function useAvatar(sig: string) {
    const cur = actor.value;
    if (!cur || savingAvatar.value || sig === cur.avatarSig) return;
    savingAvatar.value = true;
    try {
        await setActorAvatarApi(cur.actorId, { sig });
        notify('success', '演员', '已换成这张头像');
        await reload();
        avatarCandidates.value = await fetchAvatarCandidates(cur.actorId);
    } catch (err) {
        notify('error', '演员', String(err));
    } finally {
        savingAvatar.value = false;
    }
}

function triggerAutoFill() {
    if (!actor.value) return;
    avatarModalShow.value = false;
    emit('fill-avatar', actor.value.actorId);
}

async function onPickLocalFile(e: Event) {
    const file = (e.target as HTMLInputElement).files?.[0];
    // Electron 32+ 移除了 File.path；只有 webUtils 能拿到系统对话框选中文件的真实路径
    const filePath = file ? webUtils.getPathForFile(file) : '';
    if (!filePath || !actor.value) return;
    savingAvatar.value = true;
    try {
        await setActorAvatarApi(actor.value.actorId, { filePath });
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

async function confirmHide() {
    const a = actor.value;
    if (!a) return;
    hideConfirmShow.value = false;
    try {
        await setActorWallHiddenApi(a.actorId, true, hideGender.value);
        notify('success', '演员', `已将「${a.canonicalName}」移出演员墙，可在「已移出」里恢复`);
        emit('removed-from-wall');
    } catch (err) {
        notify('error', '演员', String(err));
    }
}

/**
 * 恢复到演员墙：可逆、非破坏 ⇒ 不弹确认，也**不关页面** ——
 * 就地看到菜单从「恢复」变回两条移出，比"人突然消失回到墙"更像一次成功的开关。
 * 墙上的清单与计数在离开这一屏后由父页重取（后退与「片库」面包屑两条路都会）。
 */
async function restoreFromWall() {
    const a = actor.value;
    if (!a) return;
    try {
        await setActorWallHiddenApi(a.actorId, false);
        await reload();
        notify('success', '演员', `已将「${a.canonicalName}」恢复到演员墙`);
    } catch (err) {
        notify('error', '演员', String(err));
    }
}

/** 撤销「抓不到」标记：她重新回到自动补队列 */
async function unskipAutoFill() {
    if (!actor.value) return;
    try {
        await setActorAvatarSkipApi(actor.value.actorId, false);
        notify('success', '演员', '已恢复自动补头像');
        await reload();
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

/** 编辑模式里的「＋ 别名」：合并/加别名走同一个弹窗（在 index 里，全局只挂一份） */
function askAlias() {
    if (actor.value) emit('merge', actor.value);
}

async function splitAlias(a: { aliasNorm: string; aliasRaw: string }) {
    if (!actor.value) return;
    try {
        const res = await splitActorAliasApi(actor.value.actorId, a.aliasNorm);
        notify('success', '演员',
            res.movedWorks ? `已拆回「${a.aliasRaw}」，带回 ${res.movedWorks} 部作品` : `已拆回「${a.aliasRaw}」`);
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

.pf-sprite {
    position: absolute;
    width: 0;
    height: 0;
    overflow: hidden;
    pointer-events: none;
}

@keyframes pf-enter {
    from { opacity: 0; transform: translateY(6px); }
    to { opacity: 1; transform: translateY(0); }
}

/* 投射进 ShellHeader 右侧动作槽的演员动作钮（28px 无边框，与全局顶栏工具同规）。 */
.nav-acts {
    display: flex;
    align-items: center;
    gap: 4px;
}

/* 编辑模式的常驻标识：导航是实心 chrome 面板 ⇒ 小片用 `--ff-tag-bg`（不用玻璃那套） */
.edit-badge {
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--ff-tag-bg);
    color: var(--ff-tag-text);
    font-size: var(--ff-fs-eyebrow);
    white-space: nowrap;
}

.nav-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 5px;
    height: var(--ff-h-ctl);
    padding: 0 8px;
    border: 0;
    border-radius: var(--ff-r-ctl);
    background: transparent;
    color: var(--ff-chrome-icon);
    font-family: var(--ff-font);
    font-size: var(--ff-fs-meta);
    font-weight: 500;
    white-space: nowrap;
    cursor: pointer;
    transition: background-color 140ms var(--ff-ease-move), color 140ms var(--ff-ease-move);

    &:hover:not(:disabled) {
        background: var(--ff-ctl-hover);
        color: var(--ff-text-1);
    }

    &:disabled { opacity: 0.45; cursor: not-allowed; }

    &.is-paused { color: var(--ff-status-warn); }

    &:focus-visible {
        outline: 2px solid var(--ff-focus-ring);
        outline-offset: 1px;
    }
}

.icon-menu-btn {
    width: var(--ff-h-ctl);
    height: var(--ff-h-ctl);
    padding: 0;
    border: 0;
    border-radius: var(--ff-r-ctl);
    background: transparent;
    color: var(--ff-chrome-icon);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background-color 140ms var(--ff-ease-move), color 140ms var(--ff-ease-move);

    &:hover {
        background: var(--ff-ctl-hover);
        color: var(--ff-text-1);
    }

    &:focus-visible {
        outline: 2px solid var(--ff-focus-ring);
        outline-offset: 1px;
    }
}

/* 唯一滚动容器。⚠️ 不再用 `max-width + margin:auto` 收窄**整个容器** ——
   那样滚动条会停在 1280px 的右缘、在大窗口里浮在屏幕中间。
   收窄交给左右 padding：`max(var(--ff-content-inset), (100% - 1280px)/2)`，滚动条永远贴窗口。
   ⚠️ 顶部 padding 移给首块元素（.hero / .profile-skeleton / 找不到演员的空态卡），
   确保 sticky bar 贴死 top: 0 不漏底缝。新增"直接挂在容器下"的首块时必须补上这条间距。 */
.profile-body {
    --hero-p: 0;
    --ff-compact-bar-h: 56px;
    position: relative;
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    scrollbar-gutter: stable;
    overscroll-behavior-y: contain;
    overflow-anchor: none;
    box-sizing: border-box;
    padding: 0 max(var(--ff-content-inset), calc((100% - 1280px) / 2)) var(--ff-sp-6);
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-6);
}

/* 空态卡是 EmptyState 的根节点（scoped 样式照样命中它自己） */
.profile-body > .empty-card,
.profile-skeleton {
    margin-top: var(--ff-sp-6);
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
.sk-works { display: grid; grid-template-columns: repeat(auto-fill, minmax(380px, 1fr)); gap: var(--ff-sp-3); }
.sk-work-card { pointer-events: none; }
.sk-static {
    display: block;
    border-radius: 4px;
    background: var(--ff-raised);
}
.sk-wcode { width: 96px; height: 16px; border-radius: 4px; }
.sk-wtitle { width: 100%; height: 12px; border-radius: 4px; margin-top: 2px; }
.sk-wshort { width: 66%; }

@keyframes pf-pulse {
    0%, 100% { opacity: 0.55; }
    50% { opacity: 0.95; }
}

.hero {
    position: relative;
    margin-top: var(--ff-sp-6);
    /* ⚠️ `overflow: hidden` 会把 flex 子项的 `min-height: auto` 变成 0 ⇒ 这张卡会被
       上面的滚动容器**压扁**（实测：整张卡只剩标题行高、头像被裁掉半截）。
       环境底要裁边角，所以必须同时把它钉成不可压缩。 */
    flex: 0 0 auto;
    overflow: hidden;
    display: flex;
    gap: var(--ff-sp-6);
    align-items: flex-start;
    padding: var(--ff-sp-6);
    border-radius: var(--ff-radius-card);
    /* 与演员墙的卡同一套玻璃材质：身份卡是"形象面"，不是数据面 */
    background: var(--ff-glass-bg);
    box-shadow: var(--ff-glass-shadow);
    transform-origin: center top;
    opacity: calc(1 - var(--hero-p, 0) * 0.82);
    transform: translateY(calc(var(--hero-p, 0) * -14px)) scale(calc(1 - var(--hero-p, 0) * 0.04));
    will-change: transform, opacity;
}

/* 环境底三层：图 → 模糊/提饱和 → 面板色柔化遮罩。
   ⚠️ 遮罩用 `--ff-panel` 而不是近黑：浅色主题下黑罩会把卡压成一块脏灰，
      用面板色才"还是这张卡，只是有了光"。
   ⚠️ **只给演员资料卡**（2026-11-30 主人裁决）：作品卡是列表，一屏十几张各自高斯模糊，
      既费 GPU 又让封面互相抢；作品卡的封面本身就是主体，不需要再垫一层。 */
.hero-ambient {
    position: absolute;
    inset: 0;
    pointer-events: none;
    overflow: hidden;
    opacity: clamp(0, calc(1 - var(--hero-p, 0) * 1.35), 1);
}

.hero-ambient img {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
    /* 半径比浮层小一档：这些块面积小，56px 会把卡片糊成一片没有形状的色块 */
    filter: blur(32px) saturate(1.2);
    transform: scale(1.18);
    opacity: 0.5;
}

.hero-scrim {
    position: absolute;
    inset: 0;
    background: var(--ff-panel);
    opacity: 0.74;
}

.hero-avatar,
.hero-info {
    position: relative;
    z-index: 1;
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
    transform-origin: left top;
    transform: translate3d(calc(var(--hero-p, 0) * -8px), calc(var(--hero-p, 0) * -14px), 0)
        scale(calc(1 - var(--hero-p, 0) * 0.14));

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

    .hero-reading,
    .spec-block,
    .meta-group {
        opacity: clamp(0, calc(1 - var(--hero-p, 0) * 1.6), 1);
        transform: translateY(calc(var(--hero-p, 0) * -12px));
    }
}

.hero-title-row {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--ff-sp-2);
    transform-origin: left center;
    transform: translate3d(calc(var(--hero-p, 0) * -12px), calc(var(--hero-p, 0) * -10px), 0);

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

/* 「已跳过自动补」pill 是可点的恢复入口：原生 button 保留键盘语义，这里只把 UA 外观剥平 */
.pill-click {
    appearance: none;
    border: 0;
    font-family: inherit;
    line-height: inherit;
    cursor: pointer;
    transition: color 140ms var(--ff-ease-move);

    &:hover { color: var(--ff-text-1); }
    &:focus-visible { outline: 2px solid var(--ff-focus-ring); outline-offset: 2px; }
}

/* 星座：符号本身就是"点睛"，所以不再给 12 种颜色（一屏 12 色 = 没有主次）。
   底沿用 hero 上的玻璃发丝片，与作品数 pill 同一档材质。 */
.zodiac {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 9px 2px 7px;
    border-radius: 999px;
    background: var(--ff-tag-glass-bg);
    box-shadow: inset 0 0 0 1px var(--ff-tag-glass-line);
    color: var(--ff-text-1);
    font-size: var(--ff-fs-meta);
    font-weight: 500;
    line-height: 1.5;
}

/* 符号给一个固定方槽居中：靠 flex 定位，不再用 translateY 拧 ——
   字形自带上下不对称，硬压基线在不同字号下会翻车（截图里那个"偏上"就是这么来的）。
   字体栈显式给 Segoe UI Symbol：让浏览器走**符号字体**而不是彩色 emoji 字体。 */
.zodiac-glyph {
    width: 16px;
    height: 16px;
    flex: 0 0 16px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    font-family: 'Segoe UI Symbol', 'Segoe UI', system-ui, sans-serif;
    font-variant-emoji: text;
    font-size: 13px;
    line-height: 1;
    color: var(--ff-text-2);
}

/* 四元素点睛：只染符号，底与字保持中性（一屏两个同色系符号是常态，底上色就成色块墙） */
.zodiac.is-fire .zodiac-glyph { color: var(--ff-zx-fire); }
.zodiac.is-earth .zodiac-glyph { color: var(--ff-zx-earth); }
.zodiac.is-air .zodiac-glyph { color: var(--ff-zx-air); }
.zodiac.is-water .zodiac-glyph { color: var(--ff-zx-water); }

/* 资料规格块：5 列定宽，数值用 tabular-nums，`88 - 58 - 86` 三个数才对齐；长文本（所属）省略号 + title。 */
.spec-block {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-3);
    padding-bottom: var(--ff-sp-3);
    border-bottom: 1px solid var(--ff-line);
}

.spec-grid {
    display: grid;
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: var(--ff-sp-2) var(--ff-sp-3);
}

.spec-cell {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
}

/* 名字下面的读音行：退到第二档灰、字号比名字小三档以上，才有"注释"的关系 */
.hero-reading {
    margin-top: calc(-1 * var(--ff-sp-1));
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
    letter-spacing: 0.01em;
}

/* 别名里的读音小字：同一 chip 内，比别名本体小一号、退一档灰 */
.chip-kana {
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
}

.spec-lbl {
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
}

.spec-val {
    font-size: var(--ff-fs-body);
    font-weight: 500;
    color: var(--ff-text-1);
    font-variant-numeric: tabular-nums;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

/* 空值：只用最弱那一档灰，看得出"这里没有"，又不至于像报错 */
.spec-val.is-empty {
    color: var(--ff-text-2);
    opacity: 0.55;
}

/* 年龄跟在生日后面：同一格、退一档灰 —— 它是派生值，不该和生日抢同一档权重 */
.spec-sub {
    margin-left: 6px;
    font-size: var(--ff-fs-eyebrow);
    font-weight: 400;
    color: var(--ff-text-2);
}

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

/* 站点标签是最弱的一层信息（不是"这个人的名字"）：底再退半档，避免和别名抢同一视觉档位 */
.chip-plain {
    background: transparent;
    box-shadow: inset 0 0 0 1px var(--ff-line);
    color: var(--ff-text-2);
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

/* 「＋ 别名」：编辑模式才出现的动作，用同一套 chip 底，只把字退一档（它是动作、不是数据） */
.chip-add {
    border: 0;
    color: var(--ff-text-2);
    cursor: pointer;

    &:hover { color: var(--ff-text-1); }
}

/* 「拆出」：比 × 多一个词，因为它是"恢复一个人"，不该像删除那样一个字带过 */
.chip-act {
    border: 0;
    padding: 0;
    background: transparent;
    color: var(--ff-text-2);
    font-size: var(--ff-fs-meta);
    line-height: 1;
    cursor: pointer;

    &:hover { color: var(--ff-text-1); }
}

.works-section {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-3);
}

.works-bar {
    position: sticky;
    /* 非整数 DPR（如 125% 缩放）下 top:0 会因亚像素取整与顶栏裂出 0.x~1px 漏底缝隙，
       向上多贴 1px 由 .profile-body 的 overflow 裁剪边界自然切平。 */
    top: -1px;
    z-index: 8;
    height: var(--ff-compact-bar-h);
    box-sizing: border-box;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--ff-sp-3);
    padding: var(--ff-sp-2) calc(var(--hero-p, 0) * var(--ff-sp-4));
    border-bottom: 1px solid transparent;
    border-radius: 0 0 var(--ff-radius-card) var(--ff-radius-card);
    /* 独立合成层防亚像素 1px 抖动，不做任何 scaleY 伸缩 */
    transform: translateZ(0);
    will-change: transform;
    transition:
        background 110ms var(--ff-ease-move),
        border-color 110ms var(--ff-ease-move),
        box-shadow 110ms var(--ff-ease-move),
        backdrop-filter 110ms var(--ff-ease-move);

    &.is-pinned {
        background: var(--ff-glass-cover-bg);
        backdrop-filter: var(--ff-glass-cover-backdrop);
        border-bottom-color: var(--ff-line);
        box-shadow: var(--ff-overlay-shadow);
    }
}

/* 减少动态效果：吸附动画与"弹一下"的入场都是纯装饰，直接关掉（磁吸本身由 JS 关，见 syncHeroMorph） */
@media (prefers-reduced-motion: reduce) {
    .works-bar {
        transition: none;
    }
}

.works-bar-left {
    position: relative;
    flex: 1 1 auto;
    min-width: 0;
    display: grid;
    align-items: center;

    > * {
        grid-area: 1 / 1;
        min-width: 0;
    }
}

.section-head-left {
    display: flex;
    align-items: baseline;
    gap: var(--ff-sp-2);
    opacity: ~"clamp(0, 1 - (var(--hero-p, 0) - 0.15) * 2.2, 1)";
    transform: ~"translateY(calc(clamp(0, (var(--hero-p, 0) - 0.15) * 2.2, 1) * -8px))";
    pointer-events: auto;

    h2 {
        margin: 0;
        font-size: var(--ff-fs-title);
        font-weight: 600;
        color: var(--ff-text-1);
    }
}

.works-bar.is-pinned .section-head-left {
    pointer-events: none;
}

.section-count {
    height: 18px;
    min-width: 18px;
    padding: 0 6px;
    box-sizing: border-box;
    border-radius: 9px;
    background: var(--ff-danger-badge);
    color: var(--ff-on-danger);
    font-size: var(--ff-fs-meta);
    line-height: 18px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    text-align: center;
}

.works-bar-actor {
    display: flex;
    align-items: center;
    gap: var(--ff-sp-3);
    min-width: 0;
    opacity: ~"clamp(0, (var(--hero-p, 0) - 0.48) / 0.45, 1)";
    transform: ~"translateY(calc((1 - clamp(0, (var(--hero-p, 0) - 0.48) / 0.45, 1)) * 8px))";
    pointer-events: none;

    &.is-clickable {
        pointer-events: auto;
        cursor: pointer;

        &:hover .bar-name {
            color: var(--ff-highlight);
        }
    }
}

.bar-avatar {
    width: 34px;
    height: 34px;
    flex: 0 0 34px;
    border-radius: var(--ff-radius-ctl);
    overflow: hidden;
    background: var(--ff-raised);
    box-shadow: inset 0 0 0 1px var(--ff-card-outline);
    display: flex;
    align-items: center;
    justify-content: center;

    img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
    }
}

.bar-initial {
    font-size: var(--ff-fs-body);
    font-weight: 600;
    color: var(--ff-text-2);
}

.bar-identity {
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
}

.bar-name-row {
    display: flex;
    align-items: center;
    gap: var(--ff-sp-2);
    min-width: 0;
}

.bar-name {
    font-size: var(--ff-fs-title);
    font-weight: 600;
    color: var(--ff-text-1);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    transition: color 140ms var(--ff-ease-move);
}

.bar-zodiac {
    padding: 1px 6px;
    font-size: var(--ff-fs-eyebrow);
    flex: 0 0 auto;
}

.bar-summary {
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
}

.works-bar-right {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    gap: var(--ff-sp-3);
}

.bar-count {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
    white-space: nowrap;
    padding-right: var(--ff-sp-2);
    border-right: 1px solid var(--ff-line);
    opacity: ~"clamp(0, (var(--hero-p, 0) - 0.55) / 0.4, 1)";
    transform: ~"translateX(calc((1 - clamp(0, (var(--hero-p, 0) - 0.55) / 0.4, 1)) * 6px))";
}

.works-bar:not(.is-pinned) .bar-count {
    pointer-events: none;
}





.work-card {
    position: relative;
    height: 144px;
    box-sizing: border-box;
    display: flex;
    align-items: stretch;
    gap: var(--ff-sp-3);
    padding: var(--ff-sp-3);
    border-radius: var(--ff-r-card);
    background: var(--ff-glass-bg);
    box-shadow: var(--ff-glass-shadow);
    contain: layout style;
    transition: opacity 0.12s ease, transform 160ms var(--ff-ease-move), box-shadow 160ms var(--ff-ease-move);

    &:hover {
        will-change: transform;
        transform: translateY(-2px);
        box-shadow: var(--ff-shadow-1), inset 0 0 0 1px var(--ff-highlight-line);
    }

    &[data-cursor] {
        will-change: transform;
        transform: scale(1.012);
        z-index: 1;
        outline: 2px solid var(--ff-focus-ring);
        outline-offset: 2px;
        box-shadow: var(--ff-shadow-lift);

        .code-text {
            color: var(--ff-highlight);
        }
    }

    &:hover .work-copy,
    &[data-cursor] .work-copy {
        opacity: 1;
    }
}

.profile-body.is-key-repeat .work-card {
    transition: none;
}

.profile-body.is-scrolling .work-card[data-cursor] {
    transition: none;
}

.profile-body.is-scrolling .work-card:hover {
    will-change: auto;
    transform: none;
    box-shadow: var(--ff-glass-shadow);
}

.profile-body.is-locating .work-card:not([data-cursor]) {
    opacity: 0.3;
}

.profile-body.is-locating .work-card[data-cursor] {
    transform: scale(1.02);
}

/* 描边环已统一由 .hero 的 --ff-glass-shadow 唯一承担：这里不再叠 inset 内环，避免浅色下拼出 2px 双层粗脏边。 */

.work-cover,
.work-info {
    position: relative;
    z-index: 1;
}

.work-cover {
    flex: 0 0 auto;
    height: 100%;
    aspect-ratio: var(--ff-cover-ratio);
    padding: 0;
    border: 0;
    /* ⚠️ 必须显式声明：这是 `<button>`，按钮**不继承**父级 font-family，会退回浏览器
       默认的 Arial 系。角标的 500 字重在默认字体上没有字面 ⇒ 回退或合成，比文件视图
       的角标细一档（与片库 `.wgc-cover` 同一处坑）。 */
    font-family: var(--ff-font);
    border-radius: var(--ff-r-ctl);
    overflow: hidden;
    contain: layout style paint;
    background: var(--ff-raised);
    outline: 1px solid var(--ff-card-outline);
    outline-offset: -1px;
    display: flex;
    align-items: center;
    justify-content: center;

    &.clickable { cursor: pointer; }

    .work-cover-sk {
        width: 100%;
        height: 100%;
        background: var(--ff-raised);
        display: flex;
        align-items: center;
        justify-content: center;

        &::after {
            content: '';
            width: 32px;
            height: 24px;
            border-radius: 4px;
            background: color-mix(in srgb, var(--ff-panel) 55%, var(--ff-raised));
        }
    }

    &:focus-visible {
        outline: 2px solid var(--ff-focus-ring);
        outline-offset: 2px;
    }

    .work-cover-img {
        width: 100%;
        height: 100%;
        object-fit: cover;
        display: block;
        opacity: 0;
        transition: opacity 180ms var(--ff-ease-size);

        &[data-loaded] {
            opacity: 1;
        }
    }
}

.cover-fallback {
    color: var(--ff-text-2);
    opacity: 0.6;
}

/* 轻量磨砂玻璃（值见 tokens 的 `--ff-badge-*`），6px 半径兼顾透底质感与滚动性能。 */
.date-badge {
    position: absolute;
    left: 6px;
    bottom: 6px;
    height: 18px;
    line-height: 18px;
    padding: 0 6px;
    border-radius: calc(18px * 0.42);
    background: var(--ff-badge-bg);
    backdrop-filter: var(--ff-badge-blur);
    box-shadow: var(--ff-badge-shadow);
    color: var(--ff-on-highlight);
    font-size: var(--ff-badge-fs);
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    pointer-events: none;
    animation: pf-detail-in 160ms ease-out;
}

.work-info {
    flex: 1 1 auto;
    min-width: 0;
    height: 100%;
    box-sizing: border-box;
    padding: 0;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    contain: layout style paint;
}

.work-code-row {
    flex: 0 0 auto;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--ff-sp-2);
    min-width: 0;
}

.work-code-wrap {
    flex: 0 1 auto;
    display: inline-flex;
    align-items: center;
    gap: 2px;
    min-width: 0;
}

.code-text {
    flex: 0 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--ff-fs-title);
    font-weight: 600;
    line-height: 1.15;
    color: var(--ff-text-1);
}

.off-pill {
    flex-shrink: 0;
    padding: 2px 7px;
    border-radius: 999px;
    background: var(--ff-tag-glass-bg);
    box-shadow: inset 0 0 0 1px var(--ff-tag-glass-line);
    color: var(--ff-text-1);
    font-size: var(--ff-fs-eyebrow);
    line-height: 1.1;
}

.work-title-row {
    margin: 4px 0 0;
    flex: 0 1 auto;
    display: flex;
    align-items: flex-start;
    gap: 2px;
    min-width: 0;
}

.work-title {
    margin: 0;
    flex: 1 1 auto;
    min-width: 0;
    font-size: var(--ff-fs-meta);
    font-weight: 400;
    line-height: 1.4;
    max-height: 34px;
    color: var(--ff-text-2);
    display: -webkit-box;
    -webkit-line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
}

.work-acts {
    flex: 0 0 auto;
    margin-top: auto;
    display: flex;
    align-items: center;
    gap: var(--ff-sp-1);
    animation: pf-detail-in 160ms ease-out;
}

.work-acts-sk {
    flex: 0 0 auto;
    margin-top: auto;
    display: flex;
    align-items: center;
    gap: var(--ff-sp-1);

    span {
        width: 28px;
        height: 28px;
        border-radius: var(--ff-r-ctl);
        background: var(--ff-raised);
    }
}

.pf-vg-sk {
    pointer-events: none;
}

@keyframes pf-detail-in {
    from { opacity: 0; }
    to { opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
    .work-cover .work-cover-img {
        opacity: 1;
        transition: none;
    }

    .date-badge,
    .work-acts {
        animation: none;
    }
}

.acts-spacer { flex: 1 1 auto; }

.act-ico {
    width: var(--ff-h-ctl);
    height: var(--ff-h-ctl);
    padding: 0;
    border: 0;
    border-radius: var(--ff-r-ctl);
    /* 玻璃卡内的小按钮采用相对薄涂 + 发丝边，与演员卡 / 片库主页视觉统一 */
    background: var(--ff-tag-glass-bg);
    box-shadow: inset 0 0 0 1px var(--ff-tag-glass-line);
    color: var(--ff-text-1);
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    transition: background-color 140ms var(--ff-ease-move), box-shadow 140ms var(--ff-ease-move), transform 140ms var(--ff-ease-enter);

    &:hover {
        background: var(--ff-ctl-on);
        box-shadow: inset 0 0 0 1px var(--ff-line-strong);
    }
    &:active { transform: scale(0.94); }

    /* 删除：只染图标和悬停底，**不涂整块红**（一块红在卡片里比内容还响） */
    &.is-danger {
        color: var(--ff-danger);

        &:hover { background: var(--ff-danger-weak); }
    }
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

/* 「用过的头像」：一排 40px 方图，当前那张带一圈内描边 —— 只靠位置说明不了"这张正在用" */
.cand-row {
    display: flex;
    flex-wrap: wrap;
    gap: var(--ff-sp-2);
}

.cand {
    width: 40px;
    height: 40px;
    padding: 0;
    border: 0;
    border-radius: var(--ff-radius-ctl);
    overflow: hidden;
    background: var(--ff-fill);
    cursor: pointer;

    img {
        width: 100%;
        height: 100%;
        object-fit: cover;
    }

    &.cur { box-shadow: inset 0 0 0 1.5px var(--ff-text-1); }
    &:hover:not(.cur) { box-shadow: inset 0 0 0 1px var(--ff-line); }
    &:disabled { cursor: default; opacity: 0.6; }
}

.field-note {
    margin-left: var(--ff-sp-2);
    color: var(--ff-text-2);
    opacity: 0.75;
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
