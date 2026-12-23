<template>
    <div class="file-finder">
        <Teleport v-if="isHeaderOwner" :to="SHELL_HEADER_SLOTS.left">
            <!-- ⚠️ `:model-value` + `@change`，不能改回 `v-model`：清空要先过确认，
                 `update:modelValue` 会抢在确认前把 dir 清掉（取消后 × 与视图状态回不来）。 -->
            <FolderSelector ref="folderSelector" :model-value="dir" label="请选择文件夹" keys="D" @change="setRoot" />
        </Teleport>

        <Teleport v-if="isHeaderOwner" :to="SHELL_HEADER_SLOTS.center">
            <!-- 地址槽（外层只管"一块面"，里层才是面包屑列表）。 -->
            <div class="nav-zone">
                <GalaxyLoadingBar />
                <TransitionGroup name="fx" tag="div" class="crumbs" @before-leave="pinLeaving">
                <n-tag v-if="crumbLayout.head" :key="crumbLayout.head.key" class="crumb"
                    :class="{
                        'crumb-root': crumbLayout.head.kind === 'root' && crumbLayout.head.path !== HOME_PATH,
                        'crumb-home': crumbLayout.head.path === HOME_PATH,
                        'crumb-current': crumbLayout.headCurrent,
                    }"
                    :title="crumbLayout.head.path === HOME_PATH ? undefined : crumbLayout.head.path"
                    :data-count="crumbLayout.headCurrent ? crumbCount : null"
                    :role="crumbLayout.headCurrent ? undefined : 'button'"
                    :tabindex="crumbLayout.headCurrent ? undefined : 0"
                    @keydown.enter.prevent="crumbLayout.headCurrent || onCrumbClick(crumbLayout.head)"
                    @keydown.space.prevent="crumbLayout.headCurrent || onCrumbClick(crumbLayout.head)"
                    @click="onCrumbClick(crumbLayout.head)"
                    @contextmenu.prevent="onCrumbContextMenu($event, crumbLayout.head)">
                    <n-icon v-if="crumbLayout.head.path === HOME_PATH" class="crumb-home-icon" :size="14"
                        :component="HomeOutline" />
                    <span class="crumb-text">{{ crumbLayout.head.name }}</span>
                </n-tag>
                <n-tag v-for="(row, i) in crumbLayout.tail" :key="row.key" class="crumb"
                    :class="{ 'crumb-root': row.kind === 'root', 'crumb-current': i === crumbLayout.tail.length - 1 }"
                    :title="row.path" :data-count="i === crumbLayout.tail.length - 1 ? crumbCount : null"
                    :role="i === crumbLayout.tail.length - 1 ? undefined : 'button'"
                    :tabindex="i === crumbLayout.tail.length - 1 ? undefined : 0"
                    @keydown.enter.prevent="i === crumbLayout.tail.length - 1 || onCrumbClick(row)"
                    @keydown.space.prevent="i === crumbLayout.tail.length - 1 || onCrumbClick(row)"
                    @click="onCrumbClick(row)"
                    @contextmenu.prevent="onCrumbContextMenu($event, row)">
                    <span class="crumb-text">{{ row.name }}</span>
                </n-tag>
                </TransitionGroup>
                <Transition name="uncached-pill">
                    <button
                        v-if="showUncachedPill"
                        type="button"
                        class="uncached-pill"
                        :class="{ 'is-saving': promotingCache, 'is-saved': promotedJustNow }"
                        :disabled="promotingCache || promotedJustNow"
                        :aria-label="uncachedPillAria"
                        v-tip="uncachedPillTip"
                        @click="promoteCurrentToCache"
                    >
                        <span class="uncached-dot" aria-hidden="true" />
                        <span class="uncached-text">
                            <template v-if="promotingCache">缓存中…</template>
                            <template v-else-if="promotedJustNow">已缓存</template>
                            <template v-else>写入缓存</template>
                        </span>
                    </button>
                </Transition>
            </div>
        </Teleport>

        <Teleport v-if="isHeaderOwner" :to="SHELL_HEADER_SLOTS.actions">
            <div class="toolbar">
                <div ref="searchSlot" class="search-slot" :class="{ 'is-open': searchOpen }">
                    <n-input ref="searchInput" v-model:value="searchText"
                        :input-props="{ 'aria-label': inGlobalSearch || atHome ? '全盘搜索' : '搜索当前目录' }"
                        :placeholder="inGlobalSearch || atHome ? '全盘搜索' : '搜索'" size="small" clearable
                        @keydown.esc="blurSearch" @blur="onSearchBlur" @focus="onSearchFocus"
                        @compositionstart="onSearchCompositionStart" @compositionend="onSearchCompositionEnd">
                        <template #prefix>
                            <n-icon :component="SearchOutline" />
                        </template>
                    </n-input>
                    <n-button class="search-btn" size="small" aria-label="搜索（S）" @click="openSearch"
                        v-tip="{ text: '搜索', keys: 'S' }">
                        <template #icon>
                            <n-icon :component="SearchOutline" />
                        </template>
                    </n-button>
                </div>
                <button v-if="!atHome && !playlistLevel && searchOpen" type="button"
                    class="search-scope-pill" :class="{ 'is-global': globalSearchScope }"
                    :aria-label="globalSearchScope ? '搜索范围：全盘缓存，点击切回当前目录' : '搜索范围：当前目录，点击切换全盘搜索'"
                    @mousedown.prevent @click="toggleGlobalSearchScope"
                    v-tip="{ text: globalSearchScope ? '当前：全盘缓存搜索（点击切回当前目录）' : '当前：仅过滤当前目录（点击切换全盘搜索）' }">
                    {{ globalSearchScope ? '全盘' : '当前' }}
                </button>
                <SortMenu v-model="sortMode" :show-disk="inGlobalSearch"
                    :disabled="scanning || (atHome && !inGlobalSearch)" :menu-props="moreMenuProps" />
                <GridDensityMenu v-model="density" :menu-props="moreMenuProps" />
                <n-button class="icon-lg" size="small" :class="{ 'is-on': isFlatView }"
                    aria-label="平铺视图"
                    :aria-pressed="isFlatView"
                    :disabled="scanning || !canToggleFlat" @click="toggleFlatView"
                    v-tip="isFlatView ? { text: '平铺视图' } : (canToggleFlat ? { text: '平铺这一层' } : { text: '清单不支持平铺' })">
                    <template #icon>
                        <n-icon :component="FlatCards24" />
                    </template>
                </n-button>
                <span class="toolbar-sep" aria-hidden="true"></span>
                <n-dropdown trigger="click" :options="moreOptions" :disabled="scanning" :menu-props="moreMenuProps"
                    @select="onMoreSelect">
                    <n-button class="icon-lg" size="small" :disabled="scanning" aria-label="更多">
                        <template #icon>
                            <n-icon>
                                <MoreVertical28Filled />
                            </n-icon>
                        </template>
                    </n-button>
                </n-dropdown>
            </div>
        </Teleport>
        <!-- 2026-10-21 主人裁决：次栏整条去掉。
             盘条：没有场景 —— 换盘用左上角的选择器就够，多一排是重复入口；
             换封面：不是高频动作，回到「更多」里（低频动作不该占常驻位置）。 -->
        <!-- 失败横幅：和"空目录"那行浅灰小字是**两件事**，绝不能混成一件事。
             空 = 这里本来就没有东西；横幅 = 这里应该有东西、但现在读不到。
             不做 closable：它的寿命由取数结果管（下一次成功就自动消失）——
             手动关掉只会让"我读不到"这个事实重新变回一片空白，那是在骗人。
             文案来自服务端给的 kind（ApiError.kind），不是 match 错误文本。 -->
        <!-- 横幅在**文档流里**（顶栏不再是浮层 ⇒ 不用再替它让出 `--ff-header-h`）。
             左缩进与顶栏、网格共用 `--ff-content-inset`；右缩进再加 `--ff-scrollbar-w` ——
             网格的 `scrollbar-gutter: stable` 常驻占 8px，否则横幅右缘会比卡片多出一条。 -->
        <Banner v-if="banner.text" :type="banner.type"
            style="margin: 8px calc(var(--ff-content-inset) + var(--ff-scrollbar-w)) 4px var(--ff-content-inset)">
            {{ banner.text }}
        </Banner>
        <!-- `--ff-grid-cols` 是列数的唯一出口（值来自 `density.ts`）；
             `data-density` 供紧凑档收缩标题/角标（见样式里那组 `--item-*` 变量）。 -->
        <!-- 只包一层：给扫描动效一个"铺满网格可视区"的定位祖先。
             动效必须只作用于这一块（不是整窗），而下面的 `.image-box` 自己是滚动容器，
             把遮罩放它里面会跟着内容一起滚走。 -->
        <div class="image-box-wrap" @contextmenu.prevent="onBlankCtx">
            <VirtualGrid
                ref="fileGridRef"
                :items="showHome ? [] : fileList"
                :get-key="gridItemKey"
                :cols="gridCols"
                :row-height="calcFileRowHeight"
                :gap-x="16"
                :gap-y="6"
                :padding-top="18"
                :padding-right="18"
                :padding-left="18"
                :padding-bottom="hasBottomBar ? 62 : 6"
                :top-inset="6"
                :bottom-inset="hasBottomBar ? 62 : 6"
                :host-class="['image-box', { 'is-glowing': !!glow && scanning, 'has-bar': hasBottomBar }]"
                :data-density="density"
                :data-version="gridDataVersion"
                :slot-version="gridSlotVersion"
                :style="{ '--ff-grid-cols': gridCols }"
                @scroll="onImageBoxScroll"
                @visible-range="onFileVisibleRange"
                @layout-change="onGridLayoutChange"
            >
                <!-- 首页（空白区，2026-11-11）：没有当前这一屏的时候，把"有缓存的盘"直接列出来，
                     点一块盘就进它缓存记录里**最上层**的那一屏 —— 省掉"先去缓存记录找一行"。
                     ⚠️ 它**不是** `.image-box-item`：放在 #empty 槽里，与内容网格完全解耦。
                     ⚠️ 与 `.empty-tip` 互斥：有盘时那句灰字必须让位（判据在 `emptyView` 里）。 -->
                <template #empty>
                    <HomeDisks v-if="showHome" :disks="homeDisks" @open="openHomeTop" @renamed="reloadHome" />
                    <div v-else-if="loading && !emptyView" class="ff-sk-grid" aria-busy="true">
                        <div v-for="i in gridCols * 2" :key="i" class="ff-sk-card">
                            <div class="ff-sk-cover sk" />
                            <span class="sk ff-sk-line" />
                            <span class="sk ff-sk-line ff-sk-short" />
                        </div>
                    </div>
                    <EmptyState v-else-if="emptyView" variant="inline" class="empty-tip" :title="emptyView.text">
                        <template v-if="emptyView.pickIcon" #title>还没选文件夹 —— 点顶栏左侧<img class="icon-inline" :src="FolderPng" alt="选文件夹" />图标选一个</template>
                        <template v-if="emptyView.folder" #icon>
                            <img class="empty-folder" :src="FolderPng" alt="空文件夹" />
                        </template>
                        <template v-if="emptyView.clearSearch" #actions>
                            <button type="button" class="ffo-btn ffo-btn--outline" @click="clearSearch">清空搜索</button>
                        </template>
                    </EmptyState>
                </template>
                <!-- key 不能只用 item.name：封面条目的 name 取的是**封面图文件名**，
                     同一层的两个文件夹若都叫 cover.jpg，就会生成两个 key="cover"。
                     加上 dir 就唯一了（folder 模式下 dir 是父目录，同样唯一）。 -->
                <!-- ⚠️ `v-memo`：配合行虚拟化，仅重绘变化字段的卡片，光标走 `[data-cursor]` 命令式打标。 -->
                <template #item="{ item, lightweight }">
                    <div
                        v-memo="[
                            item, lightweight, picking && isPickable(item), isPicked(item),
                            opening === itemKeyOf(item), plMember.has(itemKeyOf(item)),
                        ]"
                        class="image-box-item"
                        :class="{
                            pickable: picking && isPickable(item),
                            picked: isPicked(item),
                            opening: opening !== '' && opening === itemKeyOf(item),
                        }"
                        :data-key="itemKeyOf(item)"
                        :title="item.name + ' ' + getSize(item.size)"
                        @click="onItemClick(item)"
                        @dblclick="handleOpen($event, item)"
                        @contextmenu.prevent.stop="onContextMenu($event, item)"
                    >
                        <div v-if="opening !== '' && opening === itemKeyOf(item)" class="opening-mask">
                            <n-spin :size="20" />
                        </div>
                        <div class="card-cover"
                            :class="{
                                'is-media-cover': !lightweight && (item.type === 'work' || item.type === 'image' || item.type === 'video') && !!item.thumb,
                                'is-folder-stage': !lightweight && item.type === 'folder' && !item.thumb,
                                'is-dir-avatar': !lightweight && item.type === 'folder' && !!item.thumb,
                            }">
                            <div v-if="lightweight" class="card-cover-sk" aria-hidden="true" />
                            <!-- 待补封面：全可视区的连补卡都垫一层纯 CSS 显影（点阵 + 光带），
                                 光带相位按行列错开 ⇒ 一道波扫过网格（细节与性能判据见 list.less） -->
                            <div v-else-if="item.thumbPending" class="card-cover-sk is-pending" aria-hidden="true">
                                <!-- 与补封面工作台 pending 卡同一套加载场；30fps 对慢扫光无感，重绘量减半 -->
                                <DotField :active="true" :fps="30" />
                            </div>
                            <template v-else>
                                <template v-if="(item.type === 'work' || item.type === 'image' || item.type === 'video') && !!item.thumb">
                                    <img :key="`bg:${item.thumb}`"
                                        class="card-img-bg" :src="thumbUrl(item.thumb)" alt="" aria-hidden="true"
                                        decoding="async" />
                                    <div class="card-img-scrim" aria-hidden="true" />
                                    <img :key="item.thumb"
                                        :ref="mountThumbImg"
                                        class="card-img can-preview" :src="thumbUrl(item.thumb)" :alt="item.dir"
                                        decoding="async" @load="handleThumbLoad" @error="handleThumbError" @click="onPreviewClick(item)" />
                                </template>
                                <template v-else-if="item.type === 'folder' && !!item.thumb">
                                    <div class="card-avatar-ring">
                                        <img :key="`dir:${item.thumb}`"
                                            :ref="mountThumbImg"
                                            class="card-avatar" :src="thumbUrl(item.thumb)"
                                            :alt="item.dir || ''"
                                            decoding="async" @load="handleThumbLoad" @error="handleThumbError" />
                                    </div>
                                </template>
                                <img v-else-if="item.type === 'folder'" :src="folderIcon" :alt="item.dir || ''" class="folder-face">
                                <div v-else :title="item.dir"
                                    :class="`file-cover fiv-cla fiv-icon-${(item.ext || '').toLowerCase()}`" class="file-face">
                                </div>
                            </template>
                            <div v-if="!lightweight && ((isDirCard(item) && playableVideoCountOf(item) !== 1) || (item.type === 'folder' && !!item.thumb) || (item.size || 0) > 0)" class="card-badges">
                                <span v-if="isDirCard(item) && playableVideoCountOf(item) !== 1" class="badge">{{ playableVideoCountOf(item) }} 个文件</span>
                                <span v-else-if="item.type === 'folder' && !!item.thumb" class="badge badge-dir" aria-hidden="true">
                                    <n-icon :size="12" :component="FolderOutline" />
                                </span>
                                <span v-if="(item.size || 0) > 0" class="badge badge-size">{{ getSize(item.size) }}</span>
                            </div>
                        </div>
                        <div class="card-title" :class="{ 'is-single': !!item.diskLabel }" :title="item.name">{{ item.name }}</div>
                        <div v-if="item.diskLabel" class="card-disk" :title="`${item.diskLabel} · ${item.dir}`"><i class="disk-dot" :class="{ 'is-off': item.dir.startsWith('#') }" aria-hidden="true" /><span class="disk-text">{{ item.diskLabel }}</span></div>
                        <!-- ⚠️ 这三颗**不受 `lightweight` 影响**。轻量壳的目的是"滚动时别挂图片再被甩出去"
                             （见 VirtualGrid 的降级判据），而它们是纯 CSS 形状 + 文本，没有解码成本。
                             留着它们，快速滚动时角标才不会整批消失又出现。 -->
                        <i v-if="isPicked(item)" class="pick-badge" aria-hidden="true"></i>
                        <i v-if="plMember.has(itemKeyOf(item))" class="pl-badge" aria-hidden="true"></i>
                        <i v-if="item.missing" class="pl-missing-badge">已失效</i>
                    </div>
                </template>
            </VirtualGrid>
            <!-- 压暗层（2026-11-30）：视口大小的纯色层。压暗绝不能写在 .image-box 上 ——
                 opacity<1 是组透明，会逼 Chromium 把几万 px 的滚动内容整块画进离屏表面，
                 超预算的瓦片渲染成黑（"第一屏正常、越滚越黑"的根因，见 grid.less）。
                 拍点：随 glow 挂载淡入，scanning 变 false（波浪扫出）即 420ms 退场。 -->
            <Transition name="dim">
                <div v-if="glow" class="grid-dim" :class="{ 'is-clearing': glow && !scanning }"
                    aria-hidden="true"></div>
            </Transition>
            <ScanGlow
                v-if="glow"
                :key="glowKey"
                :kind="glow"
                :running="scanning"
                :cancelling="cancelling"
                :done="scanDone"
                :pending="scanPending"
                :snapshot="lensShot"
                @cancel="onScanCancel"
                @swept="onScanSwept"
                @closed="glow = ''"
            />
            <!-- 状态条 / 换封面底栏：悬浮于 .image-box-wrap 底部，复用全站 --ff-tip-* 毛玻璃材质 -->
            <Transition name="fx-bar">
                <div v-if="(!glow && scanning) || picking" class="scan-bar-slot">
                    <div class="scan-bar">
                        <template v-if="!scanning">
                            <span class="pick-badge">换封面</span>
                            <span class="pick-count">已选 <b>{{ pickedCount }}</b> 处</span>
                            <span v-if="!pickedCount" class="scan-hint">点有封面的格子；没有封面的那是「补封面」管的事</span>
                            <span class="pick-spacer"></span>
                            <div class="pick-acts">
                                <n-button size="small" :disabled="!pickedCount" @click="clearPicked">清空</n-button>
                                <n-button size="small" @click="exitPick">退出</n-button>
                                <n-button class="pick-go" size="small" type="primary" :disabled="!pickedCount" @click="openFaces">
                                    换封面
                                </n-button>
                            </div>
                        </template>
                        <template v-else>
                            <span class="scan-progress">{{ scanVerb }} {{ scanDone }} · 待 {{ scanPending }}</span>
                            <n-button size="small" :disabled="cancelling" @click="onScanCancel">
                                {{ cancelling ? '正在取消…' : '取消' }}
                            </n-button>
                            <span v-if="cancelling" class="scan-hint">当前这个目录扫完就停</span>
                        </template>
                    </div>
                </div>
            </Transition>
        </div>
        <!-- 扫描状态条。PC 文件管理器的做法：**进度和「取消」成对待在独立的一条里**，
             不挤进工具条、不顶掉任何按钮（工具条那边只把动作置灰）。
             为什么不再"就地换"：那样工具条的子元素个数会随 `scanning` 变，
             而 naive-ui 的 n-space 在子元素个数变化时会重复 key、错位复用节点 ——
             界面上就出现了两个「重读这一片」和一个点了没反应的「取消」。
             现在这一条整条出现/消失，工具条一个字都不动。
             取消**点了立刻有反馈**：按钮当场变「正在取消…」并置灰。
             ⚠️ 取消只在**目录边界**生效（当前这个目录会扫完）—— 那是刻意的：
             半途中断会留下写了一半的缓存。所以文案要说"当前这个扫完就停"，
             不能让用户以为点了就应该立刻停。 -->
        <!-- ⚠️ `.scan-bar-slot` 只为让"挂上/摘掉"的高度可过渡：状态条在文档流里，
             只淡入不够（卸载那帧网格会跳 50px）。用 `grid-template-rows: minmax(0,1fr) ↔ minmax(0,0fr)`
             —— 零魔数，内容多高都收得干净（Chromium 152 实测，docs/probes/bar-collapse/）。
             ⚠️ 两个前提缺一不可：① 轨道必须 `minmax(0,…)`（裸 `0fr` 的 auto 最小尺寸会被
                `.scan-bar` 的 `min-height:40px` 顶死）；② 里层必须 `overflow:hidden`（网格项最小尺寸才归 0）。
             ⚠️ 扫描条与挑选条共用这一条（不会同时出现），动画自然同一份。 -->
        <!-- ⚠️ glow 期间**不出这一条**（2026-11-08 主人定位）：
             它在文档流里，挂上时靠 `grid-template-rows: 1fr→0fr` 从 0 长到 40px，
             而这 40px 是**从网格里扣的** ⇒ `.image-box-wrap` 变矮、里面的遮罩与 canvas
             被自下而上压扁，同时这条自己向下展开 —— 合起来就是"先上后下"。
             它的两条信息（已扫/待扫、取消）已经搬进光雾面板，功能没有丢。
             `picking` 那条与 glow 不会同时出现（进模式前会等扫描结束）。 -->
        <!-- 状态条已移入 .image-box-wrap 内部实现底部毛玻璃悬浮 -->
        <!-- 「这个封面下有哪几个文件」层：2026-11-11 改成**纵向菜单**（2~5 项里挑一个，不是内容网格）。
             尺度照 `ctx-menu.css`：32 行高、16 线条图标、名字左对齐、大小右对齐。
             ⚠️ 名字拆两段（`fileNameSplit.ts`）不用 `text-overflow: ellipsis`：
                前缀往往相同，区分点（A/B、前編/後編）和扩展名都在尾部，尾部省略正好藏起唯一区分点。
             ⚠️ 键盘进出全靠**焦点**：焦点落在项上时 `isGridKeyBlocked` 自动为真 ⇒ 网格方向键
                收不到事件，两个选择器不打架；不给焦点的话方向键会穿透进来。两条都是必做项。 -->
        <PointMenu :show="popover.visible" :x="popover.x" :y="popover.y" variant="list" @close="closeFileList">
            <!-- 裸 flex（不是 n-space / .hstack）：这里 v-for 的是文件列表，个数天生会变 -->
            <div class="file-list" tabindex="-1" ref="fileListBox" role="listbox" aria-label="这个封面下的文件"
                :aria-activedescendant="fileCursor >= 0 ? `file-opt-${fileCursor}` : undefined"
                @keydown.stop="onFileListKeydown">
                <div v-for="(f, i) in rows" class="file-item" :class="{ 'file-cursor': i === fileCursor }"
                    :key="f.name" :id="`file-opt-${i}`" role="option" :aria-selected="i === fileCursor"
                    @dblclick="openFile(f.name)" @mouseenter="hoverFile(i)"
                    :title="f.name + ` ${getSize(f.size) || ''}`">
                    <!-- 线条图标（与右键菜单同族），**不用** `fiv-icon-*` 那套系统大图标；
                         整层都是同一部片的文件，图标只负责"这是视频还是图片"，不负责好看。 -->
                    <n-icon class="file-icon" :size="16" :component="iconOf(f.name)" />
                    <!-- ⚠️ 两段之间**不许有空格/换行**：宽度够时它们必须首尾相接成完整文件名 -->
                    <span class="file-name">
                        <span class="name-head">{{ f.head }}</span><span class="name-tail">{{ f.tail }}</span>
                    </span>
                    <!-- 大小用 `<i>`：`.file-name` 那条 flex 规则会吃掉 `span` 的默认行为 -->
                    <i class="file-size">{{ getSize(f.size) }}</i>
                </div>
            </div>
        </PointMenu>
        <PointMenu :show="ctxMenu.visible" :x="ctxMenu.x" :y="ctxMenu.y" variant="menu" @close="closeCtxMenu">
            <!-- Apple 式纵向菜单（图标+标签+分组发丝线），内容 teleport 到 body ⇒ 样式走非 scoped 的 ctx-menu.css。 -->
            <div ref="ctxMenuBox" class="ctx-menu" tabindex="-1" @mouseover="onCtxMenuHover" @keydown.stop="onCtxMenuKeydown">
                <!-- 面包屑组（2026-11-14）：只有"对这一段做点什么"的两件事。
                     ⚠️ 刻意**不含**目录工具组（刷新 / 补封面 / 重新读取）：那一组作用于"当前这一层"，
                     挂在祖先段上会让人分不清补的是哪一层，而且"从这里重新读取"等于给读盘开了
                     第 4 个入口 —— 业主 2026-11-14 的口径是读盘只归文件视图那三个扫描入口。 -->
                <template v-if="ctxMenu.mode === 'crumb'">
                    <button type="button" class="ctx-item" @click="copyCrumbPath">
                        <n-icon :size="16" :component="LinkOutline" />
                        <span class="ctx-label">复制路径</span>
                    </button>
                    <button type="button" class="ctx-item" @click="openCrumbInExplorer">
                        <n-icon :size="16" :component="FolderOpenOutline" />
                        <span class="ctx-label">在资源管理器中打开</span>
                    </button>
                </template>
                <!-- 文件组：只有卡片右键才有（空白处没有"这一张"）。
                     只读层（锚点路径）没有真磁盘路径 ⇒ 复制地址/打开文件夹禁用。 -->
                <template v-if="ctxMenu.mode === 'card'">
                    <button type="button" class="ctx-item" @click="copyNameStem">
                        <n-icon :size="16" :component="CopyOutline" />
                        <span class="ctx-label">复制文件名</span>
                    </button>
                    <button type="button" class="ctx-item" :disabled="!!readOnlyLevel || !!ctxMenu.item?.dir?.startsWith(ANCHOR_PREFIX)" @click="copyPath">
                        <n-icon :size="16" :component="LinkOutline" />
                        <span class="ctx-label">复制文件地址</span>
                    </button>
                    <button type="button" class="ctx-item" :disabled="!!readOnlyLevel || !!ctxMenu.item?.dir?.startsWith(ANCHOR_PREFIX)" @click="revealInFolder">
                        <n-icon :size="16" :component="FolderOpenOutline" />
                        <span class="ctx-label">打开所在文件夹</span>
                    </button>
                    <button type="button" class="ctx-item" :disabled="isCtxRenameDisabled"
                        :title="isCtxRenameDisabled ? '离线或只读条目不可重命名' : undefined" @click="openRenameModal">
                        <n-icon :size="16" :component="CreateOutline" />
                        <span class="ctx-label">重命名</span>
                    </button>
                    <button v-if="ctxMenu.item && ctxMenu.item.cacheRelPath !== undefined" type="button" class="ctx-item"
                        @click="locateDir">
                        <n-icon :size="16" :component="LocateOutline" />
                        <span class="ctx-label">定位到所在目录</span>
                    </button>
                    <div class="ctx-sep" aria-hidden="true"></div>
                    <!-- 收录组：同一个菜单位置，两种模式——清单屏 = 移除；目录屏 = 加入。
                         模式判据读 playlistLevel（NavEntry.pl 派生），不读 path 前缀。 -->
                    <button v-if="playlistLevel" type="button" class="ctx-item" @click="removeFromCurrentPlaylist">
                        <n-icon :size="16" :component="StarOutline" />
                        <span class="ctx-label">{{ removeFromPlaylistLabel }}</span>
                    </button>
                    <template v-else>
                        <button type="button" class="ctx-item" @click="addToFavorite">
                            <n-icon :size="16" :component="StarOutline" />
                            <span class="ctx-label">加入收藏</span>
                        </button>
                        <button type="button" class="ctx-item" @click="openPlPicker">
                            <n-icon :size="16" :component="StarOutline" />
                            <span class="ctx-label">加入其他收藏夹…</span>
                            <n-icon :size="14" :component="ChevronForwardOutline" class="ctx-arrow" />
                        </button>
                    </template>
                    <div class="ctx-sep" aria-hidden="true"></div>
                </template>
                <!-- 目录工具组：卡片/空白两处都有，与「更多」下拉共用同一份 DIR_ACTIONS。
                     ⚠️ 面包屑右键（mode='crumb'）必须排除这一组和下面的导航组 ——
                     它们是"当前这一层"的工具，挂在祖先段上没有语义。 -->
                <template v-if="ctxMenu.mode !== 'crumb'">
                    <button v-for="a in dirActions" :key="a.key" type="button" class="ctx-item"
                        :disabled="a.disabled" @click="runDirAction(a.key)">
                        <n-icon :size="16" :component="a.icon" />
                        <span class="ctx-label">{{ a.label }}</span>
                    </button>
                    <!-- 导航组：只此一条，单独一组压在末尾。
                         为什么并进上面的目录工具组：那一组是"这一层的工具"（可反复做）；
                         清空重置的是**视图状态**、不删任何数据，但它会丢掉整个导航历史与搜索词、
                         不可撤销 ⇒ 与图标 × 共用同一份清空前确认（`confirmClearNav`）。
                         判据 `atHome` = 有没有走过路；扫描 / 挑封面期间也禁掉 ——
                         那两种状态下清空会把正在进行的活儿的舞台抽走（选中的格子还在、但看不见了）。 -->
                    <div class="ctx-sep" aria-hidden="true"></div>
                    <button type="button" class="ctx-item" :disabled="atHome || scanning || picking"
                        @click="onCtxClearNav">
                        <n-icon :size="16" :component="CloseOutline" />
                        <span class="ctx-label">清空导航历史</span>
                    </button>
                </template>
            </div>
        </PointMenu>
        <!-- 「加入其他收藏夹…」选单：右键菜单的第二级，原地展开在同一坐标（同 submenu 手势） -->
        <PointMenu :show="plPicker.visible" :x="plPicker.x" :y="plPicker.y" variant="picker"
            @close="plPicker.visible = false">
            <PlaylistPicker v-if="plPicker.card" :card="plPicker.card" :item-key="plPicker.key" @added="onPickerAdded"
                @failed="onPickerFailed" @close="plPicker.visible = false" />
        </PointMenu>
        <!-- 详情浮层：**单击卡片 = 看详情**（2026-11-28）。有资料才进这里，没资料仍直接看图。
             封面是里的一项，点它/点"看大图"仍然进下面那层放大预览（大图能力原样保留）。 -->
        <WorkDetailOverlay :show="detailOpen" :suspended="previewOpen" :src="previewSrc"
            :name="previewFile?.name ?? ''" :index="previewIndex" :total="previewTotal" :zoom="zoomScale"
            :work="previewWork" :loading="detailLoading" :bursting="bursting"
            :burst-chain="burstChain" :burst-dir="burstDir" :step-seq="stepSeq"
            :keys-paused="keysPaused"
            @close="closeDetail" @prev="stepPreview(-1, $event)" @next="stepPreview(1, $event)" @locate-grid="closeDetail"
            @zoom="onPreviewZoom" v-bind="metaPanelHandlers"
            @edit-actors="openActorEditor" @edit-meta="metaEditor = true" />
        <!-- 放大预览：自绘浮层（2026-11-27 Stage 4）。纯图片保持原样；已入库作品多一栏资料。 -->
        <WorkPreviewOverlay :show="previewOpen" :src="previewSrc" :name="previewFile?.name ?? ''"
            :index="previewIndex" :total="previewTotal" :zoom="zoomScale" :work="previewWork"
            :loading="detailLoading" :bursting="bursting"
            :burst-chain="burstChain" :burst-dir="burstDir" :step-seq="stepSeq"
            :keys-paused="keysPaused"
            @close="closePreview" @prev="stepPreview(-1, $event)" @next="stepPreview(1, $event)" @locate-grid="locateInGrid"
            @zoom="onPreviewZoom" v-bind="metaPanelHandlers"
            @edit-actors="openActorEditor" @edit-meta="metaEditor = true" />
        <!-- 清单 / 缓存 / 站点规则 2026-10-21 起是**独立页**（左轨切换），不再挂在这里。
             ⚠️ 别再往这个文件里塞页级弹窗 —— 判据见 docs/DESIGN-BILIBILI-2026-10-21.md： -->
        <AssistantCoverModal ref="assistantModal" @refresh="refreshAfterApply" />
        <AssistantAvatarModal v-model:show="showAvatarModal" :current-path="currentPath" @applied="refreshAfterApply" />
        <!-- 作品·演员/资料编辑弹窗（入口：资料卡 hover 才现的 ＋ / 铅笔）。只改库，零读盘。 -->
        <WorkEditModals :actor-editor="actorEditor" :meta-editor="metaEditor" :work="previewWork"
            :from-path="previewPath" @update:meta-editor="metaEditor = $event" @saved="reloadPreviewDetail" />
        <n-modal v-model:show="renameModal.visible" preset="card"
            :title="renameModal.kind === 'bundle' ? '重命名合体目录' : renameModal.kind === 'folder' ? '重命名文件夹' : '重命名文件'"
            :bordered="false" style="width: 400px" @keydown.stop>
            <div class="ff-rename-body">
                <n-input ref="renameInputRef" v-model:value="renameModal.draft" placeholder="输入新名称"
                    :input-props="{ 'aria-label': '新名称' }"
                    :disabled="renameModal.saving" clearable @keydown.enter.prevent="submitRename" />
                <n-checkbox v-if="renameModal.kind === 'bundle'" v-model:checked="renameModal.syncInner"
                    :disabled="renameModal.saving">
                    同步重命名内部匹配文件（封面与视频）
                </n-checkbox>
                <div v-if="renameModal.extHint" class="ff-rename-hint">{{ renameModal.extHint }}</div>
            </div>
            <template #footer>
                <div class="ff-rename-footer">
                    <n-button size="small" :disabled="renameModal.saving" @click="renameModal.visible = false">取消</n-button>
                    <n-button size="small" type="primary" :loading="renameModal.saving"
                        :disabled="!renameModal.draft.trim()" @click="submitRename">确定</n-button>
                </div>
            </template>
        </n-modal>
    </div>
</template>

<script setup lang="ts">
import { formatBytes, ancestorsOf, isGridKeyBlocked, ANCHOR_PREFIX } from '@/utils';
import type { PathCrumb } from '@/utils';
import type { Component } from 'vue';
import { apiUrl } from '@/utils/request';
import { fetchAnchorOf, isFolderCached, resolveAnchor as resolveAnchorApi, unCacheFolder } from '@/api/browse';
import { searchAll } from '@/api/history';
import { renameItem } from '@/api/system';
import { useContextMenu } from './useContextMenu';
import { useFileListPopover } from './useFileListPopover';
import { useScanFlow, type ScanMode } from './useScanFlow';
import { usePickMode } from './usePickMode';
import { useSearchSlot } from './useSearchSlot';
import { useScreenData } from './useScreenData';
import { useUncachedSession, sessionFolderKey } from './useUncachedSession';
import { normalizeSessionFolderPath } from './sessionPath';
import { filterByName } from './filterByName';
import { compareFileName } from './fileNameSort';
import SortMenu from './SortMenu.vue';
import type { SortMode } from './SortMenu.vue';
import { displaySrcOf, fileNameOf, fullPathOf, isReadOnlyPath, keyOf, previewUrlOf, thumbUrl } from './file-meta';
import { buildMemberMap, playlistIndex, refreshIndex } from './playlist';
import type { CardSnapshot } from '../../../shared/contracts';
import folderIcon from '@/assets/fileTypeIcon/folder.svg';
import useNotify from '@/hooks/useNotify';
import useMenuCursor from '@/hooks/useMenuCursor';
import useConfirm from '@/hooks/useConfirm';
import PointMenu from '@/components/PointMenu/index.vue';
import Banner from '@/components/Overlay/Banner.vue';
import EmptyState from '@/components/EmptyState.vue';
import FolderPng from '@/assets/folder.png';
import { usePreview } from './usePreview';
import WorkPreviewOverlay from '@/components/WorkPreview/WorkPreviewOverlay.vue';
import WorkDetailOverlay from '@/components/WorkPreview/WorkDetailOverlay.vue';
import WorkEditModals from '@/components/WorkPreview/WorkEditModals.vue';
import { locateInFiles } from '@/components/WorkPreview/locationTarget';
import { useWorkDetailSession } from '@/components/WorkPreview/useWorkDetailSession';
import { serializeLibraryFilter } from '@/views/Library/filterState';
import { fetchWorkByPath } from '@/api/library';
import type { WorkDetailRow } from '@/api/library';
import VirtualGrid from '@/components/VirtualGrid.vue';
import type { VirtualGridExpose, VirtualRangePayload } from '@/utils/virtualGrid';
import { clearThumbPrefetch, clearThumbReveal, handleThumbError, handleThumbLoad, mountThumbImg, prefetchPayloadThumbs } from '@/utils/thumbPipeline';
import { useVirtualGridCursor } from '@/hooks/useVirtualGridCursor';
import GridDensityMenu from './GridDensityMenu.vue';
import DotField from '@/components/DotField/DotField.vue';
import GalaxyLoadingBar from '@/components/GalaxyLoadingBar/index.vue';
// 右键菜单 / 面包屑过渡的全局样式（DOM 被 teleport 或由 naive 渲染，scoped 够不到）。
// ⚠️ 预览层的样式**不再**在这里：2026-11-27 起预览是自绘浮层（WorkPreviewOverlay.vue），
//    它 teleport 出去但仍是本仓组件 ⇒ `<style scoped>` 直接生效，不需要全局 css。
import './ctx-menu.css';
import './crumb-motion.css';
import { colsOf, loadDensity, saveDensity } from './density';
import type { Density } from './density';
import { buildCrumbLayout } from './crumbRows';
import { useNavStack } from './useNavStack';
import type { NavEntry } from './useNavStack';
import { HOME_PATH, homeEntry } from './useNavStack';
import { dissolveGrid, fadeOutGrid } from './gridDissolve';
import { decideOpen, isDirCard, isMultiFileCard, playableVideosOf } from './openDecision';
import { SearchOutline, RefreshOutline, SyncOutline, CloseOutline, CopyOutline, StarOutline, ChevronForwardOutline, LinkOutline, FolderOutline, FolderOpenOutline, LocateOutline, CloudDownloadOutline, ImageOutline, PersonOutline, SettingsOutline, ImagesOutline, VideocamOutline, MusicalNotesOutline, DocumentOutline, HomeOutline, CreateOutline } from '@vicons/ionicons5';
import { MoreVertical28Filled } from '@/components/icons/fluent';
import { FlatCards24 } from '@/components/icons/grid';
import { playSfx } from '@/utils/sfx';
import { RENDER_VIDEO_EXT_RE } from '@/utils/videoExt';
import { menuIcon } from '@/utils/dropdown';
import { NButton, NCheckbox, NInput, NIcon, NImage, NTag, NSpin, NDropdown, NModal } from 'naive-ui';
import FolderSelector from '@/components/FolderSelector/index.vue';
import ScanGlow from './ScanGlow.vue';
import AssistantCoverModal from './AssistantCoverModal.vue';
import AssistantAvatarModal from './AssistantAvatarModal.vue';
import PlaylistPicker from './PlaylistPicker.vue';
import HomeDisks from './HomeDisks.vue';
import { useHomeDisks } from './useHomeDisks';
import { consumeTarget } from './target';
import { onBeforeRouteLeave, useRouter } from 'vue-router';
import { useGlobalHistory, type HistoryRouteKey, type HistoryTarget, type LibraryHistoryPayload } from '@/views/Shell/useGlobalHistory';
import { useShellHeader, SHELL_HEADER_SLOTS } from '@/views/Shell/useShellHeader';
import { RAIL_PATHS, RAIL_TITLES } from '@/views/Shell/nav';
import { ipcRenderer } from 'electron';
import { computed, h, nextTick, onActivated, onDeactivated, onMounted, onUnmounted, ref, watch } from 'vue';
import type { GlobalSearchSort, LibraryFilterState, OpenMode, SortOrder, WiredFileInfo, WorkLocationRow } from '../../../shared/contracts';
/**
 * 预览层已改为**自绘浮层**（`WorkPreviewOverlay.vue`），不再需要 naive 的 `imageContext`
 * 注入通道 —— 那条深导入（`naive-ui/es/image/src/interface.mjs`）随 2026-11-27 Stage 4 一起删掉。
 */

// 视频判据统一从 `@/utils/videoExt` 取（渲染层那一份，名单以 `electron/server/videoExt.ts` 为准）。
// 不要在本文件再写第二份名单。

/**
 * 清单详情屏的路径前缀（2026-10-21 收藏分类）。与 `#`（只读锚点）同族：
 * 都不是磁盘上的真实路径。身份信息在 `NavEntry.pl` 上，path 只作寻址与面包屑显示。
 */
const PL_PREFIX = '@pl:';

// ── 预览层（上一条/下一条 + 定位 + 渐进清晰 + 资料栏）──────────────────────
// ⚠️ 调用点必须在下面 `fileList` / `picking` / `imageBox` 三个声明之后 —— 依赖没准备好就
//    传进去，composable 拿到的是空壳。真正的声明位置见文件下方「预览域接线」处。

const dir = ref('');
/** 本页是不是在前台（KeepAlive 缓存后仍挂着 window 监听，键盘必须靠它收口） */
const pageActive = ref(true);
const router = useRouter();
const globalHistory = useGlobalHistory();
const { isOwner, registerHeader } = useShellHeader();
const isHeaderOwner = isOwner('files');
let lastScrollY = 0;
const onImageBoxScroll = (scrollTop: number) => {
    if (!pageActive.value) return;
    lastScrollY = scrollTop;
};
const assistantModal = ref<typeof AssistantCoverModal | null>(null)
const showAvatarModal = ref(false);
/**
 * 「这个封面下有哪几个文件」弹层 —— 状态 / 定位 / 键盘都在 useFileListPopover 里。
 * ⚠️ openFile 反过来要读 popover.cover 算父目录，所以用闭包传它：
 *    此刻 openFile 还没声明，直接传值会当场 TDZ。
 */
const { popover, rows, fileCursor, fileListBox, openFileList, closeFileList, onFileListKeydown, hoverFile } =
    useFileListPopover({
        isMultiFileCard,
        openFile: (name) => { void openFile(name); },
    });

/**
 * 顶栏搜索槽（过滤词 / 展开态 / 聚焦时机）—— 见 useSearchSlot.ts。
 * ⚠️ 不变量：收起 ⇒ 一定没有过滤词（否则网格会"莫名少一半"）。
 */
const { searchText, searchOpen, searchSlot, searchInput, openSearch, onSearchFocus, onSearchBlur, blurSearch } =
    useSearchSlot();

/** 与输入框 clearable 走同一条状态改动（v-model 写 `searchText`）；全局搜索与本地过滤由现有 watch 收尾 */
const clearSearch = () => {
    searchText.value = '';
};

const fileGridRef = ref<VirtualGridExpose | null>(null);
const imageBox = computed<HTMLElement | null>(() => fileGridRef.value?.getHostEl() ?? null);
const gridItemKey = (item: WiredFileInfo) => `${item.dir}/${item.name}`;

/** 光标 key → 索引的反查表。
 *  `useVirtualGridCursor` 的 resolveCursorIndex 在每次方向键、每次数据刷新都会被调用；
 *  不给这张表就退化成 `findIndex` 线性扫描，而且 keyOf 每次还要现拼 `${dir}/${name}` 字符串 ——
 *  列表上千条时这套开销直接压在滚动动画帧里，是文件视图"时不时卡一下"的来源之一。
 *  片库早就用 map 反查了，这里补齐同一套。 */
const fileIndexByKey = computed(() => {
    const map = new Map<string, number>();
    const list = fileList.value;
    for (let i = 0; i < list.length; i++) {
        const item = list[i];
        if (item) map.set(keyOf(item), i);
    }
    return map;
});
const hasBottomBar = computed(() => (!glow.value && scanning.value) || picking.value);
const calcFileRowHeight = ({ colWidth }: { colWidth: number }) => {
    const coverH = colWidth > 0 ? (colWidth * 2) / 3 : 160;
    const chromeH = density.value === 'tight' ? 44 : 52;
    return Math.round(coverH + chromeH);
};
const folderSelector = ref<typeof FolderSelector | null>(null);
const dataSource = ref<WiredFileInfo[]>([]);
const globalSearchScope = ref(false);
const globalSearchTruncated = ref(false);
const isSearchComposing = ref(false);
let globalSearchSeq = 0;
let globalSearchTimer: number | null = null;
let savedFolderData: WiredFileInfo[] | null = null;
let savedFolderPath = '';

const clearGlobalSearchTimer = () => {
    if (globalSearchTimer !== null) {
        window.clearTimeout(globalSearchTimer);
        globalSearchTimer = null;
    }
};

/**
 * 过滤视图。**派生**出来，不给任何人写权限。
 *
 * 原来 `fileList` 是个 ref，由两处分别写：`fetchFolder`（异步，写整份数据）和
 * `handleFilter`（同步，写过滤结果）。导航时的顺序是"先 handleFilter 再等响应"，
 * 响应回来 `fileList = data` 会把过滤结果冲掉 —— 搜索框里还留着词，列表已经变成全部了。
 * 改成 computed 之后它没有任何写入口，这类时序 bug 在结构上就不可能存在。
 *
 * 跨盘全局搜索模式下服务端已完成关键词匹配（含 `item.files[].name`），不再二次过滤。
 */
const sortMode = ref<SortMode>('default');

const toSearchSortParams = (mode: SortMode): { sort: GlobalSearchSort; order: SortOrder } => {
    switch (mode) {
        case 'name-asc': return { sort: 'name', order: 'asc' };
        case 'name-desc': return { sort: 'name', order: 'desc' };
        case 'size-desc': return { sort: 'size', order: 'desc' };
        case 'size-asc': return { sort: 'size', order: 'asc' };
        case 'disk-asc': return { sort: 'disk', order: 'asc' };
        case 'disk-desc': return { sort: 'disk', order: 'desc' };
        default: return { sort: 'relevance', order: 'asc' };
    }
};

const fileList = computed(() => {
    if (inGlobalSearch.value) return dataSource.value;
    const base = filterByName(dataSource.value, searchText.value);
    if (sortMode.value === 'default') return base;
    const list = [...base];
    switch (sortMode.value) {
        case 'name-asc':
            return list.sort((a, b) => compareFileName(a.name, b.name));
        case 'name-desc':
            return list.sort((a, b) => compareFileName(b.name, a.name));
        case 'size-desc':
            return list.sort((a, b) => ((b.size || 0) - (a.size || 0)) || compareFileName(a.name, b.name));
        case 'size-asc':
            return list.sort((a, b) => ((a.size || 0) - (b.size || 0)) || compareFileName(a.name, b.name));
        default:
            return base;
    }
});
/**
 * 本页在历史条目里的那四样状态 —— **唯一一份**。
 *
 * 导航快照（`useNavStack` 的 deps）与跨页传送的 payload（`currentFileHistoryTarget`）
 * 都从这里取。各拼一份的下场是字段漂移：先前 `flat` 只写进了快照，传送那份一直带着
 * "进入这一屏时"的旧值，跨页回来就把平铺丢了。
 *
 * ⚠️ 传**函数**：`scrollY` 要读容器 DOM，且本行位置比 `cursorKey` / `isFlatView`
 * 的声明更靠前 —— 传值会当场 TDZ。它在"离开某一屏那一刻"才求值。
 */
const navSnapshot = () => ({
    scrollY: imageBox.value?.scrollTop ?? lastScrollY,
    searchText: searchText.value,
    cursorKey: cursorKey.value,
    flat: isFlatView.value,
});

/**
 * 导航的**唯一状态**：历史（去过哪些屏）+ 游标。模型在 `useNavStack.ts`，本页只消费。
 * 为什么不留 `name`：面包屑的文字由 `ancestorsOf(currentPath)` 给（见 utils），
 * 一份数据只留一个来源。
 */
const nav = useNavStack({ history: globalHistory, snapshot: navSnapshot });
/**
 * 当前这一屏的路径 —— 「位置」的一切都从它派生。
 * 因为它就是路径本身，所以**不可能**和界面显示的位置不一致（不存状态 ⇒ 不会不一致）。
 */
const currentPath = computed(() => nav.current.value?.path ?? '');
/**
 * 现在是不是停在**首页**（空白区盘列表）。
 *
 * 首页是导航栈里**常驻的第 0 条**（`HOME_PATH` 哨兵，见 `useNavStack.ts` 那段）——
 * 所以"没有当前屏"这件事在 2026-11-11 之后**不存在了**：从冷启动那一刻起栈里就有一条。
 * ⚠️ 判据一律用 `atHome`，**不要**再写 `!hasAny`：`hasAny` 现在恒为真（首页占着第 0 条），
 *    拿它当"有没有当前屏"用会静默失灵（刷新/扫描/面包屑全都以为自己在某一屏上）。
 */
const atHome = computed(() => currentPath.value === HOME_PATH);

/**
 * 保证首页那一屏在栈里（冷启动 / 清空导航之后）。
 * ⚠️ 幂等：已经有栈就不动 —— 它只在"栈是空的"这一刻补一条，不参与任何导航。
 */
const ensureHome = () => {
    const cur = globalHistory.currentOf('files');
    if (cur?.kind === 'files') return;
    /**
     * Shell 用左轨把本页挂上轨道时只能塞一个通用的 `kind:'route'` 占位节点（它不知道
     * `NavEntry` 的形状）。占位节点在轨道上 ⇒ `hasAny` 为真、`nav.current` 却是 undefined
     * ⇒ `currentPath` 为空串、`atHome` 为假 ⇒ **屏幕上什么都没有**（白屏），
     * 而且第一次后退会被 `flushPendingRestore` 的 kind 校验吞掉。
     * ⇒ 判据不能是"有没有节点"，只能是"当前节点是不是本页 kind"。
     */
    const entry = homeEntry();
    if (cur) globalHistory.adoptCurrent('files', { kind: 'files', payload: entry });
    else nav.push(entry);
};
/**
 * **setup 期就补**，不进 `onMounted`。
 * `onMounted` 在首帧之后才跑 ⇒ 那一帧栈是空的、`atHome` 为假 ⇒ 首页不渲染，
 * 屏幕上先闪一下真正的空白再长出盘卡片。`push` 不碰 DOM（`snapshot()` 因"没有当前屏"不会被执行），
 * 所以在 setup 里做是安全的。
 */
ensureHome();
/**
 * 「此电脑」= 面包屑的**根之上**（2026-11-14 业主裁决：与资源管理器同形制）。
 *
 * 它恒为第一段：首页时它就是**当前位置**（`.crumb-current`，不可点）；
 * 非首页时点它回磁盘首页（盘列表）。
 *
 * ⚠️ 紧跟其后的**盘符根仍然不可点**（`kind === 'root'` ⇒ `onCrumbClick` 早退）——
 *    它不是"去处"：点它会打开盘根，而盘根通常没被缓存过 ⇒ 真读一次盘。
 *    业主原话："真正的根不可点，装饰用"。
 */
const HOME_CRUMB: PathCrumb = { name: '此电脑', path: HOME_PATH, kind: 'root' };

/** 面包屑：从起点到当前的完整链。**纯推导** ⇒ 跳转后自动正确，不需要任何同步代码。 */
const crumbs = computed(() => {
    // 首页：一条真实路径都没有 —— `ancestorsOf('@home')` 会把它当成 UNC 拆出一段假的根段
    // （名就叫 `@home`）。⇒ 首页的链就只有「此电脑」这一段。
    if (atHome.value) return [HOME_CRUMB];
    // 清单屏：面包屑是「此电脑 / 收藏 / 名称」，不是磁盘路径 —— ancestorsOf 会把
    // `@pl:` 当 UNC 拆成物理上不存在的层级。「收藏」段不可点（点它开货架，见 onCrumbClick）。
    const top = nav.current.value;
    if (top?.pl) {
        return [
            HOME_CRUMB,
            { name: '收藏', path: '', kind: 'root' as const },
            { name: top.pl.name, path: top.path, kind: 'dir' as const },
        ];
    }
    const rawCrumbs = ancestorsOf(currentPath.value);
    if (rawCrumbs.length && rawCrumbs[0].kind === 'root') {
        const root = rawCrumbs[0];
        if (root.path.startsWith(ANCHOR_PREFIX)) {
            const serial = root.path.slice(ANCHOR_PREFIX.length).toUpperCase();
            const hit = homeDisks.value.find(d => d.serial.toUpperCase() === serial);
            if (hit?.label) {
                rawCrumbs[0] = { ...root, name: `离线 · ${hit.label}` };
            }
        } else {
            const m = /^([A-Za-z]):/.exec(root.path);
            if (m) {
                const drive = m[1].toUpperCase();
                const hit = homeDisks.value.find(d => d.online && d.drive.toUpperCase() === drive);
                if (hit?.label) {
                    rawCrumbs[0] = { ...root, name: `${hit.label} (${drive}:)` };
                }
            }
        }
    }
    return [HOME_CRUMB, ...rawCrumbs];
});
/**
 * 平铺视图（Flat 模式）：**从当前这一层向下**摊开所有作品，跳过中间的女优/分类目录。
 *
 * ⚠️ 2026-11-10 放开限制（业主：原来"只许盘根开"很难用）：任意层级都能开。
 * 服务端 `findSubtreeLeafItems` 本来就是"从传入路径向下合并**已缓存**的子树叶子"，
 * 纯内存零读盘 ⇒ 原来那道 `isCacheRoot` 闸门只是限制，不是保护，已连同 `/isCacheRoot`
 * 整个端点一起删掉（前提消失的死代码不留）。
 * ⚠️ 平铺只摊**缓存里已经有的**：没扫过的深层会是空的 —— 那是缓存态，不是 bug。
 */
const isFlatView = ref(false);
/** 除清单屏外（清单不是目录，没有"向下"这回事）都允许切平铺；有没有路径也算判据
 * ⚠️ 首页（`@home`）也排除：那个哨兵串是**真值**，`!!currentPath` 拦不住它，
 *    于是平铺按钮会在首页亮着、点下去把一张空盘列表"摊开"。
 */
const canToggleFlat = computed(() => !playlistLevel.value && !!currentPath.value && !atHome.value);
/**
 * 面包屑渲染布局（head + tail）。
 * ⚠️ 2026-11-10 起**不按段数折叠**（原 max=4 是"槽只占半条顶栏"时代的过期常量），
 *    放不下由 CSS 逐段省略（`crumbRows.ts` 的 fold 形参仍在，这里不传）。
 * ⚠️ 不能用 `v-if/v-else` 两棵树：跨阈值时整棵销毁重建 ⇒ 整排地址重渲染。
 */
const crumbLayout = computed(() => buildCrumbLayout(crumbs.value));
/**
 * 离场那一格：在 `before-leave` 抄一份几何、用 absolute 钉回原位，再交给 CSS 淡出。
 * ⚠️ 必须脱离文档流（留着占位整排一动不动、结束时一帧塌回去）。
 * ⚠️ 必须位置钉死（flex 里绝对定位子项的静态位置会瞬移到内容区最左边）。
 * ⚠️ 用 absolute 不用 fixed（fixed 坐标系会被祖先 transform/filter 改写）；
 *    必须显式 `box-sizing: border-box`（项目无全局 reset，抄来的 width 是 border-box）。
 */
const pinLeaving = (el: Element) => {
    if (!(el instanceof HTMLElement)) return;
    const zone = el.parentElement;
    if (!zone) return;
    const r = el.getBoundingClientRect();
    const z = zone.getBoundingClientRect();
    /* ⚠️ 2026-11-08：槽有了 1px 边框之后，两个 rect 的**原点不是同一个**——
       绝对定位的坐标系是**padding box**（边框之内），而 `getBoundingClientRect()`
       给的是 border box（边框之外）⇒ 不减这一下，幽灵会整体偏 1px 右 + 1px 下，
       在一段淡出里就是"刚离开就抖了一下"。 */
    const bs = getComputedStyle(zone);
    const bx = parseFloat(bs.borderLeftWidth) || 0;
    const by = parseFloat(bs.borderTopWidth) || 0;
    const s = el.style;
    s.boxSizing = 'border-box';
    s.position = 'absolute';
    s.left = `${r.left - z.left - bx}px`;
    s.top = `${r.top - z.top - by}px`;
    s.width = `${r.width}px`;
    s.height = `${r.height}px`;
    s.margin = '0';
    /* 摘掉角标：新的当前段正在原地淡入一个同款角标，不摘的话会并排出现两个红胶囊
       （探针截图 `shot-leave-90ms.png` 第一版就是这样：`videos 35 35`）。
       ⚠️ 不用 CSS 去盖：`.crumb-current[data-count]::after` 在 **scoped** 块里，
       编译后多挂一个 `[data-v-*]` 属性选择器 ⇒ 非 scoped 块里怎么写都打不过它
       （除非上 `!important`）。摘属性是零特异性纠纷的写法。 */
    el.removeAttribute('data-count');
};
/**
 * 面包屑**当前段**上的条目数角标。
 *
 * 量的是什么与原来挂在工具条上的那个 `n-badge` **逐字相同**（`fileList.length`）——
 * 本次只换位置。返回 `null` 时绑定不渲染该属性，CSS 那边也就不会画角标
 * （等价于原来的 `v-if="fileList.length"`；用属性有没有来选择，就不用再判一次大小）。
 */
const crumbCount = computed(() => fileList.value.length || null);
const loading = ref(false);
/**
 * 正在双击打开的那一条（`keyOf` 的值）。空串 = 没在开。
 * 只在只读层置位——只有它有 API 调用；普通双击是纯 IPC，加了反而是噪声。
 * 存 key 不存 boolean：转的是被点那张卡片，且连点两张时各自转各自的。
 */
const opening = ref('');
/** 打开请求序号。只有「最新那次」有权清 `opening`（否则旧请求回来会关掉新请求的转圈）。 */
let openSeq = 0;
/**
 * 上一次取数失败的**分类**。空串 = 没失败。
 *
 * 为什么要分类：失败原来只有一个「打开失败」的 toast，而它会自己消失 ——
 * 用户对着一片空白，分不清是「盘被拔了」（他能自己解决：插回去）
 * 还是「读不到」（只能等）。分类来自服务端（`kind` → `ApiError.kind`），
 * **不是** match 错误文案，所以文案怎么改都不会让这里判别错。
 */
const failKind = ref('');

/**
 * 上一次取数是不是失败了。**由 `failKind` 派生** —— 两个各自赋值的变量迟早会不一致。
 *
 * 留着它只为了一件事：**别让空状态替失败背锅**。目录真的空、搜索没匹配到、请求失败，
 * 这三种情况在界面上本来长得一模一样（一片空白）。前两种该给文字提示，
 * 第三种已经有错误通知了（见 fetchFolder 的 catch），空白处再写一句"这个目录是空的"
 * 就是**在骗人**。所以失败时必须把它排除掉。
 */
const loadFailed = computed(() => failKind.value !== '');

/**
 * 首页（空白区）的盘列表数据 —— 取数与刷新时机都归本页管，组件只负责长相。
 * 见 `useHomeDisks.ts` 文件头：**零读盘**（`/getDisks` 不带 refresh，全部走内存聚合）。
 */
const { disks: homeDisks, ready: homeReady, hasCards: homeHasCards, reload: reloadHome } = useHomeDisks();

/**
 * 首页要不要**顶替内容网格**（2026-11-11）。
 *
 * 三个条件缺一不可：
 *  - `atHome`：当前这一屏就是首页（栈里常驻的第 0 条，不是"栈空"）；
 *  - 有可点的盘：一块有缓存的盘都没有时，首页是空的 —— 那就该让原来那句
 *    "还没选文件夹"的灰字出来，而不是给一张空白卡片区；
 *  - 没在搜索：首页没有内容可过滤，卡片和"没找到匹配的内容"同时出现等于自相矛盾。
 */
const showHome = computed(() => atHome.value && !searchText.value && homeHasCards.value);

/**
 * 空状态提示。`null` = 不显示。
 *
 * 顺序即优先级：搜索没匹配到排在最前 —— 那是用户自己敲了字、结果什么都没有，
 * 最容易以为程序坏了的情况。
 *
 * `folder` ⇒ 这一格**只放那张黄文件夹图**、不配一句话（左上角「选文件夹」按钮同一个资源）。
 * 只给"目录是空的"用 —— 空文件夹是一眼懂的视觉隐喻，再加一行字反而啰嗦。
 * `pickIcon` ⇒ 文案里"点左上角**那个**图标"的那个位置换成同一张图 ——
 * 让用户把句子里的指代和左上角按钮对上，比写"那个"清楚。
 * ⚠️ 其余几种**必须留纯文字**：搜索没命中、收藏夹空、平铺未扫到，光给个图标谁也猜不出是哪种空。
 * 搜索没命中额外给「清空搜索」动作（`clearSearch`），文案带真实范围（全盘 / 当前目录 / 当前清单）。
 */
const emptyView = computed<{ text?: string; folder?: boolean; pickIcon?: boolean; clearSearch?: boolean } | null>(() => {
    if (loading.value || loadFailed.value || fileList.value.length) return null;
    if (searchText.value) return { text: searchEmptyText.value, clearSearch: true };
    /**
     * "有没有进入浏览"要用**当下事实**（现在这一屏是不是首页），不能用 `dir`（那只是"曾经选过根"的快照）。
     * ⚠️ 这一条是自查 S-1 的回归防护：从缓存跳转**不再写 `dir`**，
     * 冷启动直接跳进一个空目录时，用 `dir` 判断会让提示不显示 —— 一片空白、什么都不说。
     *
     * ⚠️ 而"首页" ≠ "空目录"：那种情况当前**压根没有目录**，
     * 沿用下面那句"这个目录是空的"就是骗人（`loadFailed` 那条注释讲的是同一件事）。
     * 但它同样不该什么都不说 —— 2026-10-05 加了「清空」之后，这条路径是**用户主动点出来**的，
     * 落在纯空白页上会像是把程序点坏了 ⇒ 给"下一步做什么"。
     */
    if (atHome.value) {
        // 2026-11-11：首页盘列表接住了这一屏 —— 有盘的时候由卡片说话，这句话必须让位；
        // 首次响应没回来之前也不说（先闪一句"还没选文件夹"、再变出五张卡，是最廉价的那种动效）。
        if (!homeReady.value || homeHasCards.value) return null;
        return { text: '还没选文件夹 —— 点顶栏左侧那个图标选一个', pickIcon: true };
    }
    // 清单屏的空态说的是另一件事：不是"目录里没东西"，是"还没收录过"，
    // 且要告诉用户下一步做什么（照 emptyView 的既有原则：空态给动作，不给空白）。
    // 默认收藏与自建收藏夹的收录路径不同（一键「加入收藏」vs「加入其他收藏夹…」），按当前清单身份给对应词；
    // 索引尚未拿到 system 标记时走两边都不误导的中性说法。
    if (playlistLevel.value) {
        if (currentPlaylistIsSystem.value === true) {
            return { text: '收藏还是空的 —— 在网格里右键卡片「加入收藏」即可收录' };
        }
        if (currentPlaylistIsSystem.value === false) {
            return { text: '这个收藏夹还是空的 —— 在网格里右键卡片「加入其他收藏夹…」即可收录' };
        }
        return { text: '这里还是空的 —— 在网格里右键卡片「加入收藏」或「加入其他收藏夹…」即可收录' };
    }
    // 平铺摊的是**缓存里已有的**子树（纯内存、零读盘）⇒ 深层没扫过时"空"是缓存态，
    // 不是"这个目录空"。不说清就成了"程序把东西弄丢了"，所以要给下一步动作。
    if (isFlatView.value) return { text: '这一层下面还没扫到作品（平铺只摊缓存里已有的）' };
    return { folder: true };
});

/**
 * 当前这一层是不是**只读层**（盘不在，看的是缓存）。
 *
 * 判据只是路径前缀 `#` —— 那是服务端给离线盘的「只读锚点」（`#序列号/盘内路径`，
 * 见 `electron/server/index.ts` 的 ANCHOR_PREFIX）。为什么不额外传一个状态字段：
 * 导航栈里流动的只有 `path` 这一个字符串（面包屑、双击下钻、返回全靠它），
 * 锚点自带这个信息 —— 两边就不会出现"状态说在线、地址却是锚点"这种不一致。
 * 渲染层不解析锚点内容，只认这一个前缀。
 */
/** 只看栈顶那一层：用户眼下看到的这屏是不是只读的 */
const readOnlyLevel = computed(() => isReadOnlyPath(currentPath.value));

/**
 * 当前这一屏是不是**清单详情屏**（2026-10-21 收藏分类）。
 *
 * 与 `readOnlyLevel` 并列的另一种"静态屏"：没有盘可重读、没有缓存可重取
 * ⇒ 刷新/重读/补封面那一族动作全部禁用（同只读层的处理）。
 * 判据看 `NavEntry.pl`（导航栈里的显式标记）而不是解析 path 前缀 ——
 * 栈里流动的只有 path 一个字符串，清单屏的身份跟着 entry 走，两边不会不一致。
 */
const playlistLevel = computed(() => !!nav.current.value?.pl);

/**
 * 当前清单屏是默认「收藏」(`true`)、自建收藏夹(`false`)，还是索引里还查不到(`null`)。
 * 文案只按这个事实分支；查不到就退回中性措辞，不猜。
 */
const currentPlaylistIsSystem = computed<boolean | null>(() => {
    const id = nav.current.value?.pl?.id;
    if (!id) return null;
    const found = playlistIndex().playlists.find(p => p.id === id);
    return found ? !!found.system : null;
});

/** 清单屏右键的移除项：随当前清单是默认收藏还是自建收藏夹显示对应词 */
const removeFromPlaylistLabel = computed(() => {
    if (currentPlaylistIsSystem.value === true) return '从收藏移除';
    if (currentPlaylistIsSystem.value === false) return '从收藏夹移除';
    return '从当前列表移除';
});

/**
 * 是否处于跨盘全局搜索模式：
 * - 首页（此电脑）输入任意非空词即进入；
 * - 普通目录内需同时开启「全盘」范围开关且输入非空词。
 */
const inGlobalSearch = computed(() => {
    if (!searchText.value.trim()) return false;
    if (atHome.value) return true;
    return !playlistLevel.value && globalSearchScope.value;
});

/** 搜索没命中时的范围文案：跟 `inGlobalSearch` 与当前清单身份走，不写错范围 */
const searchEmptyText = computed(() => {
    if (inGlobalSearch.value) return '全盘搜索没找到匹配的内容';
    if (playlistLevel.value) {
        if (currentPlaylistIsSystem.value === true) return '收藏里没找到匹配的内容';
        if (currentPlaylistIsSystem.value === false) return '这个收藏夹里没找到匹配的内容';
        return '当前列表里没找到匹配的内容';
    }
    return '当前目录里没找到匹配的内容';
});

const runGlobalSearch = async (q: string, silent = false) => {
    const seq = ++globalSearchSeq;
    if (!silent) loading.value = true;
    failKind.value = '';
    try {
        const { sort, order } = toSearchSortParams(sortMode.value);
        const res = await searchAll({ q, limit: 200, sort, order });
        if (seq !== globalSearchSeq || !inGlobalSearch.value) return;
        globalSearchTruncated.value = !!res?.truncated;
        dataSource.value = Array.isArray(res?.items) ? res.items : [];
        resetGridScrollTop();
    } catch (err) {
        if (seq !== globalSearchSeq) return;
        notify('error', '全局搜索失败', String(err));
    } finally {
        if (seq === globalSearchSeq) loading.value = false;
    }
};

watch(sortMode, () => {
    if (inGlobalSearch.value) {
        const q = searchText.value.trim();
        if (q) void runGlobalSearch(q, true);
        return;
    }
    resetGridScrollTop();
});

watch(inGlobalSearch, (v) => {
    if (!v && sortMode.value.startsWith('disk')) {
        sortMode.value = 'default';
    }
});

const scheduleGlobalSearch = () => {
    clearGlobalSearchTimer();
    const q = searchText.value.trim();
    if (!q || !inGlobalSearch.value || isSearchComposing.value) return;
    globalSearchTimer = window.setTimeout(() => {
        globalSearchTimer = null;
        if (!inGlobalSearch.value || isSearchComposing.value) return;
        const latestQ = searchText.value.trim();
        if (latestQ) void runGlobalSearch(latestQ);
    }, 250);
};

const onSearchCompositionStart = () => {
    isSearchComposing.value = true;
};

const onSearchCompositionEnd = () => {
    isSearchComposing.value = false;
    if (inGlobalSearch.value) scheduleGlobalSearch();
};

const toggleGlobalSearchScope = () => {
    globalSearchScope.value = !globalSearchScope.value;
};

const resetGlobalSearchState = (restoreFolder = false) => {
    clearGlobalSearchTimer();
    ++globalSearchSeq;
    globalSearchTruncated.value = false;
    if (restoreFolder && savedFolderData !== null && savedFolderPath === currentPath.value) {
        dataSource.value = savedFolderData;
    }
    savedFolderData = null;
    savedFolderPath = '';
};

const resetGridScrollTop = () => {
    fileGridRef.value?.scrollTo(0);
    lastScrollY = 0;
};

let suppressSearchScrollReset = false;
watch(() => searchText.value, () => {
    if (suppressSearchScrollReset || inGlobalSearch.value) return;
    // 本地过滤同步归零：既避免误导用户停在末尾，也不覆盖 locateDir 随后的 nextTick 定位
    resetGridScrollTop();
}, { flush: 'sync' });

watch([inGlobalSearch, () => searchText.value], ([active, text], [prevActive]) => {
    const trimmed = text.trim();
    if (active) {
        if (!atHome.value && savedFolderData === null) {
            savedFolderData = dataSource.value;
            savedFolderPath = currentPath.value;
        }
        scheduleGlobalSearch();
        return;
    }
    // 离开全局搜索（清空词 / 切回「当前」）
    if (prevActive || savedFolderData !== null || (atHome.value && !trimmed)) {
        clearGlobalSearchTimer();
        ++globalSearchSeq;
        globalSearchTruncated.value = false;
        loading.value = false;
        if (atHome.value) {
            dataSource.value = [];
            savedFolderData = null;
            savedFolderPath = '';
            if (prevActive) resetGridScrollTop();
        } else if (savedFolderData !== null && savedFolderPath === currentPath.value) {
            dataSource.value = savedFolderData;
            savedFolderData = null;
            savedFolderPath = '';
            if (prevActive) resetGridScrollTop();
        }
    }
});

watch(searchOpen, (open) => {
    if (!open && globalSearchScope.value) {
        globalSearchScope.value = false;
    }
});

/**
 * 已收录进**任意**清单的卡片 key 集合 —— 网格左上角星标用。
 * 由收录索引（playlist.ts 的模块级单一状态源）派生：插拔盘时索引随
 * `ff-disks-changed` 刷新，星标自动跟着翻，不需要任何同步代码。
 */
const plMember = computed(() => buildMemberMap(playlistIndex().playlists));
const plMemberSeq = ref(0);
watch(plMember, () => { plMemberSeq.value += 1; });
const fileDataSeq = ref(0);
// 补图轮询每秒都会换 dataSource，但那不是换屏：不许借此重算网格版本（否则游标/滚动每秒被重同步）
watch(dataSource, (src) => { if (!isThumbPatch(src)) fileDataSeq.value += 1; });

const itemKeyCache = new WeakMap<WiredFileInfo, string>();
const itemKeyOf = (item: WiredFileInfo): string => {
    const hit = itemKeyCache.get(item);
    if (hit !== undefined) return hit;
    const key = keyOf(item);
    itemKeyCache.set(item, key);
    return key;
};

const playableVideoCountCache = new WeakMap<WiredFileInfo, number>();
const playableVideoCountOf = (item: WiredFileInfo): number => {
    const hit = playableVideoCountCache.get(item);
    if (hit !== undefined) return hit;
    const count = playableVideosOf(item.files).length;
    playableVideoCountCache.set(item, count);
    return count;
};

/**
 * 失败横幅；`text` 为空 = 不显示（返回空对象而不是 null，模板 v-if 收窄不了 computed 类型）。
 * 顺序 = 优先级：失败先说，只读说明在后；只读不是失败，别混成一件事。
 * ⚠️ 三句都要告诉用户下一步做什么，只说"失败了"等于没说。
 */
const banner = computed(() => {
    if (failKind.value === 'offline') {
        return { type: 'warning' as const, text: '移动硬盘不在（被拔出或还没就绪）—— 插好后按 F5 重读' };
    }
    if (failKind.value === 'unreadable') {
        return { type: 'error' as const, text: '这个文件夹读不到（可能被占用或权限不足）—— 稍后再试' };
    }
    if (failKind.value === 'notFound') {
        return { type: 'error' as const, text: '文件夹已在磁盘上被删除，已自动清理该缓存记录' };
    }
    // 只读层才会出现：当时没扫到过这一层。只读视图不会为了它去碰盘 —— 那是"只读"的定义
    if (failKind.value === 'notCached') {
        return { type: 'warning' as const, text: '这一层当时没缓存过 —— 只读视图不去读盘。插上盘按 F5 重新扫这一片' };
    }
    if (inGlobalSearch.value && globalSearchTruncated.value) {
        return { type: 'info' as const, text: '找到超过 200 条结果，仅显示前 200 条，请输入更精确的关键词' };
    }
    if (readOnlyLevel.value) {
        // ⚠️ 文案跟着 openFile 的修复一起改了：原来写"打不开原文件"，那是**修复前**的行为。
        // 现在只读层在盘插回来之后**可以直接双击打开原文件**（服务端会当场把锚点解析成实时路径），
        // 只有"列表变成实时的"才需要从「缓存记录」重开这一行。
        return { type: 'info' as const, text: '只读视图：这一层显示的是缓存内容（缩略图可用）。插上盘会自动切到实时；在那之前也可以直接双击打开原文件' };
    }
    return { type: 'default' as const, text: '' };
});

const notify = useNotify();
let syncCacheStateFromFetch: (path: string, mode: OpenMode, cached: boolean) => void = () => undefined;
/** 取数三个入口（目录 / 清单 / 统一出口）+ 请求序号 —— 见 useScreenData.ts */
const { fetchFolder, fetchPlaylistItems, loadScreen, revalidateFolderView, getFetchSeq, isThumbPatch } = useScreenData({
    notify, dataSource, loading, failKind, searchText,
    isFlatView,
    onCacheStateSync: (path, mode, cached) => syncCacheStateFromFetch(path, mode, cached),
    withSearchAdopt: (fn) => {
        suppressSearchScrollReset = true;
        try { fn(); } finally { suppressSearchScrollReset = false; }
    },
});
const currentMode = computed<OpenMode>(() => nav.current.value?.mode ?? 'cover');
const canShowUncachedPill = computed(() =>
    !atHome.value && !playlistLevel.value && !readOnlyLevel.value && !isFlatView.value,
);
const {
    currentFolderCached,
    promotingCache,
    promotedJustNow,
    showUncachedPill,
    hasSessionNoSave,
    markSessionNoSave,
    clearSessionNoSave,
    syncCacheStatus,
    applySyncedCacheState,
    promoteCurrentToCache,
} = useUncachedSession({
    pageActive,
    currentPath,
    currentMode,
    canWatchCurrent: canShowUncachedPill,
    canShowStatusPill: canShowUncachedPill,
    notify,
    onDirty: (path, mode) => {
        if (!scanning.value && !loading.value) {
            // 监听事件可能来自 work 子目录内文件的原地覆盖（目录 mtime 不变）⇒ 深核对不跳过子目录
            void revalidateFolderView(path, mode, { force: true, deep: true });
        }
    },
    onCacheChanged: (path, mode, cached) => {
        const cur = nav.current.value;
        if (cur && sessionFolderKey(cur.path, cur.mode) === sessionFolderKey(path, mode)) {
            nav.replaceCurrent({ noSave: !cached });
        }
    },
});
syncCacheStateFromFetch = (path, mode, cached) => {
    applySyncedCacheState(path, mode, cached);
    const cur = nav.current.value;
    if (cur && sessionFolderKey(cur.path, cur.mode) === sessionFolderKey(path, mode) && cur.noSave === cached) {
        nav.replaceCurrent({ noSave: !cached });
    }
};
const uncachedPillAria = computed(() => {
    if (promotingCache.value) return '正在缓存当前文件夹';
    if (promotedJustNow.value) return '已缓存当前文件夹';
    return '未缓存，点击写入缓存';
});
const uncachedPillTip = computed(() => {
    if (promotingCache.value) return { text: '正在将当前目录写入缓存…' };
    if (promotedJustNow.value) return { text: '已写入缓存，下次可直接秒开' };
    return { text: '当前仅临时打开（未写入缓存）· 点击写入缓存' };
});
const dialog = useConfirm();

/**
 * 文件大小 → 人类可读。
 *
 * 改成调用 `@/utils` 的 `formatBytes`（**一处实现**）：原来的实现只到 GB，
 * 而上限是它自己算出来的 `bytes / 1G % 1024` —— **取模**，1.83 TB 会显示成 `850.xxGB`、
 * 2 TB 直接变 `0.00GB`（静默说错数字）。`formatBytes` 支持到 PB，并且 0 显示 `—` 而不是 `0`。
 * 函数名保留不变（不改调用点）。
 */
const getSizeRaw = (size: number | undefined) => formatBytes(size);
/**
 * 同上：`getSize` 在模板里每条目每次全量渲染被调**两次**（`:title` 与角标），
 * 而 `formatBytes` 要循环除 1024 + `toFixed`（字符串格式化）⇒ 5000 条 = 1 万次。
 * 按字节数缓存结果；文件大小重复度不低（同一批转码/同一批截图），命中率可观。
 */
const onFileVisibleRange = (payload: VirtualRangePayload) => {
    prefetchPayloadThumbs('file-finder', payload, (idx) => {
        const it = fileList.value[idx];
        return it?.thumb ? thumbUrl(it.thumb) : undefined;
    });
    refreshCursorMark();
};

const sizeTextCache = new Map<number, string>();
const getSize = (size: number | undefined) => {
    if (!size || size <= 0) return getSizeRaw(size);         // '—' 那条不占缓存
    const hit = sizeTextCache.get(size);
    if (hit) return hit;
    const text = getSizeRaw(size);
    if (sizeTextCache.size > 2048) sizeTextCache.clear();
    sizeTextCache.set(size, text);
    return text;
};

/**
 * 多文件弹层的行图标 —— **线条图标**，与右键菜单同族。
 *
 * 为什么不用 `fiv-icon-*`（`fileTypeIcon/` 那套 svg）：它是 Windows 大图标的风格
 * （立体、高饱和、带底色），贴在 32px 的行里会变成一块紫方块，而全站其余地方
 * 要么是封面图、要么是 `n-icon` 线条 —— 两套语言撞在一起就是"和设计系统不一致"。
 * 这一层全是同一部片的文件，图标只回答"视频还是图片"，不承担装饰。
 *
 * ⚠️ 视频判据复用 `RENDER_VIDEO_EXT_RE`（`@/utils/videoExt`，与 `electron/server/videoExt.ts` 对齐），
 *    不要在这里再写一份视频名单。
 */
const IMAGE_EXT_RE = /\.(jpe?g|png|gif|webp|bmp|avif|heic|tiff?)$/i;
const AUDIO_EXT_RE = /\.(mp3|flac|wav|m4a|aac|ogg|opus|wma|ape)$/i;
const iconOf = (name: string) => {
    if (RENDER_VIDEO_EXT_RE.test(name)) return VideocamOutline;
    if (IMAGE_EXT_RE.test(name)) return ImageOutline;
    if (AUDIO_EXT_RE.test(name)) return MusicalNotesOutline;
    return DocumentOutline;
};


// ── 清单（收藏分类）· 界面接线 ──────────────────────────────────────────────
// 状态与 API 在 ./playlist.ts（模块级单一状态源，清单页 / 选单 / 星标共读）。
// 清单页本身在 `views/Playlists/index.vue`；这里只负责"点它 → 跳到那一页"。

/**
 * 清单屏的入口（页内）。左轨的「清单」进的是**清单总览页**（另一个路由），
 * 而这个函数进的是**某个清单的详情**（主网格里的一种屏）。
 */
const goPlaylists = () => { void router.push('/playlists'); };

/**
 * 网格条目 → 加入清单用的卡片快照。
 * thumb 取 `thumb || avatar`（同一文件的两个名字，目录卡只有 avatar）——
 * 服务端按自己的命名格式逆运算出指纹：`sig` 不在下发白名单里，前端不碰它。
 */
const snapshotOf = (item: WiredFileInfo): CardSnapshot => ({
    dir: item.dir,
    name: item.name,
    ext: item.ext,
    type: item.type,
    size: item.size,
    thumb: item.thumb,
    files: item.files,
});

/**
 * 重取当前屏 —— 走 `loadScreen` 唯一出口（清单屏原样重取，幂等）。
 * 右键菜单的「从收藏 / 从收藏夹移除」和扫描收尾都用它：**一份实现**，别各写一遍。
 */
const reloadCurrentScreen = () => {
    const cur = nav.current.value;
    if (cur) {
        loadScreen(cur);
        void syncCacheStatus(cur.path, cur.mode);
    }
};

const locateItemDir = (item: WiredFileInfo) => {
    if (item.cacheRelPath === undefined) return;
    const rel = item.cacheRelPath;
    let targetPath = '';
    if (item.dir.startsWith(ANCHOR_PREFIX)) {
        const rest = item.dir.slice(ANCHOR_PREFIX.length);
        const cut = rest.indexOf('/');
        const serial = cut === -1 ? rest : rest.slice(0, cut);
        targetPath = rel ? `${ANCHOR_PREFIX}${serial}/${rel}` : `${ANCHOR_PREFIX}${serial}`;
    } else {
        const m = item.dir.match(/^([A-Za-z]:)/);
        if (m) {
            const driveRoot = m[1];
            targetPath = rel ? `${driveRoot}/${rel}` : driveRoot;
        }
    }
    if (!targetPath) return;

    const norm = (p: string) => (p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    if (norm(currentPath.value) === norm(targetPath)) {
        globalSearchScope.value = false;
        resetGlobalSearchState(true);
        searchText.value = '';
    }
    openHistory(targetPath, keyOf(item));
};

const {
    ctxMenu, plPicker,
    onContextMenu, openCardMenuAt, onBlankContextMenu, openBlankMenuAt, closeCtxMenu,
    copyNameStem, copyPath, revealInFolder, locateDir,
    addToFavorite, openPlPicker, onPickerAdded, onPickerFailed,
    removeFromCurrentPlaylist,
} = useContextMenu({
    notify,
    keyOf,
    snapshotOf,
    fileNameOf,
    fullPathOf,
    // 清单屏才有 pl（NavEntry 派生），非清单屏返回空串 ⇒ 菜单里不出「移除」
    currentPlaylistId: () => nav.current.value?.pl?.id ?? '',
    reloadCurrent: reloadCurrentScreen,
    locateItemDir,
});

/**
 * 右键菜单的键盘光标与移动音效 —— 行为本体在 `hooks/useMenuCursor.ts`，三处手写菜单共用。
 * ⚠️ `flush: 'post'`：`reset()` 要在内容按当前 mode 渲染**之后**才能拿到第一行，
 *    用默认的 pre-flush 会量到上一份菜单的元素（甚至空列表）。
 */
const ctxMenuBox = ref<HTMLDivElement | null>(null);
const ctxCursor = useMenuCursor({ container: ctxMenuBox, onEscape: closeCtxMenu });
watch(
    () => ctxMenu.value.visible,
    (open) => {
        if (!open) return;
        ctxCursor.reset();
        // 焦点必须进容器，否则方向键根本到不了 `@keydown.stop` 那一层（首页盘 / 多文件弹层同一条）
        ctxMenuBox.value?.focus({ preventScroll: true });
    },
    { flush: 'post' },
);
const onCtxMenuHover = ctxCursor.onHover;
const onCtxMenuKeydown = ctxCursor.onKeydown;

/**
 * 网格空白处的右键。
 *
 * 首页没有"当前这一层"——那个位置上的动作（补封面 / 更新读取 / 重新读取 / 清空导航历史）
 * 在首页全是空的或已禁用，弹出来就是一排灰字。⇒ 首页干脆不弹。
 * （卡片自己的右键由 `HomeDisks` 根节点吞掉，见组件头注释。）
 */
const onBlankCtx = (e: MouseEvent) => {
    if (showHome.value) return;
    onBlankContextMenu(e);
};

/**
 * Shift+F10 / 菜单键：复用右键菜单唯一入口，目标取网格当前光标。
 * 菜单坐标必须是 clientX/clientY（PointMenu 是 fixed 定位）：有卡片 DOM 就落卡片中心；
 * 光标不在当前 DOM（虚拟化在屏外）/无光标时退回空白菜单，用网格可视区中心兜底。
 */
const onGridContextMenuKey = (item: WiredFileInfo | undefined) => {
    if (showHome.value) return;
    if (item) {
        const el = imageBox.value?.querySelector<HTMLElement>(
            `.image-box-item[data-key="${CSS.escape(itemKeyOf(item))}"]`,
        );
        if (el) {
            const r = el.getBoundingClientRect();
            openCardMenuAt(item, r.left + r.width / 2, r.top + r.height / 2);
            return;
        }
    }
    const host = imageBox.value?.getBoundingClientRect();
    openBlankMenuAt(
        host ? host.left + host.width / 2 : window.innerWidth / 2,
        host ? host.top + host.height / 2 : window.innerHeight / 2,
    );
};

/** 离线锚点、只读层或已失效条目一律禁止重命名 */
const isCtxRenameDisabled = computed(() => {
    const item = ctxMenu.value.item;
    if (!item || readOnlyLevel.value) return true;
    return item.dir.startsWith(ANCHOR_PREFIX) || !!item.missing;
});

const renameInputRef = ref<{ focus: () => void; select: () => void; inputElRef?: HTMLInputElement | null } | null>(null);
const renameModal = ref<{
    visible: boolean;
    saving: boolean;
    item: WiredFileInfo | null;
    draft: string;
    kind: 'file' | 'folder' | 'bundle';
    syncInner: boolean;
    oldTargetName: string;
    extHint: string;
}>({
    visible: false,
    saving: false,
    item: null,
    draft: '',
    kind: 'file',
    syncInner: true,
    oldTargetName: '',
    extHint: '',
});

const splitNameAndExt = (filename: string) => {
    const i = filename.lastIndexOf('.');
    return i === -1 ? { name: filename, ext: '' } : { name: filename.substring(0, i), ext: filename.substring(i + 1) };
};

const openRenameModal = () => {
    const item = ctxMenu.value.item;
    closeCtxMenu();
    if (!item || readOnlyLevel.value || item.dir.startsWith(ANCHOR_PREFIX) || item.missing) {
        notify('warning', '无法重命名', '离线盘或只读条目不支持重命名');
        return;
    }

    const kind: 'file' | 'folder' | 'bundle' = isDirCard(item)
        ? 'bundle'
        : (item.isDirectory || item.type === 'folder')
            ? 'folder'
            : 'file';

    const normDir = item.dir.replace(/\\/g, '/').replace(/\/+$/, '');
    const bundleFolderName = normDir.slice(normDir.lastIndexOf('/') + 1);
    const fullName = kind === 'bundle' ? bundleFolderName : fileNameOf(item);
    if (!fullName) {
        notify('warning', '无法重命名', '无法识别目标目录名称');
        return;
    }

    renameModal.value = {
        visible: true,
        saving: false,
        item,
        draft: fullName,
        kind,
        syncInner: true,
        oldTargetName: fullName,
        extHint: kind === 'bundle'
            ? `将重命名文件夹（共含 ${item.files?.length ?? 0} 个内容文件）；通用封面名（如 cover.jpg）与不匹配的多集文件保持不变`
            : (kind === 'file' && item.ext ? `当前扩展名：.${item.ext}（修改扩展名可能影响文件打开方式）` : ''),
    };
    void nextTick(() => {
        const inst = renameInputRef.value;
        inst?.focus();
        const inputEl = inst?.inputElRef;
        if (inputEl && kind === 'file' && item.ext && fullName.endsWith(`.${item.ext}`)) {
            inputEl.setSelectionRange(0, item.name.length);
        } else {
            inst?.select();
        }
    });
};

const submitRename = async () => {
    const { item, draft, saving, kind, syncInner, oldTargetName } = renameModal.value;
    if (!item || saving) return;
    // 二次守卫：防止弹窗期间盘被拔出或状态变为离线/只读
    if (readOnlyLevel.value || item.dir.startsWith(ANCHOR_PREFIX) || item.missing) {
        notify('warning', '无法重命名', '离线盘或只读条目不支持重命名');
        renameModal.value.visible = false;
        return;
    }
    const nextName = draft.trim();
    if (!nextName) return;
    if (kind !== 'bundle' && nextName === oldTargetName) {
        renameModal.value.visible = false;
        return;
    }

    const oldCoverDiskName = fileNameOf(item);
    const targetPath = kind === 'bundle' ? item.dir : fullPathOf(item);

    renameModal.value.saving = true;
    try {
        const res = await renameItem({
            path: targetPath,
            newName: nextName,
            kind,
            syncInner,
            coverName: oldCoverDiskName,
        });

        if (!res?.unchanged) {
            const oldKey = keyOf(item);
            const idx = dataSource.value.findIndex((it) => keyOf(it) === oldKey);
            let updated: WiredFileInfo;

            if (kind === 'bundle') {
                const map = res.innerRenames ?? {};
                const nextCover = map[oldCoverDiskName] ?? oldCoverDiskName;
                const coverParts = splitNameAndExt(nextCover);
                updated = {
                    ...item,
                    dir: res.dir,
                    name: coverParts.name,
                    ext: coverParts.ext,
                    ...(Array.isArray(item.files)
                        ? {
                            files: item.files.map((f) => (map[f.name] ? { ...f, name: map[f.name] } : f)),
                        }
                        : {}),
                };
            } else {
                updated = {
                    ...item,
                    name: res.name,
                    ext: res.ext,
                    ...(Array.isArray(item.files)
                        ? {
                            files: item.files.map((f) => (f.name === oldCoverDiskName ? { ...f, name: res.newName } : f)),
                        }
                        : {}),
                };
            }

            if (idx !== -1) {
                const nextList = [...dataSource.value];
                nextList[idx] = updated;
                dataSource.value = nextList;
            }
            const nextKey = keyOf(updated);
            if (cursorKey.value === oldKey) {
                setCursorKey(nextKey);
            }
            if (playlistLevel.value || plMember.value.has(oldKey)) {
                void refreshIndex();
            }
            if (res.warning) {
                notify('warning', '已重命名，但部分同步未完成', `${res.newName}（${res.warning}）`);
            } else {
                notify('success', '重命名成功', res.newName);
            }
        }
        renameModal.value.visible = false;
    } catch (e) {
        notify('error', '重命名失败', e instanceof Error ? e.message : String(e));
    } finally {
        renameModal.value.saving = false;
    }
};

/**
 * 「补封面」写盘完成后的刷新。与 onRefresh 的区别：**不带 noCache** ——
 * apply 已经把写过的目录缓存删掉了，正常取数会真读一次盘、把新封面收进来再建缓存；
 * 再带 noCache 等于把刚建的缓存又删一遍重读，纯浪费。
 * 盘不在（只读层）时 apply 根本写不了，不用刷。
 */
const refreshAfterApply = () => {
    const cur = nav.current.value;
    // loadScreen 分派：目录屏重取（apply 只可能发生在目录屏），清单屏原样重取（幂等）
    if (cur && !readOnlyLevel.value) loadScreen(cur);
}

/**
 * 卡片锚点：弹层贴在格子下沿，键盘路径专用（鼠标有事件坐标）。
 * ⚠️ `r.bottom - 6`：底部还有 `--item-pad-b`（6/4px）内边距，直接贴盒子底会离文件名太远；
 *    两档只差 2px，写死 6 不会错位（JS 读不到那个变量）。
 * ⚠️ 必须做**视口收敛**：初版缺收敛导致靠屏幕底时整层溢出（真因不是锚点错）。
 * ⚠️ 拿不到元素时退回视口中心 —— 宁可弹中间，也不能不弹。
 */
const cardAnchorOf = (item: WiredFileInfo) => {
    const el = imageBox.value?.querySelector<HTMLElement>(
        `.image-box-item[data-key="${CSS.escape(keyOf(item))}"]`,
    );
    const r = el?.getBoundingClientRect();
    return r
        ? { x: r.left, y: r.bottom - 6 }
        : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
};

const handleOpen = (e: MouseEvent, item: WiredFileInfo) => {
    if (loading.value || performance.now() < navClickLockedUntil) return;
    if (item.missing) {
        notify('warning', '文件已失效', '该文件已不在原路径或已被删除');
        return;
    }
    if (item.type === 'folder') {
        // 目录的完整路径从 item.dir 拼。**不要用 dir.value** —— 它是"当前选中的根"，
        // 进到子目录之后它还是最初那个，用它会拼出 H:/x/子目录名 这种少一层的路径。
        // item.dir 是服务端给的"条目所在目录"，永远是准的。
        openFolderInCover(`${item.dir}/${item.name}`);
    } else {
        // ⚠️ 双击的判据是 `isMultiFileCard`（`> 1`），**不是** `isDirCard`（`> 0`）。
        // 两者回答不同问题，详见 `openDecision.ts` 里那两个函数的注释。
        // 这里的写法是**既有行为，一个字不改**：单文件目录双击直接打开（不弹层）。
        if (isMultiFileCard(item)) {
            openFileList(item, e.clientX, e.clientY);
        } else {
            openFile(item);
        }
    }
};

/**
 * 进文件夹 / 进收藏夹后的防击穿锁（1000ms）：
 * 双击进目录或从收藏页单击跳转后，紧随其后的惯性连击很容易直接点中下一层同一位置的
 * 封面图（@click 弹预览）或条目（@dblclick 打开文件）。锁定 1s 拦截鼠标点击/双击，
 * 避免击穿误触（键盘 Enter 仍走独立的 ENTER_OPEN_MIN_MS）。
 */
const NAV_CLICK_LOCK_MS = 1000;
let navClickLockedUntil = 0;
const lockNavClickThrough = () => {
    navClickLockedUntil = performance.now() + NAV_CLICK_LOCK_MS;
};
/**
 * 回车打开文件的最小间隔（误触保护，主人 2026-11-09 定 2s）：播放器进程起来要一两秒，
 * 期间再按回车 = 又起一个进程。只锁 open-item，不锁目录 drill（导航不能被 2s 卡住）。
 */
const ENTER_OPEN_MIN_MS = 2000;
let lastEnterOpenAt = 0;

/**
 * 网格里按 Enter：只负责派发动作，判据在 openDecision.ts（纯函数，探针与产品共用）。
 * ⚠️ open-item 必须传 item，不能传 item.files[0].name：openFile 字符串分支靠 popover.cover 算父目录，这里没开弹层 cover 是上次残留会开错文件；item 分支"双击封面=打开视频"正为此场景而写。
 */
const onCursorConfirm = (item: WiredFileInfo) => {
    if (picking.value) {
        onItemClick(item);
        return;
    }
    if (loading.value) return;
    const action = decideOpen(item, false);
    switch (action?.kind) {
        case 'missing':
            notify('warning', '文件已失效', '该文件已不在原路径或已被删除');
            return;
        case 'drill':
            openFolderInCover(action.path);
            return;
        case 'open-item': {
            // ⚠️ 误触保护（主人 2026-11-09）：回车连按/惯性双击会在播放器还没起来时又发一次。
            // 只锁「打开文件」这条路 —— 目录的 drill 是导航，不节流（连进两层目录不能等 2s）。
            const now = performance.now();
            if (now - lastEnterOpenAt < ENTER_OPEN_MIN_MS) return;
            lastEnterOpenAt = now;
            openFile(item);
            return;
        }
        case 'pick-from-list': {
            const c = cardAnchorOf(item);
            openFileList(item, c.x, c.y);
            return;
        }
        case 'preview':
            openPreview(item);
            return;
    }
};
let enterSeq = 0;

/**
 * 首次打开未缓存的真实文件夹时询问是否缓存；已缓存、本次会话已拒绝过或不可缓存（首页/清单/平铺/只读锚点/UNC/离线盘）直接放行。
 * 返回 `{ noSave, prompted, cachedHint }`：`prompted` 为真且 `noSave` 为假表示用户刚确认缓存，打开后可给撤销提示。
 */
const askCacheIfNeeded = async (
    path: string,
    mode: OpenMode,
): Promise<{ noSave: boolean; prompted: boolean; cachedHint: boolean | null }> => {
    try {
        const res = await isFolderCached(path, mode);
        if (!res?.cacheable) return { noSave: false, prompted: false, cachedHint: null };
        if (res.cached) {
            clearSessionNoSave(path, mode);
            return { noSave: false, prompted: false, cachedHint: true };
        }
    } catch {
        // 探测失败不阻塞打开，按原行为走
        return { noSave: false, prompted: false, cachedHint: null };
    }

    if (hasSessionNoSave(path, mode)) {
        return { noSave: true, prompted: false, cachedHint: false };
    }

    const yes = await dialog.ask({
        title: '是否缓存该文件夹？',
        content: `「${path}」尚未缓存。缓存后下次打开可直接秒开，并支持离线浏览。`,
        positiveText: '缓存并打开',
        negativeText: '仅打开（不缓存）',
        maskClosable: true,
    });
    if (yes) {
        clearSessionNoSave(path, mode);
        return { noSave: false, prompted: true, cachedHint: true };
    }
    markSessionNoSave(path, mode);
    return { noSave: true, prompted: true, cachedHint: false };
};

/**
 * 进入某一屏：所有导航动作都必须从这里过（记旧屏 → 压新屏 → 归零视口 → 取数 → 词跟着数据落地）。
 * ⚠️ "记旧屏"已不在本函数里：它和后退/前进共用 `useNavStack` 的 `snapshot`（一份实现，两个方向都适用），
 * 所以这里只剩 `nav.push()` 一句 —— 别再单独写一遍快照，两份必然漂移。
 * ⚠️ 必须显式归零滚动：NavEntry.scrollY=0 只是数字，容器 scrollTop 不会自己归零 ⇒ 进新屏会停在上一屏的偏移（与面包屑矛盾）。
 * ⚠️ 归零要在取数之前（内容没渲染时 scrollTo 会被 clamp 或作用在旧内容上）。
 */
const enterScreen = async (path: string, mode: OpenMode = 'cover', pl?: NavEntry['pl'], keepFlat?: boolean, focusKey?: string, portalFromRoute?: HistoryRouteKey) => {
    const myEnterSeq = ++enterSeq;
    globalSearchScope.value = false;
    resetGlobalSearchState(false);
    let cacheChoice: { noSave: boolean; prompted: boolean; cachedHint: boolean | null } = {
        noSave: false, prompted: false, cachedHint: null,
    };
    if (!pl && path !== HOME_PATH && !keepFlat && !isReadOnlyPath(path)) {
        cacheChoice = await askCacheIfNeeded(path, mode);
        if (myEnterSeq !== enterSeq) return;
    }
    const { noSave, prompted, cachedHint } = cacheChoice;

    ensureHome();
    const entryDraft: NavEntry = { path, mode, pl, searchText: '', scrollY: 0, cursorKey: '', noSave, flat: !!keepFlat };
    let entry: NavEntry;
    if (portalFromRoute) {
        // 来源页的地址：有子路由的目的地（设置）要的是"它离开时那一屏"，不是入口。
        // 这只是**兜底**——来源页注册了 snapshot 时，`pushPortal` 会用它自己拍的快照覆盖
        // （见那里的 canSelfSnapshot 分支）；取当前地址是为了不走快照的来源页也不落错地方。
        const fromPath = globalHistory.entryPathOf(portalFromRoute)
            ?? (RAIL_PATHS as Record<string, string>)[portalFromRoute] ?? '/';
        const fromTitle = (RAIL_TITLES as Record<string, string>)[portalFromRoute] ?? portalFromRoute;
        const res = globalHistory.pushPortal(
            portalFromRoute,
            { kind: 'route', payload: { routeName: portalFromRoute, path: fromPath, title: fromTitle } },
            'files',
            { kind: 'files', payload: entryDraft },
        );
        globalHistory.consumePending('files');
        entry = res.target.kind === 'files' ? res.target.payload : entryDraft;
    } else {
        entry = nav.push(entryDraft);
    }
    if (path !== HOME_PATH) lockNavClickThrough();
    isFlatView.value = !!keepFlat;
    void syncCacheStatus(
        path,
        mode,
        !pl && path !== HOME_PATH && !keepFlat && !isReadOnlyPath(path) ? (cachedHint ?? undefined) : undefined,
    );
    /**
     * 进新屏不带上一屏的搜索词（原有行为）。
     * ⚠️⚠️ **不许在这里写 `searchText`**：此刻 `dataSource` 还是上一屏 ⇒ 提前清词会渲染
     *    "上一屏全量 × 空词"，而这段窗口就是接口耗时（抽帧时以秒计）⇒ 整份数据杵在那儿。
     *    词与数据必须同一拍落地，唯一写入点是 `useScreenData.commit()`（这里只给 `adoptSearch`）。
     * ⚠️ `noteIntent()` 仍须在任何会改列表的动作之后声明（那个 watch 一次性消费 armed）。
     */
    noteIntent();
    /**
     * 换屏退场：不再在数据到达前把旧目录 `scrollTo(0, 0)`（会看到旧列表瞬间跳顶再消失），
     * 而是先让旧网格轻柔淡出，等新数据落地、`dissolveGrid` 接管后再在不可见帧里归零视口。
     */
    if (fileList.value.length > 0) fadeOutGrid(imageBox.value);

    // 取数（内部会 `++fetchSeq`）⇒ **之后**才读序号，读到的才是"我这次"的号
    // 经 loadScreen 分派：目录屏 /openFolder，清单屏 /playlistItems（唯一出口，见那边注释）
    // `adoptSearch`：这一屏的词由它自己接管，与数据**同一拍**落地（理由见上面那段）
    const done = loadScreen(entry, {
        flat: isFlatView.value, adoptSearch: true,
    });
    const myFetchSeq = getFetchSeq();

    /**
     * 视口归零的**第二次**（取数落地后再压一次 —— 内容替换会让偏移漂移）。
     *
     * ⚠️ 判据必须问「**我还是不是最新那次请求**」，而不是「当前栈顶是不是我去的那个路径」。
     * `path` 相等只说明"我和别人去了同一个地方"，不等于"我是最新的"：
     * A→B→A 连点两次时，第一个 A 的响应回来时栈顶也是 A ⇒ path 判据会放行
     * ⇒ 归零把第二次 A 的视口抹掉。
     *
     * 序号由 `getFetchSeq()` 给出（写入口在 useScreenData 里）；必须在 `loadScreen()`
     * **之后**才读，读到的才是"我这次"的号。
     */
    void done.then(() => {
        if (getFetchSeq() !== myFetchSeq) return;   // 已被更新的请求接管 ⇒ 不碰别人的视口
        /**
         * ⚠️ `markShown()`：告诉导航模型"这一屏的数据真的画上去了"。
         * 没有它，连按两次返回时中间那屏会被记上**上一屏**的滚动位与过滤词
         *（取数还在飞、画面还停在旧屏）⇒ 以后前进回来停错高度。理由见 `useNavStack.shown`。
         * 失败时**不许**标记：那时画面仍是上一屏的内容，给它拍快照就是记错人。
         */
        if (failKind.value) {
            // 非 notFound 失败时 dataSource 保留旧列表、不会触发 watch，需手动淡回可见
            dissolveGrid(imageBox.value);
        } else {
            nav.markShown();
            if (prompted && !noSave) {
                notify('success', '已缓存该文件夹', path, {
                    duration: 5000,
                    action: {
                        label: '撤销',
                        onClick: async () => {
                            try {
                                await unCacheFolder(path, mode);
                                entry.noSave = true;
                                markSessionNoSave(path, mode);
                                applySyncedCacheState(path, mode, false);
                                notify('info', '已撤销缓存', path);
                            } catch (err) {
                                notify('error', '撤销缓存失败', String(err));
                            }
                        },
                    },
                });
            }
        }
        if (focusKey) {
            void nextTick(() => {
                const resolved = resolveFocusKey(focusKey);
                revealCursor(resolved);
                setTimeout(() => {
                    focusCursor(resolved);
                }, 80);
            });
        } else {
            void nextTick(() => {
                fileGridRef.value?.scrollTo(0);
                lastScrollY = 0;
            });
        }
    });
}

/** 网格双击下钻：进子目录 */
const openFolderInCover = (path: string) => {
    enterScreen(path, 'cover');
}

/**
 * 进清单详情屏。复用 enterScreen 这一个入口（多传一个 pl 标记）——
 * 视口归零 / 历史 / 焦点意图 / 取数序号全部走同一套，不另起一套导航。
 */
const enterPlaylist = (id: string, name: string, portalFromRoute?: HistoryRouteKey) => {
    enterScreen(`${PL_PREFIX}${id}`, 'cover', { id, name }, undefined, undefined, portalFromRoute);
}

/**
 * 到某个目录去，但**保留历史** —— 所以「返回」能回到刚才那一屏（"跳转"因此是可撤销的动作）。
 *
 * 选根（`setRoot`）与面包屑/缓存记录跳转都走这一语义：压历史、不清栈；
 * 清空历史只归显式入口（`clearNavNow`：图标 × / 右键「清空导航历史」）。
 */
const jumpTo = (path: string) => {
    enterScreen(path, 'cover');
}

/**
 * 点面包屑的某一段 = 到那个目录去。
 *
 * **压历史，不截断**：位置由路径推导之后，"截断到某个祖先"已经没有对应的东西可截
 * —— 历史里未必有这一段（可能刚从另一块盘跳过来）。而且压栈才能保证**点完还能返回**。
 * （现状是 `slice()` 截断：点完就回不到刚才那一层，这是同一个病的第二处症状。）
 */
const onCrumbClick = (c: PathCrumb) => {
    /**
     * 「此电脑」= 回磁盘首页。
     *
     * ⚠️ 首页时必须**什么都不做**：那段是当前位置（`.crumb-current`），
     * `cursor: default` 只改外观、拦不住 click，不判就是"在首页点一下又多压一条首页进栈"。
     */
    if (c.path === HOME_PATH) {
        if (c.path !== currentPath.value) enterScreen(HOME_PATH);
        return;
    }
    if (c.kind === 'root') {
        // 磁盘屏的首段依旧不可点（点它会打开盘根，而盘根通常没被缓存过 ⇒ 真读一次盘）。
        // 清单屏的「清单」根段例外：点它开货架 —— 那是回总览的捷径，零读盘。
        if (playlistLevel.value) goPlaylists();
        return;
    }
    if (c.path === currentPath.value) return;   // 当前段是纯文本，点了也不动
    jumpTo(c.path);
}

/**
 * 把「只读锚点」交给服务端换成**此刻**的完整路径。换不到（盘确实不在）返回空串。
 *
 * 为什么必须有它：见 openFile 里那段注释 —— 只有"当下问盘在不在"才能修掉
 * "盘插回来也永远打不开"这个缺陷。判据必须是事实，不能是地址形态。
 *
 * 分工照旧，一行都没越界：**懂锚点的只有服务端**（它才有 serial → 盘符 映射，
 * 渲染层刻意不解析锚点内容）；拿到路径之后"交给系统打开"那一步仍然走主进程（shell.openPath）。
 */
const resolveAnchor = async (anchor: string): Promise<string> => {
    try {
        const data = await resolveAnchorApi(anchor);
        return data?.path || '';
    } catch {
        // 盘不在 / 解析不出来 —— 一律走同一条出口（空串），调用方只判一次，
        // 不用在每个调用点各区分一遍 kind（那种写法迟早漏一处）。
        return '';
    }
};

/**
 * 面包屑某一段右键 = 对「这一段」做点什么（2026-11-14）。
 *
 * 只有两件事，都**零读盘**：复制路径、在资源管理器中打开。
 * 刻意**不放**目录工具组（刷新 / 补封面 / 重新读取）：那些作用于"当前这一层"，
 * 挂在祖先段上分不清作用对象；而且"从这里重新读取"会给读盘多开一个入口 ——
 * 业主口径：读盘只归文件视图那三个扫描入口。
 *
 * 首页（`atHome`，只有「此电脑」一段）与清单屏（`@pl:` 伪路径）不挂这个菜单 ——
 * 前者没有"另一个地方"可复制，后者的 path 根本不是磁盘路径。
 */
const onCrumbContextMenu = (e: MouseEvent, c: PathCrumb) => {
    if (atHome.value || playlistLevel.value) return;
    // 「此电脑」段没有可复制的磁盘路径（它的 path 是 `@home` 哨兵），别让菜单复制出这个串。
    // 清单屏的「收藏」段 path 是空串，一并挡掉。
    if (!c.path || c.path === HOME_PATH) return;
    ctxMenu.value.visible = true;
    ctxMenu.value.x = e.clientX;
    ctxMenu.value.y = e.clientY;
    ctxMenu.value.mode = 'crumb';
    ctxMenu.value.item = null;
    ctxMenu.value.crumbPath = c.path;
};

/**
 * 面包屑段 → 真实磁盘路径。
 *
 * ⚠️ 判据必须落在**事实**上，不是路径形态上：只读锚点（`#序列号/…`）在那块盘插回来之后
 * 是能换到真路径的，光看前缀就判"离线"等于拿快照当事实。
 * 换不到只说明一个事实：这块盘此刻真的不在。
 * 普通盘符 / UNC 路径原样返回，不问服务端。
 */
const crumbRealPath = async (p: string): Promise<string> =>
    p.startsWith(ANCHOR_PREFIX) ? await resolveAnchor(p) : p;

/** 复制那一段的完整路径（不是当前目录） */
const copyCrumbPath = async () => {
    const p = ctxMenu.value.crumbPath;
    closeCtxMenu();
    if (!p) return;
    const real = await crumbRealPath(p);
    if (!real) {
        notify('warning', '这块盘不在线', '插上盘再试 —— 离线时只有缓存，没有可复制的路径');
        return;
    }
    const err = await ipcRenderer.invoke('copyText', real);
    if (err) notify('error', '复制失败', String(err));
    else notify('success', '已复制路径', real);
};

/** 在系统资源管理器里打开这一段对应的目录（复用 `openFile` 那条 IPC，它对目录就是开资源管理器） */
const openCrumbInExplorer = async () => {
    const p = ctxMenu.value.crumbPath;
    closeCtxMenu();
    if (!p) return;
    const real = await crumbRealPath(p);
    if (!real) {
        notify('warning', '这块盘不在线', '插上盘再试');
        return;
    }
    const err = await ipcRenderer.invoke('openFile', real);
    if (err) notify('error', '打开失败', String(err));
};

/**
 * `Alt+↑` = 回到**父目录**（资源管理器同款）。
 *
 * 与「返回上一屏」是两件事：`←` 走历史，这个走层级 —— 从搜索结果直接跳进深目录时，
 * `←` 回的是搜索屏，不是上一层文件夹。这正是它存在的理由。
 *
 * 三种父级的处理各不相同（判据按顺序）：
 *   ① 父级是「此电脑」⇒ 回磁盘首页。盘根按 `Alt+↑` 就该到这，与资源管理器一致；
 *   ② 父级是盘符根 / 清单根 ⇒ **不动**。那不是"去处"：跳过去要打开那个目录，
 *      而盘根通常没被缓存过 ⇒ 真读一次盘（`onCrumbClick` 同一条判据）；
 *   ③ 其余 ⇒ 正常跳。
 */
const goParent = () => {
    if (atHome.value || playlistLevel.value) return;
    const list = crumbs.value;
    if (list.length < 2) return;
    const parent = list[list.length - 2];
    if (parent.path === HOME_PATH) {
        enterScreen(HOME_PATH);
        return;
    }
    if (parent.kind === 'root') return;
    jumpTo(parent.path);
};

/**
 * 打开一个文件，交给系统默认程序。
 *
 * 这里只负责算出**路径**，然后交给主进程的 `shell.openPath` —— 不再自己拼命令行。
 * 原来这里手工给路径补双引号（还按 `/` 切开、给倒数第二段再包一层），那全是在补救
 * "把路径当命令行传"这个错误的抽象层级，补不完也不该补。现在路径是什么就传什么。
 *
 * 用 invoke 是为了拿到失败信息：原来 exec 失败只 console.log，界面上毫无动静 ——
 * 静默失败正是下面那个 popover 路径 bug 藏了这么久的原因。
 */
const openFile = async (item: WiredFileInfo | string) => {
    let target: string;

    if (typeof item === 'string') {
        // popover 里双击的是封面目录下的某个具体文件。
        // 父目录必须取 cover.dir：那个封面是"子目录收敛"出来的，它的真实父目录比
        // **当前屏的路径（`currentPath`）深一层**。原来用"栈顶路径"拼，会拼出
        // `E:/sample/videos/cover/xxx.mp4` 这种不存在的路径（cover 是封面图名，不是目录名）。
        // ⚠️ 走 `closeFileList()` 而不是直接置 false：它顺带**收回焦点**。
        // 直接置 false 的话，焦点仍留在已被 `v-show` 隐藏的那一项上 ⇒
        // `document.activeElement` 既不是 body 也不是可见元素 ⇒
        // 网格方向键被守卫永久挡住（键盘打开后紧接着按方向键就失灵）。
        closeFileList();
        target = `${popover.value.cover?.dir}/${item}`;
    } else {
        // 目录不走这条路（handleOpen 会把目录交给 openFolderInCover）
        if (item.type === 'folder') return;

        let filename: string;
        if (item.type === 'work' || item.type === 'image') {
            // 双击封面 = 打开里面的视频（保持原有行为）。
            // 但原来取 files[0] 依赖"第一个文件恰好是视频"这个巧合：
            // 目录里若有多余图片（files 按 readdir 顺序，未排序），files[0] 会是图片，打开就错了。
            // 改成显式找视频；找不到再退回 files[0]，最后退回封面自己。
            const video = item.files?.find(f => RENDER_VIDEO_EXT_RE.test(f.name));
            filename = video?.name || item.files?.[0]?.name || fileNameOf(item);
        } else {
            filename = fileNameOf(item);
        }
        target = `${item.dir}/${filename}`;
    }

    if (!target) return;

    // 只读层的地址是锚点（`#序列号/…`）—— 磁盘上不存在这个路径，不能直接交给 shell
    // （它只会回一句看不懂的"找不到文件"）。但**也不能因此就判成"打不开"**：
    // 锚点只说明"当初扫这一层的时候盘不在"，不代表**现在**不在。
    //
    // 原来这里是无条件拦掉的（notify 一句"只读视图打不开原文件"），于是盘插回来了也永远打不开 ——
    // 因为判据用的是**地址形态**（一个历史快照），而不是**盘此刻在不在**（事实）。
    // 这是设计缺陷，不是配置问题，用户实测反馈的就是它。
    //
    // 正确做法：**在这一刻**问服务端"这个锚点对应的盘现在在不在？在就把实时路径给我"。
    // 解析必须放服务端 —— serial → 盘符 这个映射只有它知道（渲染层刻意不解析锚点内容）。
    // 拿到实时路径之后，"交给系统打开"那一步仍然走主进程，分工一行都没变。
    if (isReadOnlyPath(target)) {
        // 只有这条分支有 API 调用（`resolveAnchor`）⇒ 按「有 API 才加反馈」判据挂转圈。
        // popover 分支（item 是字符串）没有卡片可转 ⇒ 不标记。
        // ⚠️ 序号而非 key：连点两张时，第二次会覆盖 `opening`；若无条件清空，
        // 第一次的 await 返回会把**第二张**的转圈也关掉。
        const my = ++openSeq;
        opening.value = typeof item === 'string' ? '' : keyOf(item);
        const real = await resolveAnchor(target);
        if (my === openSeq) opening.value = '';
        if (!real) {
            notify('warning', '这块盘现在不在',
                '插上盘后重新双击就能打开。列表要变成实时的，从「缓存记录」重新打开这一行。');
            return;
        }
        target = real;
    }

    const err = await ipcRenderer.invoke('openFile', target);
    // openPath 成功返回空串，失败返回错误描述。失败必须说出来
    if (err) notify('error', '打开失败', err);
}

/**
 * 后退 / 前进的**唯一实现** —— 两个方向只差 `delta` 的符号，恢复逻辑一份。
 *
 * 原来这里叫 `onBack`，且第一句是 `history.pop()`：**那一屏当场销毁**，
 * 于是它的 scrollY / 选择器 / 过滤词全没了，"前进"无处可去（2026-11-10 双向导航）。
 * 现在 `nav.step(±1)` 只移动游标，且**在移动前**替"离开的那一屏"拍快照
 * ⇒ 后退与前进天然对称，两个方向不必各写一遍。
 *
 * ⚠️ 越界（栈底 / 尾巴尽头）时 `step` 返回 `undefined`：静默，什么都不做。
 *    不许在这里自己算 `index` 边界 —— 那是模型的事。
 */
/**
 * 按历史快照恢复某一屏（由全局历史引擎 `ShellHeader` 按钮/快捷键或跨页退回触发）。
 *
 * 保留 `myFetchSeq` 竞态校验与 `markShown` 守卫：快速连按两次后退时，
 * 未落地的中间屏不会覆盖快照，也不会把上一屏的 scrollY 滚到新屏上。
 */
const restoreFileEntry = async (to: NavEntry) => {
    globalSearchScope.value = false;
    resetGlobalSearchState(false);
    if (to.path === HOME_PATH) {
        isFlatView.value = false;
        void syncCacheStatus(to.path, to.mode);
        void loadScreen(to, { adoptSearch: true });
        nav.markShown();
        fileGridRef.value?.scrollTo(0);
        lastScrollY = 0;
        return;
    }
    noteIntent();
    setCursorKey(to.cursorKey);
    /**
     * 平铺是"这一屏的样子"，跟着条目走（`NavEntry.flat`）。
     * ⚠️ 必须在 `loadScreen` **之前**写回 ref：`fetchFolder` 的 `flat` 缺省值读的就是它
     * （`useScreenData` 里 `opts.flat ?? deps.isFlatView.value`），晚一拍就会用目标屏的旧状态取数。
     */
    isFlatView.value = to.flat === true;
    void syncCacheStatus(to.path, to.mode);
    if (fileList.value.length > 0) fadeOutGrid(imageBox.value);
    const done = loadScreen(to, { adoptSearch: true });
    const myFetchSeq = getFetchSeq();
    await done;
    if (getFetchSeq() === myFetchSeq) {
        if (failKind.value) dissolveGrid(imageBox.value);
        /**
         * ⚠️ 失败屏也要 markShown：`shown` 管的是"这一屏落地了没有"，不是"数据成不成功"。
         * 失败分支不 mark 的话该轨 `shown` 永远 false ⇒ `freezeSnapshot`（`shown && !isFrozen`）
         * 全部早退 ⇒ **之后这一轨再也不记录滚动/光标**，要等下一次 push/step 才解开。
         */
        nav.markShown();
    }
    const grid = fileGridRef.value;
    if (!grid) return;
    if (!to.scrollY) {
        if (getFetchSeq() !== myFetchSeq) return;
        grid.scrollTo(0);
        lastScrollY = 0;
        return;
    }
    const ready = await waitForGridOf(to.path);
    if (getFetchSeq() !== myFetchSeq) return;
    if (!ready) {
        notify('warning', '这一屏没能定位', `记=${to.scrollY} 现=${grid.getScrollTop()}`);
        return;
    }
    grid.scrollTo(to.scrollY);
    lastScrollY = grid.getScrollTop();
    if (Math.abs(lastScrollY - to.scrollY) > 2) {
        await nextTick();
        grid.syncMeasure();
        grid.scrollTo(to.scrollY);
        lastScrollY = grid.getScrollTop();
    }
};

const flushPendingRestore = async (): Promise<boolean> => {
    const pending = globalHistory.consumePending('files');
    if (!pending || pending.kind !== 'files') return false;
    await restoreFileEntry(pending.payload);
    return true;
};

watch(
    () => globalHistory.peekPending('files'),
    (pending) => {
        if (pending && pageActive.value) void flushPendingRestore();
    },
);

/**
 * 等新屏真的铺到 DOM 上（goStep 恢复滚动的前置条件）。
 *
 * 判据 = **数据第一条 与 DOM 第一条是同一条**：fetchFolder 只保证数据换新，
 * 那一刻量 scrollHeight 还在旧内容上 —— 而旧内容也能滚到那个位置、回读也一致，
 * 回读确认抓不到。这里用 keyOf 比对，要么成立要么不成立，没有"等几帧"的中间态。
 *
 * ⚠️ 别拿 path 判屏身份：cover 模式会把子目录收敛成封面条目，那些条目的 dir
 *    不是本屏路径 ⇒ 条件恒为 false ⇒ 返回到哪都停在上屏位置（业主实测报过）。
 * ⚠️ 空列表不算就位（没得滚）；先 nextTick 再检查，别写在检查之后。
 */
const waitForGridOf = async (path: string, maxFrames = 20) => {
    void path;
    for (let i = 0; i < maxFrames; i++) {
        await nextTick();
        const box = imageBox.value;
        if (fileList.value.length > 0 && box && box.clientHeight > 0) {
            fileGridRef.value?.syncMeasure();
            return true;
        }
    }
    return false;
};

/** 切换正常视图 / Flat 平铺视图（单纯摊开全部作品） */
const toggleFlatView = async () => {
    if (!canToggleFlat.value || scanning.value) return;
    isFlatView.value = !isFlatView.value;
    playSfx(isFlatView.value ? 'switch-on' : 'switch-off');
    const cur = nav.current.value;
    if (cur) {
        await fetchFolder(cur.path, cur.mode, { flat: isFlatView.value, noSave: cur.noSave });
        void syncCacheStatus(cur.path, cur.mode);
    }
};

const onRefresh = () => {
    /**
     * 首页：没有"这一层"可读，要重取的是**盘列表卡片**（`/getDisks`，零读盘）。
     *
     * ⚠️ 2026-11-30 补：原来这里直接早退、按钮也置灰 —— 于是在盘里扫完一层退回首页，
     * 卡片上的目录数、以及那张「顶层目录」下拉**都停在扫描前的快照**，F5 按下去毫无反应
     * （业主原话："我想刷新也不允许"）。首页的刷新与别处的刷新**语义不同但同名**：
     * 别处 = 重读这一层（真读盘），这里 = 重取缓存聚合（零读盘）。
     */
    if (atHome.value) {
        void reloadHome();
        return;
    }
    if (loading.value || readOnlyLevel.value || playlistLevel.value) return;    // 只读层没有"重读"这回事：它的源就是缓存，盘不在，F5 也读不出新东西。
    // 拦住而不是让服务端静默回一份缓存 —— 静默最坏（用户以为他重读过了）。
    // 清单屏同理：它的源是系统盘上的收录快照，没有"重读硬盘"这个动作。
    const cur = nav.current.value;
    if (!cur) return;
    // F5 = 重新扫盘，要带 noCache 让服务端真去读盘；
    // saveIfCached 守住边界：原本已缓存的目录刷新后同步更新缓存，未缓存的目录刷新不偷偷建缓存。
    // 搜索词不用管：不带 `search` 就是"同一屏重取" ⇒ 词原样不动（见 useScreenData.commit）
    void fetchFolder(cur.path, cur.mode, { noCache: true, saveIfCached: true }).then(() => {
        if (nav.current.value === cur) void syncCacheStatus(cur.path, cur.mode);
    });
}

/**
 * 换根 / 清空根（黄色文件夹按钮）。
 *
 * 选根是一次普通导航：`enterScreen` 压一条历史（`nav.push`），「返回」能回到刚才那一屏；
 * 只有显式清空（图标 × / 右键「清空导航历史」）才 `nav.reset()`。
 * 选中的路径与当前屏归一化后相同 ⇒ 完全不动（不重取、不清平铺/搜索/滚动、不截断前进尾巴）。
 * 传空串 = 清空起点：会先过 `confirmClearNav`，取消时 dir / 历史 / 搜索词一律不动。
 */
const setRoot = (value: string) => {
    if (!value) {
        confirmClearNav();
        return;
    }
    if (normalizeSessionFolderPath(value) === normalizeSessionFolderPath(currentPath.value)) return;
    dir.value = value;
    // 首层也用 cover。cover 模式才会对子目录调 handleCover（收敛成封面条目）；
    // 原来首层写的是 folder，而 folder 模式**根本不会调用 handleCover** ——
    // 结果是「封面收敛」只在点进去之后的第二层生效，第一层永远只看到一堆文件夹图标，
    // 而第二层反而显示封面。同一个规则两层表现不一致，所以首层也统一成 cover。
    enterScreen(value, 'cover');
}

/** 真正的清空动作：只有过了 `confirmClearNav` 才会走到这里 */
const clearNavNow = () => {
    isFlatView.value = false;
    globalSearchScope.value = false;
    resetGlobalSearchState(false);
    dir.value = '';
    nav.reset();
    /**
     * ⚠️ 首页必须立刻补回栈里（2026-11-11）：
     * `reset()` 之后栈是空的，而"清空导航历史"的落点**就是首页**。
     * 不补的话首页会以 `index = -1` 这个瞬态被渲染出来 —— 看起来一样，
     * 但「前进」失去目标、`atHome` 为假 ⇒ 刷新/扫描/面包屑全都不认为自己在首页上。
     */
    ensureHome();
    /**
     * 清列表 / 清词 / 清 failKind / 停转圈 / **作废在飞请求**，全部交给 `loadScreen`
     * 的首页分支（`useScreenData.showHome`）—— 2026-11-11 code review 抓到：
     * 这里原来是**手工**清那几个 ref，没有递增 `fetchSeq` ⇒ 上一屏还在飞的请求回来后
     * 仍算"最新"，会把它的数据写进 `dataSource`，于是首页盘卡片下面冒出一片旧网格。
     * ⇒ 收口到唯一那处（与"进首页"走同一条路，两处行为不可能再漂）。
     * ⚠️ 手工那几行**不许加回来**：加了就是第二个写入点。
     */
    void loadScreen(homeEntry(), { adoptSearch: true });
}

/**
 * 清空起点的**唯一清空前确认**：FolderSelector 的 × 与右键「清空导航历史」都经这里。
 * 取消时什么都不改（视图 / 历史 / 搜索词 / 输入框显示原样）；只有点「清空」才调 `clearNavNow`。
 * 丢掉的是当前视图 + 整个导航历史 + 搜索词，不删任何文件、缓存或收藏。
 */
const confirmClearNav = () => {
    dialog.warning({
        title: '清空起点与导航历史？',
        content: '会清掉当前这一屏、整个前进/后退历史和搜索词，回到还没选文件夹的界面；不会删除任何文件、缓存或收藏。',
        positiveText: '清空',
        negativeText: '取消',
        maskClosable: false,
        onPositiveClick: clearNavNow,
    });
};

/**
 * 清空导航历史，回到"还没选文件夹"的界面。
 * ⚠️ 走 `confirmClearNav`（与图标 × 同一份守卫）；不自己发明清栈逻辑，也不绕开确认。
 * ⚠️ 入口只有图标 × 与右键菜单末尾那一条（不绑 Backspace）；只重置导航态，不删缓存 / 缩略图 / 扫描结果。
 */
const clearNav = () => confirmClearNav();

/**
 * 右键菜单里的「清空导航历史」。
 *
 * ⚠️ 必须先关菜单再弹确认：`PointMenu` 在 document 捕获期监听外部 pointerdown，
 *    确认框里点任何按钮都会把菜单关掉；主动先关掉，避免取消后焦点落回已被隐藏的菜单项。
 *    取消时只失去这一次菜单（视图 / 历史 / 搜索词原样），确认后才清空。
 */
const onCtxClearNav = () => {
    closeCtxMenu();
    clearNav();
};

/** 地址形态换了（锚点 ⇄ 实时），以它为前缀的 `focusKey` 要一起搬 —— 否则定位高亮静默消失。 */
const shiftPrefix = (s: string | undefined, from: string, to: string): string | undefined => {
    if (!s) return s;
    const f = from.replace(/\/+$/, '');
    const t = to.replace(/\/+$/, '');
    if (s === f) return t;
    return s.startsWith(`${f}/`) ? `${t}${s.slice(f.length)}` : s;
};

/**
 * 快照地址 → **当下**地址。
 *
 * 跨页带来的路径都是别人算出来的**快照**：演员页的作品卡、清单、缓存记录页，都可能是在
 * "那块盘当时不在线"的时刻算的（`#serial/rel`）—— 他事后插上盘，那个字符串不会自己变。
 * 所以进屏前按**此刻**的盘表复核一次：盘在线就换成实时路径再进，屏里就不会先闪一下
 * 离线态、`focusKey`（跳过来要定位的那一格）也不会因为列表键从 `#…` 变成 `G:/…` 而失配。
 *
 * 判据只认 `homeDisks`（= `/getDisks` 的 `online`）—— 与卡片绿点、面包屑「离线 · X」同一份盘表。
 */
const resolveLivePath = async (path: string, focusKey?: string): Promise<{ path: string; focusKey?: string }> => {
    if (!isReadOnlyPath(path)) return { path, focusKey };
    const serial = path.slice(1).split('/')[0].toUpperCase();
    if (!homeDisks.value.some((d) => d.online && d.serial.toUpperCase() === serial)) return { path, focusKey };
    const real = await resolveAnchor(path);
    if (!real) return { path, focusKey };
    return { path: real, focusKey: shiftPrefix(focusKey, path, real) };
};

/**
 * 从缓存记录打开一个目录。**这是一次「跳转」，不是"以它为根"**。
 *
 * 原来它走 `handleDirChange(path)`，那一句同时干了三件事，于是三个症状一起出现：
 *   · `dir.value = path`（把跳转目标当成新根）+ 清空导航栈 ⇒ **面包屑只剩一段，位置感丢失**
 *   · 「返回」按钮按 `dir` 判断 ⇒ **按钮还在，但点了没反应**（栈里只有一屏）
 *   · 历史被销毁 ⇒ **回不到刚才那一屏**，只能重开面板再找那一行
 * ⇒ 现在走 `jumpTo`：**不换根、保留历史**，于是「返回」能撤销这次跳转。
 *
 * `mode` 仍然不看：那是"这条记录当初怎么被扫出来的"（缓存记录的属性），
 * 不该决定"导航长什么样"。三条入口一律 `'cover'`。
 *
 * ⚠️ 进来先过一遍 `resolveLivePath`：调用方给的多半是**快照地址**（见那个函数的注释）。
 */
const openHistory = async (path: string, focusKey?: string, portalFromRoute?: HistoryRouteKey) => {
    const norm = (p: string) => (p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    // 已经处于该目录：不重复处理/取数，直接保留当前展示并定位高亮（跨页传送则补一条传送边）
    if (!portalFromRoute && norm(currentPath.value) === norm(path)) {
        if (focusKey) {
            void nextTick(() => revealCursor(resolveFocusKey(focusKey)));
        }
        return;
    }
    // 若当前为 flat 模式，从缓存记录打开另一根目录时沿用 flat 模式（在 await 之前取，期间不许变）
    const wasFlat = isFlatView.value;
    const live = await resolveLivePath(path, focusKey);
    // 解析期间他可能又点了别处 / 连点同一行 ⇒ 地址换算完再判一次"是不是已经在这一屏"
    if (!portalFromRoute && norm(currentPath.value) === norm(live.path)) {
        const fk = live.focusKey;
        if (fk) void nextTick(() => revealCursor(resolveFocusKey(fk)));
        return;
    }
    enterScreen(live.path, 'cover', undefined, wasFlat, live.focusKey, portalFromRoute);
};

/**
 * 首页点了一块盘 → 进它缓存记录里**最上层**的那一屏（森林的根，见服务端 `diskTops`）。
 *
 * 走 `openHistory` 这个既有出口，不在这里自己拼 `enterScreen`：
 * "同一目录不重复取数""flat 模式继承"这两条只应该有一份实现。
 * 地址由服务端给（在线 = 实时路径，离线 = 只读锚点），前端**不解析、不拼**。
 */
const openHomeTop = (path: string) => {
    if (path) openHistory(path);
};

/**
 * 批量扫描「这一片」的全部状态与流程 —— 见 useScanFlow.ts。
 * 这里只留一条"扫完怎么刷当前屏"的实现（页面才知道清单屏与目录屏的差别）。
 */
const { scanning, scanDone, scanPending, cancelling, scanOk, glow, glowKey, scanVerb, startScan, onScanCancel } =
    useScanFlow({
        currentPath,
        notify,
        refreshScreen: reloadCurrentScreen,
        fullPathOf,
    });

/**
 * 扫描入口（三个菜单动作共用）。动效的透镜素材在 glow 挂载**之前**取：
 * 让主进程把合成器已画好的那一帧读回来（`ff-capture-page`）。
 *
 * 为什么不走渲染层 DOM 序列化（旧 SVG foreignObject 方案）：它要把几百张封面塞进
 * SVG 重新解码（显存尖峰会把页面已解码的位图挤掉 ⇒ 第一屏正常、越滚越黑），
 * 而且 foreignObject 重栅格在 Chromium 里只成功一部分（其余是背景色，暗色读作黑、
 * 浅色读作白）。合成器手里本来就有最终像素 —— 主题切换整页重绘从不发黑，同一个
 * 道理：读现成的，不自己重画。
 * 拿不到快照（窗口被遮挡等）就静默降级为无透镜彩浪，扫描照常。
 */
const lensShot = ref<string | null>(null);
/**
 * 动效退场后立刻丢掉快照：那是一张整块视口的 PNG dataURL（几 MB），
 * 常驻着既占内存，又会在下一次抓取失败时被当成"这一次的透镜素材"（画面张冠李戴）。
 */
watch(glow, (v) => { if (!v) lensShot.value = null; });
const runScan = async (mode: ScanMode) => {
    lensShot.value = null;
    try {
        const rect = imageBox.value?.getBoundingClientRect();
        if (rect && rect.width > 0 && rect.height > 0) {
            const shot = await ipcRenderer.invoke('ff-capture-page', {
                x: rect.x, y: rect.y, width: rect.width, height: rect.height,
            });
            if (typeof shot === 'string') lensShot.value = shot;
        }
    } catch {
        // 快照是锦上添花，失败不影响扫描
    }
    void startScan(mode);
};

/**
 * 扫描动效**扫到顶**的那一刻（淡出开始前）—— 完成音挂这里。
 * 三个更早/更晚的候选都不对：
 *   · `scanning` 变 false：光还没开始往上扫，声音抢在视觉前面；
 *   · `@closed`：已经淡完一整段（≈300ms），听起来是"音在后面追画面"。
 * 取消 / 失败不响（`scanOk` 只在"跑到底且没人按取消"时为真）。
 */
const onScanSwept = () => {
    if (scanOk.value) playSfx('success');
};

/**
 * 「更多」菜单外观：只走 naive-ui 预留的 var(--n-*) 变量，不覆盖选择器。
 * ⚠️ 变量必须放 style（字符串，menu-props 的索引签名要求 string），不能扁平写顶层 —— 会被 dropdownProps.style 同名覆盖而失效。
 * ⚠️ 别写 CSS 选择器覆盖：与 cssr 运行时注入同权重、先后顺序不可控。依据见 docs/probes/menu-look/。
 */
const moreMenuProps = () => ({
    style: [
        '--n-border-radius: 8px',         // 与控件同一档（原 4px，三种圆角并存的老问题）
        '--n-font-size: 13px',            // 对齐字阶，与面包屑/输入框一致
        '--n-option-height: 32px',        // 默认 34px 对 13px 字号偏挤
        // 悬停＝实打实的灰，选中＝高亮淡底。"悬停"和"已选"是两件事，不该同色。
        // ⚠️ 之前是 #f6f7f8 / #eceef1，两者差不到 3% 明度 ⇒ 主人反馈"悬浮背景色过淡"。
        '--n-option-color-hover: var(--ff-menu-hover)',
        '--n-option-color-active: var(--ff-menu-hover)',
    ].join('; '),
});

/**
 * 目录工具动作的**唯一清单**——「更多」下拉与右键菜单（卡片/空白两处）共用这一份。
 * 图标只给右键菜单用；label 允许动态（换封面⇄退出换封面）。
 * 禁用判据与 2026-11-08 的下拉版一致：扫描/挑封面期间、清单屏无历史、只读层。
 */
interface DirAction {
    key: string;
    label: () => string;
    icon: Component;
    disabled: () => boolean;
}
/**
 * 扫描类动作共用的闸门。
 * ⚠️ 首页是导航栈里常驻的第 0 条，所以"没有当前屏"这件事不再存在 ——
 * 判据一律用 `atHome`，别再写 `!hasAny`（它现在恒为真）。
 */
const scanLocked = () => scanning.value || picking.value || atHome.value || !!readOnlyLevel.value;
const DIR_ACTIONS: DirAction[] = [
    // ⚠️ 扫描类动作在「挑封面」模式下**也禁用**：它们会把网格重扫一遍，
    // 而状态条那边是 `v-if="scanning || picking"` 且扫描优先 —— 扫描条会把挑选 UI
    // 顶掉（选中的东西还在、但你看不见那个计数和处理按钮了）。
    // 通用读写操作，按"从轻到重"排。三个名字各说一件事，别让它们互相暗示：
    //   刷新     = 只重读**你眼前这一层**（F5 同一个动作）
    //   更新读取 = 整片核对一遍，只重读**变了的**层（每层 1 次 stat；当前层逐条比对）
    //   重新读取 = 整片每层都真读（兜底：改名/换盘/大改之后）
    { key: 'refresh', label: () => '刷新', icon: RefreshOutline, disabled: () => scanning.value || atHome.value || !!readOnlyLevel.value },
    { key: 'update', label: () => '更新读取', icon: CloudDownloadOutline, disabled: scanLocked },
    { key: 'reload', label: () => '重新读取', icon: SyncOutline, disabled: scanLocked },
    // ⚠️ 首页（`@home`）也禁：这两个动作都要"当前这一层"——
    //    补封面会把 `@home` 当路径传进抓取弹窗，换封面会在**一张格子都没有**的首页进挑选模式。
    //    （2026-11-11 code review 抓到）
    { key: 'cover', label: () => '补封面', icon: ImageOutline, disabled: () => scanning.value || atHome.value },
    { key: 'avatar-recovery', label: () => '头像回收', icon: PersonOutline, disabled: scanLocked },
    // 「站点规则」= 抓取规则的编辑器（入口 / 动作 / 抽取三段）。它是**系统盘上的配置**，
    // 与移动硬盘无关 ⇒ 离线只读层里也允许打开（不禁用）。
    { key: 'rules', label: () => '站点规则', icon: SettingsOutline, disabled: () => false },
    // 「换封面」= 补封面的**反面**：补封面是让程序找出"没有封面的"，
    // 换封面是让用户自己挑"有封面但要换的"。两者最终复用同一个弹窗、同一条抓取写入链路。
    // 2026-10-21：主人裁定它不是高频动作 ⇒ 从次栏搬回这里，不占常驻位置。
    { key: 'faces', label: () => (picking.value ? '退出换封面' : '换封面'), icon: ImagesOutline, disabled: () => scanning.value || !!readOnlyLevel.value || atHome.value },
];

/**
 * 「更多」下拉的项：disabled 条件与改造前平铺按钮逐条一致，不放宽门槛。
 * 扫描中整组不可用由触发按钮的 :disabled="scanning" 挡住（下拉不弹 = 三项都点不到）。
 *
 * ⚠️ 这里**只有目录工具动作**。「清空导航历史」是**导航动作**且不可撤销 ⇒
 * 2026-11-10 业主裁决放**右键菜单**末尾单独一组，不进这个下拉
 *（下拉回答"这一层能做什么"，右键回答"对现在这个地方动手"）。
 */
const moreOptions = computed(() => DIR_ACTIONS.map((a) => ({
    label: a.label(),
    key: a.key,
    disabled: a.disabled(),
    /* naive 只认 render 函数：直接给组件对象会被 `normalizeVNode` 当成文本，一项图标都不显示。
       统一走 `menuIcon`（16px，与右键菜单同一尺寸）—— 判据见 `@/utils/dropdown`。 */
    icon: menuIcon(a.icon),
})));

/** 右键菜单的目录工具组：label/disabled 求值成普通值供模板渲染 */
const dirActions = computed(() => DIR_ACTIONS.map((a) => ({
    key: a.key,
    label: a.label(),
    icon: a.icon,
    disabled: a.disabled(),
})));

/** 右键菜单里点目录工具：先收菜单再走与下拉同一个处理器（一份实现） */
const runDirAction = (key: string) => {
    closeCtxMenu();
    onMoreSelect(key);
};

/**
 * 下拉选中。**「重读」的确认放在这里**（唯一不可逆 × 波及面最大的动作）。
 *
 * 为什么是 `dialog` 而不是 `n-popconfirm`：换成下拉后 popconfirm 只能挂在「更多」按钮上
 * （受控 show），于是"点了菜单项、确认框却出现在别处"。DESIGN-UIUX §4.1 选 popconfirm
 * 的理由是"高频动作弹窗会警报疲劳"，而重读是低频 ⇒ 那条理由在这里不成立，门槛没降。
 */
const onMoreSelect = (key: string) => {
    if (key === 'refresh') {
        onRefresh();
    } else if (key === 'update') {
        void runScan('update');
    } else if (key === 'fill') {
        void runScan('fill');
    } else if (key === 'reload') {
        dialog.warning({
            title: '重读这一片？',
            content: '忽略缓存，把这一片重新读一遍硬盘。',
            positiveText: '重读',
            negativeText: '取消',
            onPositiveClick: () => { void runScan('reload'); },
        });
    } else if (key === 'cover') {
        // 带上当前路径：多盘机器上「补封面」能直接把正在看的那块盘选好（离线则留空）
        assistantModal.value?.setShowModal(true, undefined, currentPath.value);
    } else if (key === 'avatar-recovery') {
        showAvatarModal.value = true;
    } else if (key === 'rules') {
        // 站点规则是**长期配置**，从 2026-10-21 起是设置页的一部分（不再全屏弹窗）。
        // ⚠️ 落到具体子路由：`/settings` 会被 redirect 到「通用」，用户点"站点规则"却看到音效开关。
        void router.push('/settings/rules');
    } else if (key === 'faces') {
        // 再点一次 = 退出（下拉项的文案会跟着变成「退出换封面」）
        if (picking.value) exitPick();
        else enterPick();
    }
};

// ─────────────────────────────────────────────────────────────────────────
// 「换封面」：在**主界面网格**上叠加一层"可点选"，挑出要换的封面。
//
// 立场（2026-10-02，用户原话「我不要搞出太多的界面和入口，尽可能保持统一」）：
//   · **不新增任何界面** —— 挑就用主界面自己的网格 / 目录树 / 搜索 / 面包屑；
//   · **不动工具条**（铁律：绝不换形、子元素个数恒定）⇒ 入口进「更多」下拉、状态进状态条；
//   · **不改双击**（打开照旧）⇒ 单击只在模式态里变成"选中"；
//   · 模式是**叠加**的：退出即完全恢复，普通浏览体验一个字都不变。
// 选中的"位置"交给既有的补封面弹窗（`AssistantCoverModal.setShowModal(true, picks)`），
// 展开 → 抓取 → 预览 → 写入 整条链路零改动。
// ─────────────────────────────────────────────────────────────────────────

/** 是否处于"挑封面"模式 */
const picking = ref(false);

// ── 视图密度（网格列数）─────────────────────────────────────────────────────
/**
 * 三档：宽松 6 / 标准 8 / 紧凑 12（表在 `./density.ts`，那里是**唯一**的列数真相）。
 *
 * 本文件只做三件事：绑到 `.image-box` 的 `--ff-grid-cols`（CSS 唯一消费点）、
 * 传给 `VirtualGrid`（`cols` 决定行宽与「索引 → 行列坐标」的换算）、把选择存住。
 *
 * ⚠️ 切换**只改一个 CSS 变量**：不重新取数、不读盘、无请求 —— 纯重排。
 * ⚠️ 别在任何 CSS 里再写死 6/8/12：列数一变就会漏一处。
 */
const density = ref<Density>(loadDensity());
const gridCols = computed(() => colsOf(density.value));
watch(density, d => saveDensity(d));

/**
 * 整块内容被换掉的那一帧，让网格**溶解进来**（机制与取舍见 `./gridDissolve.ts`）。
 *
 * 只挂两个源，**刻意不含 `searchText`**：筛选是**每个按键**都换一次内容，
 * 在按键频率上做任何过渡都只会变成闪烁 —— 搜索就该是瞬时的。
 * 这里两个源都对应"用户主动跳到一个新地方"：`dataSource` 换 = 换层/首屏铺满，
 * `gridCols` 变 = 切密度档（纯重排，不取数）。
 *
 * `flush: 'post'`：必须在新 DOM 就位、但**还没上屏**的那一帧起跑，
 * 否则先看到一帧硬切再开始淡入，等于没做。
 */
// 补图打补丁（`isThumbPatch`）不是换屏：它每秒换一次 dataSource，若也走溶解
// 就是整块网格每秒淡入一次 = 满屏闪；只有换屏 / 切密度档才该有这次溶解入场。
watch([dataSource, gridCols], ([src, cols], [, prevCols]) => {
    if (cols === prevCols && isThumbPatch(src)) return;
    dissolveGrid(imageBox.value);
}, { flush: 'post' });

// ── 网格选择器域接线（方向键 / 回车）───────────────────────────────────────
// ⚠️ **必须排在 `usePreview` 之前**：下面 `usePreview` 要拿本块的两个回调
//（`focusCursor` 与 `syncCursor`）。而本块反过来需要 `previewOpen` ——
//那个用**函数** `() => previewOpen.value` 传（不是 `Ref`），所以它在声明之前
// 写成也没问题：按键一定发生在挂载之后，那时 `previewOpen` 早已初始化。
// ⇒ 这不是"侥幸"，是 `useVirtualGridCursor` 的 `isPreviewOpen` 入参**只能**收函数的原因
// （传 `Ref` 会拿到创建那一刻的快照恒为 `false`，于是"预览开着时回车要 bail"
//   静默失效、且没有任何报错）。
const gridDataVersion = computed(() => {
    const first = fileList.value[0];
    return `${currentPath.value}:${fileList.value.length}:${fileDataSeq.value}:${gridCols.value}:${sortMode.value}:${searchText.value}:${first ? itemKeyOf(first) : ''}`;
});

const {
    cursorKey,
    focusCursor, revealCursor, setCursorKey, refreshMark: refreshCursorMark, onGridLayoutChange,
    restoreView, noteIntent, dispose: disposeGridCursor,
} = useVirtualGridCursor({
    fileList, keyOf,
    indexOfKey: (k: string) => fileIndexByKey.value.get(k) ?? -1,
    gridRef: fileGridRef,
    isPreviewOpen: () => previewOpen.value || detailOpen.value,
    // 扫描动效期间连方向键也让出去：遮罩底下那层网格是糊的，
    // 这时候还能用方向键挪光标、滚列表，只会让画面更乱。
    isActive: () => pageActive.value && !glow.value,
    onConfirm: onCursorConfirm,
    onPreview: (item) => void onPreviewClick(item),
    onContextMenu: onGridContextMenuKey,
    dataVersion: gridDataVersion,
});

// ── 预览域接线 ───────────────────────────────────────────────────────────────
// 整块搬进 ./usePreview.ts：它是本文件里最独立的一个域（只靠几个依赖进来，
// 不反向写任何外部状态），后续给预览加花样有个自己的家。
//
// ⚠️ `syncCursor` / `revealCursor` 指向上面那块：网格选择器归 `useVirtualGridCursor` 管，
//    本模块只**单向**同步过去，不持有 `cursorKey`（理由见 usePreview 文件头）。
// ⚠️ 渲染落点是模板里的 `<WorkPreviewOverlay>`（2026-11-27 起是自绘浮层，样式在组件内）。
const resolveFocusKey = (target: string): string => {
    const exact = fileList.value.find(it => keyOf(it) === target);
    if (exact) return keyOf(exact);
    const low = target.replace(/\\/g, '/').toLowerCase();
    const byPath = fileList.value.find(it =>
        it.dir.replace(/\\/g, '/').toLowerCase() === low
        || fullPathOf(it).replace(/\\/g, '/').toLowerCase() === low,
    );
    return byPath ? keyOf(byPath) : target;
};

/**
 * 单击封面（2026-11-29 再定）：**一律进详情浮层**，有资料就显示资料、没有就显示"暂无"。
 *
 * 为什么不再分叉（原来是"有资料⇒详情 / 没资料⇒直接看图"）：
 *   那样同一个"没资料的片"会有两套渲染 —— 单击进预览层（图占满、自带一层淡入）、
 *   在详情里用方向键翻到它却停在详情层（左图右栏）—— 同一部片两种样子，
 *   过渡和布局都不一样（2026-11-29 主人：「之前不是说好了吗要一致」）。
 *   现在入口只有一个：`openDetail`；大图是"在详情里点封面"才进的那一层。
 *   资料栏由底部按钮控制显隐，没有资料时那里是空态而不是整块消失。
 */
const onPreviewClick = async (item: WiredFileInfo) => {
    if (performance.now() < navClickLockedUntil) return;
    if (picking.value) return;
    // 目录不是作品（服务端位置索引只从 work / 裸视频派生）⇒ 不发 work 查询、不进详情，
    // 手上要看的仍然是它的脸（大图预览）。见 `pathOf` 的空串口径。
    if (item.type === 'folder') {
        openPreview(item);
        return;
    }
    // 点卡时手上就有路径，直接查；查的这段时间若又来了别的查询（连翻停稳补查），以最新的为准
    const target = pathOf(item);
    if (await preloadPreviewWork(target || null)) {
        // 这条路径刚查过了 ⇒ 让下面的 watcher 别再发第二次
        loadedWorkPath = target;
        burstWorkDirty = false;
    }
    // 序号过期（期间有更新的查询）：一个字都不记，交给 watcher 重新查一次，别把错资料当成查过了
    // 条目不在可翻页序列里（没有图）时才退回看图，别让点击落空
    if (!openDetail(item)) openPreview(item);
};

const previewApi = usePreview({
    fileList, keyOf, displaySrcOf, previewUrlOf, picking,
    syncCursor: setCursorKey,
    // 关预览（Esc / 点图外）：翻页只同步不滚动 ⇒ 高亮可能在视口外，
    // 所以既要滚回来，也要用同一份蒙层告诉用户"回到这里了"。
    revealCursor: () => { if (cursorKey.value) revealCursor(cursorKey.value); },
});
const {
    openPreview, closePreview, locateInGrid, goStep: stepPreview,
    openDetail, closeDetail,
    previewKey, previewFile, previewIndex, previewOpen, detailOpen, total: previewTotalRef,
    bursting, burstChain, burstDir, stepSeq, currentSrc, zoomScale, zoomIn, zoomOut, resetZoom, dispose: disposePreview,
} = previewApi;

/** 图上那张（模板要 src 字符串，不是 ref） */
const previewSrc = computed(() => currentSrc.value);
const previewTotal = computed(() => previewTotalRef.value);

/** 工具栏缩放：-1 / 0 / 1 三档语义（0 = 复位到 100%） */
const onPreviewZoom = (dir: number) => {
    if (dir === 0) resetZoom();
    else if (dir > 0) zoomIn();
    else zoomOut();
};

/**
 * 作品在盘上的**完整位置**（在线盘是绝对路径、离线盘是只读锚点）→ `/library/work?path=`。
 *
 * ⚠️ 为什么交给服务端按位置查（而不是前端自己解析番号）：`路径 → serial` 的换算要盘表，
 *    `parseTitle` 也只有一份（L2 识别器）。前端再写一遍 = 两套口径。
 * ⚠️ 也**不再**由前端算 serial：那要多一步"当前目录 → 盘符 → serial"的猜测，
 *    猜错一位就静默查不到（2026-11-28 之前就是这样，资料栏一直是空的）。
 *
 * 路径口径只此一份：
 *   · `work`（折叠卡）⇒ `dir` **就是**作品文件夹（`handleCover` 的 storeDir）
 *   · 裸视频 / 图片 ⇒ 含文件名的完整路径
 *   · `folder` ⇒ **不是作品**，返回空串（不查资料、不发 `/library/work` 请求）
 */
function pathOf(f: WiredFileInfo | undefined): string {
    if (!f || f.type === 'folder') return '';
    if (f.type === 'work') return f.dir || '';
    return `${f.dir ? `${f.dir}/` : ''}${f.name}${f.ext ? `.${f.ext}` : ''}`;
}

const previewPath = computed(() => pathOf(previewFile.value));

const {
    work: previewWork,
    loading: detailLoading,
    actorEditor,
    metaEditor,
    keysPaused,
    load: loadWorkByPath,
    preload: preloadPreviewWork,
    openActorEditor,
    reloadDetail: reloadPreviewDetail,
} = useWorkDetailSession({
    fetcher: fetchWorkByPath,
});

/**
 * 上一次装载资料对应的位置。
 * 用处：单击点卡时已经查过一次，`previewKey` 随后才变 ⇒ 那个 watcher 不该再查一次
 * （重复请求事小，把刚装好的资料清空、画面闪一下"正在读资料…"事大）。
 */
let loadedWorkPath = '';

/**
 * 连翻期间被跳过的资料查询。停稳后补一次 —— 见 `usePreview` 的 `bursting`。
 * `true` 表示"手上这张还没查过"，不是"有请求在飞"。
 */
let burstWorkDirty = false;

async function loadPreviewWork() {
    const fullPath = previewPath.value;
    loadedWorkPath = fullPath;
    await loadWorkByPath(fullPath || null);
}

/**
 * 「该给手上这张查资料了」的**唯一出口**：打开、翻页、停稳后补查全走它。
 * 连翻期间不查（只记 dirty），停稳时由 `watch(bursting)` 补这一次。
 */
function ensureWorkLoaded() {
    if (!previewOpen.value && !detailOpen.value) return;
    if (previewPath.value && previewPath.value === loadedWorkPath) {
        burstWorkDirty = false;
        return;
    }
    burstWorkDirty = false;
    void loadPreviewWork();
}

// 换一条就换一份资料（打开、翻页、换屏都覆盖：previewKey 是唯一真相）
watch(previewKey, () => {
    if (!previewOpen.value && !detailOpen.value) return;
    if (bursting.value) {
        // 连翻中：不查、不渲染，只记一笔；停稳后一次补齐
        burstWorkDirty = true;
        return;
    }
    ensureWorkLoaded();
});

/** 停稳（`bursting` 落回 false）时把连翻期间跳过的查询补上，只补一次 */
watch(bursting, (b) => {
    if (b) return;
    const dirty = burstWorkDirty;
    burstWorkDirty = false;
    if (dirty) ensureWorkLoaded();
});

function currentFileHistoryTarget(): HistoryTarget {
    const cur = nav.current.value ?? homeEntry();
    // 四样状态只有 `navSnapshot` 一份来源（见它的注释），这里只补路径/mode 这些节点身份
    return {
        kind: 'files',
        payload: { ...cur, ...navSnapshot() },
    };
}

function pushPortalToLibrary(payload: LibraryHistoryPayload) {
    closePreview();
    closeDetail();
    globalHistory.pushPortal(
        'files',
        currentFileHistoryTarget(),
        'library',
        { kind: 'library', payload },
    );
    void router.push('/library');
}

/** 演员 chip：建立跨页传送边，跳到「片库」页并打开这位演员 */
const jumpToActor = (actorId: string) => {
    if (!actorId) return;
    pushPortalToLibrary({
        tab: 'actors',
        filterJson: serializeLibraryFilter({}),
        actorId,
        scrollY: 0,
        cursorKey: '',
    });
};

/** 元数据条件传送：建立跨页传送边，跳到「片库 · 作品」并以单一条件筛选 */
const jumpToLibraryFilter = (filter: LibraryFilterState) => {
    pushPortalToLibrary({
        tab: 'works',
        filterJson: serializeLibraryFilter(filter),
        scrollY: 0,
        cursorKey: '',
    });
};

/** 位置行「定位」：关闭预览并在文件页定位该作品文件（判定与文案见 `locationTarget.ts`） */
const locateWorkLocationInFiles = (loc: WorkLocationRow) => {
    locateInFiles(loc, {
        beforeNavigate: () => {
            closePreview();
            closeDetail();
        },
        navigate: (target) => void openHistory(target.path, target.focusKey),
    });
};

/**
 * 两个浮层（详情 / 放大）共用同一组资料卡事件 —— 点标签/厂商/系列/年份/导演跳片库筛选。
 * 之前 7 条 handler 在两个浮层各写一遍、逐字相同，改一处必忘另一处。
 */
const metaPanelHandlers = {
    onOpenActor: jumpToActor,
    onClickTag: (v: string) => jumpToLibraryFilter({ tags: { values: [v], mode: 'all' } }),
    onClickStudio: (v: string) => jumpToLibraryFilter({ studios: [v] }),
    onClickSeries: (v: string) => jumpToLibraryFilter({ series: [v] }),
    onClickYear: (v: string) => jumpToLibraryFilter({ years: [v] }),
    onClickDirector: (v: string) => jumpToLibraryFilter({ directors: [v] }),
    onLocateInFiles: locateWorkLocationInFiles,
    onRefreshWork: loadPreviewWork,
};

const {
    pickedCount, isPickable, isPicked, onItemClick,
    clearPicked, enterPick, exitPick, openFaces,
} = usePickMode({
    picking,
    keyOf,
    focusCursor,
    // 选中的位置交给既有的补封面弹窗（展开 → 抓取 → 写入，整条链路零改动）
    // 第三个参数是"站在哪"，面板拿它推盘。换封面同样要带 —— 不带就是空盘（2026-11-29 修）
    openFacesModal: (picks) => assistantModal.value?.setShowModal(true, picks, currentPath.value),
});

const gridSlotVersion = computed(() =>
    `${picking.value ? 1 : 0}:${pickedCount.value}:${opening.value}:${plMemberSeq.value}`,
);

const onKeyup = (e: KeyboardEvent) => {
    // ⚠️ 本页被 KeepAlive 缓存、退到后台时，window 上的监听仍然挂着。
    // 少了这一行，在清单页按 S / F5 / D 会去改**文件页**的搜索词、甚至重读盘。
    if (!pageActive.value) return;
    // 扫描动效（5 秒）期间不接单键：那时按 F5 / S / D 打的都是遮罩背后那一屏
    if (glow.value) return;

    // ⚠️ 用共用的 `isGridKeyBlocked` 而不是原来那句 `e.target !== document.body`：
    // 它是后者的**超集**（多一条 `contenteditable`）。方向键那边也用同一个函数，
    // 于是"什么键归网格"这件事**只有一处定义**（见 `utils/index.ts` 的完整注释：
    // 那里说明了为什么不能改成 DOM 类名探测）。
    if (isGridKeyBlocked(e)) return;

/**
 * 预览层开着时：`Enter` = 定位，其余单键全短路（否则 S/D/Backspace/F5 会打到背后那一屏）。
 * ⚠️ `←/→`、`Esc` 由 naive-ui 自己管；方向键/回车已被 `useVirtualGridCursor` 在 keydown 挡掉。
 * ⚠️ 这里用 keyup（naive 与网格都用 keydown，不会互相吃掉）；
 *    `e.repeat` 必须挡（长按回车实测 1 秒 33 次 keyup ⇒ 定位 33 次，画面抽搐）。
 */
    if (previewOpen.value) {
        // 演员编辑弹窗开着时 Enter 不是"定位"：它可能是在按钮上确认 —— 别把背后那一屏换掉
        if (!actorEditor.value.show && !metaEditor.value && e.key === 'Enter' && !e.repeat) locateInGrid();
        return;
    }

    /**
     * 有浮层开着时，Esc 与 Backspace 只用来关掉它 —— 分层消费，浮层不在了才轮到导航。
     * 判据是"有没有浮层开着"，不是"按了哪个键"：两个小浮层没有专属键，Backspace 也必须能关。
     * ⛔ 不做 DOM 探测（body 里找 .n-popover）：显隐与类名归 naive 管，探测它等于抄它的实现。
     */
    if (popover.value.visible || ctxMenu.value.visible || plPicker.value.visible) {
        if (e.key === 'Escape') {
            e.preventDefault();
            if (popover.value.visible) closeFileList();
            if (ctxMenu.value.visible) closeCtxMenu();
            if (plPicker.value.visible) plPicker.value.visible = false;
        }
        return;
    }

    if (picking.value) {
        if (e.key === 'Escape') {
            exitPick();
            return;
        }
        if (e.key.toUpperCase() === 'S' || e.key.toUpperCase() === 'D') return;
        if (e.altKey && e.key === 'ArrowUp') return;
    }

    if (e.altKey && e.key === 'ArrowUp') {
        e.preventDefault();
        goParent();
    } else if (e.key.toUpperCase() === 'S') {
        openSearch();
    } else if (e.key.toUpperCase() === 'D') {
        folderSelector.value!.handleClick();
    }
};

/** 协同 ShellHeader 全局快捷键：保留 glow / 预览 / 详情 / 编辑弹窗 / 重命名 / popover / ctxMenu / picking 守卫 */
const hasBlockingOverlay = () =>
    Boolean(glow.value || previewOpen.value || detailOpen.value || keysPaused.value || renameModal.value.visible || showAvatarModal.value);

registerHeader('files', {
    title: '文件',
    onRefresh: () => onRefresh(),
    canRefresh: computed(() => !scanning.value && !readOnlyLevel.value && !playlistLevel.value),
    onBackShortcut: () => {
        /**
         * 失活瞬间（路由已切、本页还没 `onActivated`）**不拦**：`return true` 会把
         * 这一次后退吃掉且什么都不做 —— 正是本函数下面那段注释要消灭的"静默失效"。
         */
        if (!pageActive.value) return false;
        /**
         * ⚠️ **每个 `return true` 必须伴随一次实际动作**：这里的返回值语义是
         * "这一步后退我消费了"。原来 `hasBlockingOverlay()` 一成立就 `return true` 却什么都不做
         * ⇒ 开着预览/详情/重命名时按 `Alt+←` 静默无响应，看起来就是"全局快捷键失效"。
         * 判据改成"能关得掉才拦"，关不掉的（glow 扫描动效等）一律放行给历史。
         */
        if (popover.value.visible) {
            closeFileList();
            return true;
        }
        if (ctxMenu.value.visible) {
            closeCtxMenu();
            return true;
        }
        if (plPicker.value.visible) {
            plPicker.value.visible = false;
            return true;
        }
        if (picking.value) {
            exitPick();
            return true;
        }
        if (renameModal.value.visible) {
            renameModal.value.visible = false;
            return true;
        }
        if (showAvatarModal.value) {
            showAvatarModal.value = false;
            return true;
        }
        if (previewOpen.value) {
            closePreview();
            return true;
        }
        if (detailOpen.value) {
            closeDetail();
            return true;
        }
        return false;
    },
    // 浮层里不换屏、不重建数据（理由见 `useShellHeader` 的 `onForwardShortcut` 注释）
    onForwardShortcut: () => Boolean(
        pageActive.value && (hasBlockingOverlay() || popover.value.visible || ctxMenu.value.visible || plPicker.value.visible || picking.value),
    ),
    onRefreshShortcut: () => Boolean(
        pageActive.value && (hasBlockingOverlay() || popover.value.visible || ctxMenu.value.visible || plPicker.value.visible),
    ),
});

/**
 * 鼠标点过按钮后摘掉焦点：否则焦点残留，之后按回车会被当成"再点一次那个按钮"。
 * ⚠️ 三条限定：`e.detail === 0` 跳过（键盘触发的 click，焦点要留给无障碍）；
 *    只对 `<button>` 摘；`setTimeout 0` 等本次 click 处理跑完再摘。
 */
const onDocClickBlurButton = (e: MouseEvent) => {
    if (e.detail === 0) return;
    const btn = (e.target as HTMLElement | null)?.closest('button');
    if (btn) window.setTimeout(() => (btn as HTMLElement).blur(), 0);
};

onMounted(() => {
    window.addEventListener('keyup', onKeyup);
    document.addEventListener('click', onDocClickBlurButton, true);
    if (atHome.value) nav.markShown();
    // 首页盘列表：一次 `/getDisks`，**零读盘**（见 useHomeDisks 文件头）。
    // 取不到也只是没有卡片，不影响别的功能。（首页那条导航条目已在 setup 期补过，这里不再补。）
    void reloadHome();
    // 收录索引（2026-10-21 清单）：网格星标与「加入清单」选单 ✓ 的数据源。
    // 失败不打扰启动 —— 星标只是不显示，清单功能要等用户点进去才用得上。
    void refreshIndex().catch(() => undefined);
    // 主进程的移动硬盘插拔通知（事件驱动，零轮询 —— 见 electron/main/diskWatch.ts）
    ipcRenderer.on('ff-disks-changed', onDisksChangedIpc);
    ipcRenderer.on('ff-device-change', onDeviceChangeIpc);
});

// 必须写在 setup 顶层。注册在 onMounted 回调**内部**的 onUnmounted 永远不会被调用 ——
// 本次生命周期早过了注册窗口，结果是 keyup 监听永久留在 window 上。
// HistoryTable 那边修过一次，这里是漏网的那处。
onUnmounted(() => {
    clearThumbPrefetch('file-finder');
    window.removeEventListener('keyup', onKeyup);
    document.removeEventListener('click', onDocClickBlurButton, true);
    ipcRenderer.off('ff-disks-changed', onDisksChangedIpc);
    ipcRenderer.off('ff-device-change', onDeviceChangeIpc);
    // 预览层那个"停住 0.3s 才换清晰版"的挂起计时器：组件没了就别再起来
    disposePreview();
    // 网格选择器：摘掉它的 keydown（方向键/回车）与 resize 监听。
    // ⚠️ **必须摘**：留着就是"看不见的全局监听" —— 组件没了还在拦方向键。
    disposeGridCursor();
});

/**
 * 进到首页就重取一次盘列表。
 *
 * ⚠️ 2026-11-30 补的缺口：首页数据原来只有三个触发点 —— 冷启动挂载、从别的**路由**回来
 * （`onActivated`）、插拔盘（`onDisksChanged`）。但"首页 → 进某块盘 → 扫完 → 按 Back 退回首页"
 * 全程都在**同一条路由**里：`onActivated` 不触发 ⇒ 卡片上的目录数、以及那张
 * 「顶层目录」下拉全是扫描前的快照，而且页面上没有任何入口能让它更新。
 *
 * 判据取"首页成为当前屏"这一件事，不逐个去挂"扫描完成 / 缓存记录增删"的钩子 ——
 * 后者每新增一个改缓存的入口就复发一次（与本页"同一件事只有一处实现"同一条纪律）。
 * 代价：`/getDisks` 一次进程内聚合（零读盘），与 `onActivated` 那条完全同价。
 */
watch(atHome, (now) => {
    if (now) void reloadHome();
});

/**
 * 路由切回本页时：恢复键盘 + 消费"跨页跳转"的意图。
 *
 * ⚠️ 为什么不用 props 传：现在两侧是**两条路由**，没有父子关系；
 * 一份模块级的 `pendingTarget` 比"把状态提到 router 的 meta 里"更直白，
 * 也不会在刷新后留下一条过期意图（取一次就清空）。
 */
onBeforeRouteLeave(() => {
    if (pageActive.value && imageBox.value) {
        lastScrollY = imageBox.value.scrollTop;
        nav.freeze({
            scrollY: lastScrollY,
            searchText: searchText.value,
            cursorKey: cursorKey.value,
            flat: isFlatView.value,
        });
    }
});

onActivated(async () => {
    pageActive.value = true;
    // 从别的页回来时栈里可能还是空的（本页首次挂载前就被路由切走过）—— 补一条首页。
    ensureHome();
    const t = consumeTarget();
    if (t) {
        nav.unfreeze();
        if (t.kind === 'path') openHistory(t.path, t.focusKey, t.fromRoute);
        else enterPlaylist(t.id, t.name, t.fromRoute);
        return;
    }
    if (await flushPendingRestore()) return;
    // 左轨切回：Chromium 在 KeepAlive 移出 DOM 时会将 scrollTop 归零，需用冻结快照还原
    const savedScrollY = nav.current.value?.scrollY ?? lastScrollY;
    await nextTick();
    if (pageActive.value && fileGridRef.value) {
        fileGridRef.value.syncMeasure();
        // 滚动 + 光标环一起还原（与片库同一个实现）：数据若在这次回页被重建，
        // `restoreView` 会等新行挂上再把环打回去，而不是只恢复位置。
        void restoreView({ scrollY: savedScrollY, cursorKey: cursorKey.value });
        lastScrollY = savedScrollY;
    }
    nav.unfreeze();
    nav.markShown();
    if (atHome.value || readOnlyLevel.value) {
        // 只读层也要重取：若离开期间盘已插上，homeDisks 变化会触发 syncAnchoredLevel 自动升回实时
        void reloadHome();
    } else if (!playlistLevel.value && !readOnlyLevel.value && !isFlatView.value) {
        const modeNow = currentMode.value;
        const pathNow = currentPath.value;
        void syncCacheStatus(pathNow, modeNow).then(() => {
            if (pageActive.value && currentPath.value === pathNow && currentFolderCached.value === false && !scanning.value && !loading.value) {
                void revalidateFolderView(pathNow, modeNow, { force: true });
            }
        });
    }
});

onDeactivated(() => {
    pageActive.value = false;
    clearThumbPrefetch('file-finder');
    clearThumbReveal();
    nav.freeze({
        scrollY: lastScrollY,
        searchText: searchText.value,
        cursorKey: cursorKey.value,
        flat: isFlatView.value,
    });
    closePreview();
    closeDetail();
});


/**
 * 实时路径的盘符（`E:/x` → `E`）。锚点不会走这里 —— 它开头的 `#` 匹配不上。
 * 解析**实时路径**是渲染层本来的活（面包屑就在做），不违反"不解析锚点"那条约定。
 */
const driveLetterOf = (path: string): string => {
    const m = /^([A-Za-z]):/.exec(path);
    return m ? m[1].toUpperCase() : '';
};

/** 实时路径 → 只读锚点。盘拔掉之后把这一屏降级用（服务端只查一个内存 Map，**零读盘**）。 */
const getAnchor = async (path: string): Promise<string> => {
    try {
        const data = await fetchAnchorOf(path);
        return data?.anchor || '';
    } catch {
        return '';
    }
};

/**
 * 换掉**当前这一屏**的地址。**替换**而不是 push —— 用户眼里还是同一层，只是地址变了。
 *
 * 拔盘降级 / 插盘升级是同一件事的两个方向 ⇒ 只留这一份实现。各写一次的话，
 * 迟早有一处忘了跟 `fetchFolder`（那一屏就变成"地址换了、内容还是旧的"）。
 */
const swapTopPath = async (path: string, top: NavEntry) => {
    nav.replaceCurrent({ path });
    void syncCacheStatus(path, top.mode);
    await fetchFolder(path, top.mode, { noSave: top.noSave });
};

/**
 * 只读层复核：这一屏算不算"离线"，取决于**那块盘此刻在不在**，不是"当初是怎么打开的"。
 *
 * ⚠️ 判据与换算都走 `resolveLivePath`（只认 `homeDisks` = `/getDisks` 的 `online`）：
 *    卡片上的绿点、面包屑里的「离线 · X」、这一屏能不能升回实时 —— 三处读**同一份**盘表。
 *    各用各的判据就会出现"卡片说在线、面包屑说离线"（2026-11-30 业主报的那条）。
 *
 * ⚠️ 为什么不能只在插拔事件里升级一次（原来的做法）：那个事件是**瞬时**的 ——
 *    IPC 丢了 / 监听还没挂上 / 事件到来时他不在只读层，就永久错过，之后再没有任何入口复核。
 *    ⇒ 现在"每次进屏 + 每次盘表刷新"都复核一次，插拔事件只负责把盘表刷新（见 `onDisksChanged`）。
 */
const syncAnchoredLevel = async () => {
    const p = currentPath.value;
    if (!isReadOnlyPath(p)) return;
    const top = nav.current.value;
    if (!top) return;
    const live = await resolveLivePath(p);
    // 盘不在线（地址没变）/ 解析期间他切屏了 ⇒ 什么都不做，别把别的屏顶掉
    if (live.path === p || currentPath.value !== p) return;
    await swapTopPath(live.path, top);
    notify('success', '已切换到实时内容', '这块盘在线，这一屏改读盘上的实际内容', { silent: true });
};

/**
 * 进屏 / 盘表刷新之后复核一次只读层。
 * ⚠️ 必须连 `homeDisks` 一起 watch：插盘时他可能停在别的页面上，`currentPath` 没变，
 *    只 watch 路径就永远等不到那次复核，只能等他碰巧再导航一次。
 */
watch([currentPath, homeDisks], () => { void syncAnchoredLevel(); });

/**
 * 主进程报「盘列表变了」：【插】只读层→自动切实时；【拔】实时层→自动降级成只读锚点。
 * ⚠️ 拔盘不降级的话列表靠内存看着正常，但一刷新就 offline、双击也打不开；
 *    降级后服务端走 `findCache`，**零读盘**。
 * ⚠️ 两条路都不解析锚点内容（只有服务端有 serial→盘符 映射），
 *    靠 `/resolveAnchor` 与 `/anchorOf` 转换；渲染层对锚点只认「# 前缀」。
 */
const onDisksChanged = async (disks: { serial: string; drive: string }[]) => {
    // 2026-10-21 清单屏：插拔盘只影响"条目在线/离线"与星标 key 的当前形态
    // ⇒ 重取清单 + 刷新收录索引。静默 —— 徽标翻转本身即反馈（不像目录屏那样弹通知，
    // 那一侧是因为"列表内容降级"需要解释，这里没有内容丢失）。
    const topPl = nav.current.value?.pl;
    if (topPl) {
        try { await refreshIndex(); } catch { /* 索引刷新失败不挡着重取清单 */ }
        // await 期间可能已切走 / 换了清单：旧闭包不得把新屏顶回这张清单
        if (nav.current.value?.pl?.id !== topPl.id) return;
        await fetchPlaylistItems(topPl.id);
        if (previewOpen.value || detailOpen.value) void reloadPreviewDetail();
        return;
    }

    /**
     * 盘表是"在线 / 离线"的**唯一判据** ⇒ 先刷到最新，再让当前屏按它复核。
     * 首页靠这一步换卡片，只读层靠它拿到"盘已经回来了"这个事实。
     */
    await reloadHome();
    // 打开着的详情/预览浮层自带一份 work 快照（`locations[].online`），不重取的话
    // 底下的列表已经刷新、浮层里的"离线"标记和打开/定位按钮却还是旧的
    if (previewOpen.value || detailOpen.value) void reloadPreviewDetail();

    // 首页：卡片已经随上面那次重取换新，没有"当前这一屏"要处理。
    // ⚠️ 判据必须是 `atHome`：首页现在**也有** `nav.current`（常驻第 0 条），
    //    靠 `!top` 判会让下面的盘符解析拿到 `@home` 而静默返回。
    if (atHome.value) return;
    const top = nav.current.value;
    if (!top) return;

    if (!isReadOnlyPath(top.path)) {
        // ── 拔盘：盘符没了就降级成只读 ──────────────────────────────────
        const letter = driveLetterOf(top.path);
        if (!letter) return;                                  // UNC / 网络位置：没有"拔盘"这回事
        if (disks.some((d) => d.drive === letter)) return;     // 这块盘还在，不关我们的事
        const anchor = await getAnchor(top.path);
        if (!anchor) return;                                  // 从没扫到过这个盘符 ⇒ 没缓存可用，保持原样
        // await 期间已切屏/后退：别拿旧锚点改写当前节点（swapTopPath 会改写"当前屏"条目）
        if (nav.current.value !== top || currentPath.value !== top.path) return;
        await swapTopPath(anchor, top);
        notify('warning', '这块盘已拔出', '已切换到缓存内容，缩略图仍可用', { silent: true });
        return;
    }

    // ── 插盘：盘回来了就切实时（与"进屏复核"共用同一份实现）────────────
    await syncAnchoredLevel();
};

/** 插拔音走**设备消息**（主进程 `ff-device-change`），不走盘列表差分：
 *  盘列表要等系统挂好卷才变（实测 ~1.2s），拿它触发音效必然比手上的动作晚半拍到一秒多。 */
const onDeviceChangeIpc = (_e: unknown, dir: 'in' | 'out') => {
    playSfx(dir === 'in' ? 'drive-in' : 'drive-out');
};

/** IPC 监听器的**稳定引用**：`off` 必须拿到同一个函数，否则卸不掉、组件重建后会重复响应 */
const onDisksChangedIpc = (_e: unknown, disks: { serial: string; drive: string }[]) => {
    void onDisksChanged(disks || []);
};

</script>

<style lang="less" scoped src="./styles/shell.less"></style>
<style lang="less" scoped src="./styles/header.less"></style>
<style lang="less" scoped src="./styles/grid.less"></style>
<style lang="less" scoped src="./styles/list.less"></style>
<style lang="less" scoped>
.ff-rename-body {
    display: flex;
    flex-direction: column;
    gap: 8px;
}

.ff-rename-hint {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.ff-rename-footer {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
}
</style>