<template>
    <div class="rules-wrap">
        <RuleSiteList :rules="rules" :active-id="draft.id" @select="confirmSelectRule" @create="confirmNewRule"
            @toggle="toggleRule" @remove="removeRule" @move="moveRule" />

        <section class="rules-main">
            <!-- 顶部固定栏：拆分「编辑提交（保存/还原）」与「调试工具条」，避免保存按钮换行掉落 -->
            <div class="editor-head">
                <div class="editor-bar">
                    <div class="editor-id">
                        <span class="editor-name">{{ draft.name || draft.id || '新建站点' }}</span>
                        <span v-if="isDirty" class="dirty-tag">未保存</span>
                    </div>
                    <div class="editor-acts">
                        <n-button v-if="isDirty && !isNew" size="small" quaternary title="放弃未保存修改"
                            @click="resetDraft">
                            <template #icon><n-icon><RefreshOutline /></n-icon></template>
                            还原
                        </n-button>
                        <n-button size="small" type="primary" :disabled="!saveReady" :loading="saving" @click="save">
                            <template #icon><n-icon><SaveOutline /></n-icon></template>
                            保存
                        </n-button>
                    </div>
                </div>
                <div class="debug-bar">
                    <span class="debug-lbl">调试番号</span>
                        <n-input ref="queryInputRef" v-model:value="testQuery" class="query-input"
                            :input-props="{ 'aria-label': '调试番号' }" placeholder="如 TST-001" />
                    <n-button v-if="running" size="small" type="warning" @click="cancelTest">取消试跑</n-button>
                    <n-button v-else size="small" secondary :disabled="!draft.detailUrl || !testQuery"
                        @click="runTest">
                        <template #icon><n-icon><PlayOutline /></n-icon></template>
                        试跑
                    </n-button>
                    <n-checkbox v-model:checked="showWindow" class="no-wrap">显示窗口</n-checkbox>
                    <n-button size="small" secondary :disabled="!draft.detailUrl" @click="openTarget">
                        <template #icon><n-icon><OpenOutline /></n-icon></template>
                        打开页面
                    </n-button>
                    <n-button v-if="pageId" size="small" secondary @click="useAsTemplate">
                        <template #icon><n-icon><LinkOutline /></n-icon></template>
                        提取模板
                    </n-button>
                </div>
            </div>

            <!-- 试跑结果就近回显在工具栏下方，无需上下翻找 -->
            <RuleTestResult :last="last" :challenging="challenging" @challenge="challengeAndRetry"
                @clear-session="clearSiteCookies" @takeover="takeoverNow" @close="last = null" />

            <!-- 第 1 步：入口 -->
            <div class="rule-card">
                <div class="step-head">
                    <span class="step-badge">1</span>
                    <span class="step-title">入口地址</span>
                    <span class="step-sub">配置站点名称与打开作品页的地址规则</span>
                </div>

                <div class="field-grid">
                    <div class="field-col">
                        <label class="field-lbl">站点 ID（唯一标识）</label>
                        <n-input v-if="isNew" v-model:value="draft.id" placeholder="英文标识，如 mysite（保存后不可改）"
                            :input-props="{ 'aria-label': '站点 ID' }" />
                        <n-input v-else :value="draft.id" readonly :input-props="{ 'aria-label': '站点 ID' }" />
                    </div>
                    <div class="field-col">
                        <label class="field-lbl">显示名称</label>
                        <n-input v-model:value="draft.name" placeholder="列表里看到的名字，如 JavBus"
                            :input-props="{ 'aria-label': '显示名称' }" />
                    </div>
                </div>

                <div class="field-col mt">
                    <label class="field-lbl">地址模板（用 {q} 表示番号位置）</label>
                    <div class="row">
                        <n-input v-model:value="draft.detailUrl"
                            :input-props="{ 'aria-label': '地址模板' }"
                            placeholder="例如 https://www.javbus.com/{q}（若要先站内搜索，填首页地址即可）"
                            @blur="autoFillId" />
                        <n-select v-model:value="inserting" :options="VAR_OPTIONS" placeholder="插入变量"
                            :input-props="{ 'aria-label': '插入变量' }"
                            style="width: 176px; flex: 0 0 176px" @update:value="insertVar" />
                    </div>
                    <div v-if="urlPreview" class="url-preview">
                        实际访问：<span>{{ urlPreview }}</span>
                    </div>
                </div>

                <div class="row mt">
                    <span class="lbl">默认番号格式</span>
                    <n-select v-model:value="draft.queryTransform" :options="TRANSFORM_OPTIONS"
                        :input-props="{ 'aria-label': '默认番号格式' }"
                        style="width: 150px; flex: 0 0 150px" />
                    <span class="note">仅对普通 {q} 生效；若地址中已使用 {q|...} 变体，则按该变体处理</span>
                </div>
            </div>

            <!-- 第 2 步：动作 -->
            <div class="rule-card">
                <div class="step-head">
                    <span class="step-badge">2</span>
                    <span class="step-title">站内动作</span>
                    <span class="step-sub">可选：若必须先在站内搜索框输入再点击进入详情页，可在此录制步骤</span>
                </div>
                <div class="row">
                    <n-button size="small" secondary :loading="recording" :disabled="!draft.detailUrl"
                        @click="recordSteps">
                        <template #icon><n-icon class="rec-dot"><RadioButtonOnOutline /></n-icon></template>
                        {{ recording ? '正在录制…' : '录一遍操作' }}
                    </n-button>
                    <n-button v-if="recording" size="small" type="warning" @click="cancelRecord">取消录制</n-button>
                    <span class="note">打开网页后像平时那样搜索一次（支持输入、点击、按 Enter），点「结束录制」即可生成步骤</span>
                </div>
                <div class="mt">
                    <RuleStepList :steps="draft.steps" />
                </div>

                <!-- 门槛：撞过的墙。撞一次记一条，下次它自己过；认不出/必须由人做的标成「交给人」 -->
                <div class="mt gate-block">
                    <div class="row">
                        <span class="lbl">门槛</span>
                        <n-button size="small" secondary :loading="takingOver" :disabled="!draft.detailUrl"
                            @click="takeoverNow">遇到拦截时点一下</n-button>
                        <n-button v-if="takingOver" size="small" type="warning" @click="cancelTakeover">取消</n-button>
                        <span class="note">年龄验证 / 登录页：在窗口里点一下要按的按钮，记住后下次不用再问</span>
                    </div>
                    <div v-if="draft.gates.length" class="gate-list">
                        <div v-for="g in draft.gates" :key="g.id" class="gate-row">
                            <span class="gate-name">{{ g.name }}</span>
                            <code class="gate-sel">{{ gateSummary(g) }}</code>
                            <span class="gate-on" :class="g.on === 'auto' ? 'is-auto' : 'is-human'">
                                {{ g.on === 'auto' ? '自动过' : '交给人' }}
                            </span>
                            <n-switch :value="g.on === 'auto'" size="small" :aria-label="`${g.name}：自动通过门槛`"
                                @update:value="setGateOn(g, $event)" />
                            <n-button size="tiny" quaternary :aria-label="`删除门槛 ${g.name}`"
                                @click="removeGate(g)">删</n-button>
                        </div>
                    </div>
                </div>
            </div>

            <!-- 第 3 步：封面提取 -->
            <div class="rule-card">
                <div class="step-head">
                    <span class="step-badge">3</span>
                    <span class="step-title">封面提取规则</span>
                    <span class="step-sub">推荐直接点选图片；按从上到下顺序尝试，命中第一张有效图即用</span>
                </div>
                <div class="row">
                    <n-button size="small" secondary :loading="picking === 'cover'" :disabled="!draft.detailUrl"
                        @click="pickField('cover')">
                        <template #icon><n-icon><ColorWandOutline /></n-icon></template>
                        点选页面图片
                    </n-button>
                    <n-button v-if="picking" size="small" type="warning" @click="cancelPick">取消点选</n-button>
                    <span class="note">{{ pickHint }}</span>
                </div>
                <div class="mt">
                    <RuleCoverList :candidates="coverCandidates" mode="cover" />
                </div>

                <!-- 其余 9 个字段：**同一个循环**渲染，不再一个个手写。
                     `actors` / `tags` 是多值字段（mode='multi'：名字 + 链接成对 / 收全部命中）。 -->
                <details class="adv-fields">
                    <summary>资料字段：标题 / 演员 / 日期 / 片长 / 导演 / 片商 / 系列 / 标签 / 简介</summary>
                    <div class="adv-block">
                        <div v-for="key in extraFieldKeys" :key="key" class="adv-field">
                            <div class="row">
                                <span class="lbl">{{ FIELD_LABELS[key] }}</span>
                                <n-button size="tiny" secondary :loading="picking === key" :disabled="!draft.detailUrl"
                                    @click="pickField(key)">点选</n-button>
                            </div>
                            <div class="mt-sm">
                                <RuleCoverList :candidates="draft.fields[key].candidates" :mode="FIELD_MODES[key]" />
                            </div>
                        </div>
                        <div class="note">
                            演员与标签是**多值**字段：一条候选会收下页面上所有命中的项；
                            演员的「链接」取同一节点上的 <code>href</code>（名字与链接成对，永不错位）。
                        </div>
                    </div>
                </details>

                <!-- 能力开关：决定了这个站会被哪条任务用到 -->
                <div class="cap-row">
                    <span class="lbl">这个站能干什么</span>
                    <n-checkbox v-for="cap in CAPABILITY_OPTIONS" :key="cap.value" class="no-wrap"
                        :checked="draft.capabilities.includes(cap.value)" @update:checked="(v: boolean) => setCap(cap.value, v)">
                        {{ cap.label }}
                    </n-checkbox>
                    <span class="note">{{ capHint }}</span>
                </div>
            </div>

            <!-- 第 4 步：演员头像检索（只有勾了「演员头像」才出现） -->
            <div v-if="draft.capabilities.includes('actor-avatar')" class="rule-card">
                <div class="step-head">
                    <span class="step-badge">4</span>
                    <span class="step-title">演员头像检索</span>
                    <span class="step-sub">搜索地址写在「入口地址」里（用 {q} 占位），这里配置结果列表怎么读</span>
                </div>
                <div class="field-grid">
                    <div class="field-col">
                        <label class="field-lbl">列表项容器</label>
                        <n-input v-model:value="draft.actorSearch.listSelector" placeholder="如 .avatar-box"
                            :input-props="{ 'aria-label': '列表项容器选择器' }" />
                    </div>
                    <div class="field-col">
                        <label class="field-lbl">项内名字</label>
                        <div class="row">
                            <n-input v-model:value="draft.actorSearch.nameSelector" placeholder="如 span"
                                :input-props="{ 'aria-label': '项内名字选择器' }" />
                            <n-input v-model:value="draft.actorSearch.nameAttr" placeholder="属性（空=文本）"
                                :input-props="{ 'aria-label': '项内名字属性' }"
                                style="width: 140px; flex: 0 0 140px" />
                        </div>
                    </div>
                    <div class="field-col">
                        <label class="field-lbl">项内头像</label>
                        <div class="row">
                            <n-input v-model:value="draft.actorSearch.avatarSelector" placeholder="如 img"
                                :input-props="{ 'aria-label': '项内头像选择器' }" />
                            <n-input v-model:value="draft.actorSearch.avatarAttr" placeholder="src|data-src"
                                :input-props="{ 'aria-label': '项内头像属性' }"
                                style="width: 140px; flex: 0 0 140px" />
                        </div>
                    </div>
                    <div class="field-col">
                        <label class="field-lbl">项内链接（可空 = 容器自己）</label>
                        <div class="row">
                            <n-input v-model:value="draft.actorSearch.linkSelector" placeholder="留空则取容器节点"
                                :input-props="{ 'aria-label': '项内链接选择器' }" />
                            <n-input v-model:value="draft.actorSearch.linkAttr" placeholder="href"
                                :input-props="{ 'aria-label': '项内链接属性' }"
                                style="width: 140px; flex: 0 0 140px" />
                        </div>
                    </div>
                </div>
                <div class="field-col mt">
                    <label class="field-lbl">已知演员主页时的头像（可选；有站点锚点时直接抓，不再搜名）</label>
                    <RuleCoverList :candidates="draft.actorSearch.profileAvatar.candidates" mode="cover" />
                </div>
            </div>
        </section>
    </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onDeactivated, onMounted, ref } from 'vue';
import { NButton, NCheckbox, NIcon, NInput, NSelect, NSwitch } from 'naive-ui';
import {
    ColorWandOutline, LinkOutline, OpenOutline, PlayOutline,
    RadioButtonOnOutline, RefreshOutline, SaveOutline,
} from '@vicons/ionicons5';
import {
    challengeAssistantRule,
    clearAssistantRuleSession,
    deleteAssistantRule,
    dryRunAssistantRule,
    fetchAssistantRules,
    openAssistantPage,
    pickAssistantField,
    readAssistantWindowUrl,
    recordAssistantSteps,
    reorderAssistantRules,
    saveAssistantRule,
    takeoverAssistantRule,
} from '@/api/assistant';
import useNotify from '@/hooks/useNotify';
import useConfirm from '@/hooks/useConfirm';
import RuleSiteList from '@/views/FileFinder/rules/RuleSiteList.vue';
import RuleStepList from '@/views/FileFinder/rules/RuleStepList.vue';
import RuleCoverList from '@/views/FileFinder/rules/RuleCoverList.vue';
import RuleTestResult from '@/views/FileFinder/rules/RuleTestResult.vue';
import {
    blankRule, canSave, cloneRule, previewUrl, suggestRuleId, toPayload, TRANSFORM_OPTIONS,
    CAPABILITY_OPTIONS, FIELD_LABELS, FIELD_MODES, FIELD_ORDER,
    type FieldKey, type GateDraft, type RuleCapability, type SiteRuleDraft, type TestRun,
} from '@/views/FileFinder/rules/ruleDraft';

const DEFAULT_PICK_HINT = '点在当前页就能选；若目标在下一页，先点窗口底部的「先浏览」走过去，再「开始拾取」';

const notify = useNotify();
const dialog = useConfirm();
const rules = ref<SiteRuleDraft[]>([]);
const draft = ref<SiteRuleDraft>(blankRule());
const savedSnap = ref(JSON.stringify(toPayload(blankRule())));
const isNew = ref(true);
const testQuery = ref('');
const running = ref(false);
const challenging = ref(false);
const saving = ref(false);
const last = ref<TestRun | null>(null);
const showWindow = ref(false);
const pageId = ref('');
const inserting = ref<string | null>(null);
const picking = ref<FieldKey | ''>('');
const recording = ref(false);
const pickHint = ref(DEFAULT_PICK_HINT);
const queryInputRef = ref<{ focus: () => void } | null>(null);
/** 点选 / 录制都是长请求（最长 10 分钟）—— 必须有明确的取消出口，不能只靠"关掉窗口" */
let pickAbort: AbortController | null = null;
let recAbort: AbortController | null = null;
let takeAbort: AbortController | null = null;
let testAbort: AbortController | null = null;
const takingOver = ref(false);

/** 长请求代次：切规则 / 离开面板即作废并中断在飞的点选、录制、接管、试跑 */
let runToken = 0;
function abortLongRuns() {
    runToken += 1;
    pickAbort?.abort();
    recAbort?.abort();
    takeAbort?.abort();
    testAbort?.abort();
    pickAbort = null;
    recAbort = null;
    takeAbort = null;
    testAbort = null;
    picking.value = '';
    recording.value = false;
    takingOver.value = false;
    running.value = false;
    challenging.value = false;
}

const VAR_OPTIONS = [
    { label: '{q} 番号原样', value: '{q}' },
    { label: '{q|noDash} 去掉横杠', value: '{q|noDash}' },
    { label: '{q|lower} 转小写', value: '{q|lower}' },
    { label: '{q|upper} 转大写', value: '{q|upper}' },
    { label: '{q|num} 最长数字段', value: '{q|num}' },
    { label: '{q|alpha} 仅字母', value: '{q|alpha}' },
    { label: '{q|noDash|lower} 去横杠+小写', value: '{q|noDash|lower}' },
    { label: '{q|raw} 不做URL编码', value: '{q|raw}' },
];

const coverCandidates = computed(() => draft.value.fields.cover.candidates);
/** 除封面外的 9 个字段（封面有自己的点选按钮与候选区） */
const extraFieldKeys = computed(() => FIELD_ORDER.filter(k => k !== 'cover'));

/** 当前勾选能力的说明（一句话，不给一堆 tooltip） */
const capHint = computed(() => {
    const caps = draft.value.capabilities;
    if (!caps.length) return '⚠️ 一个能力都没勾：这条规则不会被任何任务用到';
    return CAPABILITY_OPTIONS.filter(c => caps.includes(c.value)).map(c => c.hint).join('；');
});

function setCap(cap: RuleCapability, on: boolean) {
    const set = new Set(draft.value.capabilities);
    if (on) set.add(cap); else set.delete(cap);
    // 保持固定顺序（勾选顺序不该影响规则文本，否则"看着没改"也会显示未保存）
    draft.value.capabilities = CAPABILITY_OPTIONS.map(c => c.value).filter(v => set.has(v));
}
const saveReady = computed(() => canSave(last.value, draft.value));
const isDirty = computed(() => JSON.stringify(toPayload(draft.value)) !== savedSnap.value);
const urlPreview = computed(() => {
    const q = testQuery.value.trim();
    const tpl = draft.value.detailUrl.trim();
    if (!q || !tpl || !/\{q/i.test(tpl)) return '';
    return previewUrl(tpl, q, draft.value.queryTransform);
});

async function loadRules() {
    const res = await fetchAssistantRules();
    rules.value = (res?.rules ?? []).map(cloneRule);
}

function editRule(r: SiteRuleDraft) {
    abortLongRuns();
    draft.value = cloneRule(r);
    savedSnap.value = JSON.stringify(toPayload(draft.value));
    isNew.value = false;
    last.value = null;
    pageId.value = '';
    pickHint.value = DEFAULT_PICK_HINT;
}

function newRule() {
    abortLongRuns();
    draft.value = blankRule();
    savedSnap.value = JSON.stringify(toPayload(draft.value));
    isNew.value = true;
    last.value = null;
    pageId.value = '';
    pickHint.value = DEFAULT_PICK_HINT;
}

function runWithDirtyGuard(onProceed: () => void) {
    if (!isDirty.value) {
        onProceed();
        return;
    }
    dialog.warning({
        title: '放弃未保存的修改？',
        content: '当前站点规则还有未保存的改动，切换后会丢失。',
        positiveText: '放弃并继续',
        negativeText: '留下',
        onPositiveClick: onProceed,
    });
}

function confirmSelectRule(r: SiteRuleDraft) {
    if (!isNew.value && draft.value.id === r.id) return;
    runWithDirtyGuard(() => editRule(r));
}

function confirmNewRule() {
    runWithDirtyGuard(() => newRule());
}

function resetDraft() {
    const orig = rules.value.find((r) => r.id === draft.value.id);
    if (orig) editRule(orig);
}

function autoFillId() {
    if (!isNew.value || draft.value.id.trim()) return;
    const guessed = suggestRuleId(draft.value.detailUrl);
    if (guessed) {
        draft.value.id = guessed;
        if (!draft.value.name.trim()) draft.value.name = guessed;
    }
}

async function toggleRule(r: SiteRuleDraft, value: boolean) {
    try {
        await saveAssistantRule({ ...toPayload(cloneRule(r)), enabled: value });
        await loadRules();
        if (!isNew.value && draft.value.id === r.id) {
            draft.value.enabled = value;
            // 仅同步 savedSnap 里的 enabled 字段，保留未保存的表单编辑状态
            try {
                const snap = JSON.parse(savedSnap.value) as Record<string, unknown>;
                snap.enabled = value;
                savedSnap.value = JSON.stringify(snap);
            } catch {
                savedSnap.value = JSON.stringify(toPayload(draft.value));
            }
        }
    } catch (e) {
        notify('error', '站点规则', `切换启用状态失败：${e instanceof Error ? e.message : String(e)}`);
    }
}

async function removeRule(r: SiteRuleDraft) {
    try {
        const res = await deleteAssistantRule(r.id);
        rules.value = (res?.rules ?? []).map(cloneRule);
        if (!isNew.value && draft.value.id === r.id) {
            if (rules.value[0]) editRule(rules.value[0]);
            else newRule();
        }
        notify('success', '站点规则', `已删除「${r.name || r.id}」`);
    } catch (e) {
        notify('error', '站点规则', `删除规则失败：${e instanceof Error ? e.message : String(e)}`);
    }
}

async function moveRule(index: number, delta: number) {
    const j = index + delta;
    if (j < 0 || j >= rules.value.length) return;
    const ids = rules.value.map((r) => r.id);
    [ids[index], ids[j]] = [ids[j], ids[index]];
    try {
        const res = await reorderAssistantRules(ids);
        rules.value = (res?.rules ?? []).map(cloneRule);
    } catch (e) {
        notify('error', '站点规则', `调整顺序失败：${e instanceof Error ? e.message : String(e)}`);
    }
}

function ensureQueryIfNeeded(): boolean {
    if (/\{q/i.test(draft.value.detailUrl) && !testQuery.value.trim()) {
        notify('info', '站点规则', '入口地址包含 {q}，请先在顶部「调试番号」填一个测试番号');
        queryInputRef.value?.focus();
        return false;
    }
    return true;
}

function fail(message: string) {
    last.value = {
        kind: 'error', message, ok: false, cf: false,
        httpStatus: 0, pageTitle: '', cover: '', title: '', steps: [],
        imgCount: 0, sampleSrcs: [],
    };
}

async function openTarget() {
    if (!ensureQueryIfNeeded()) return;
    const my = runToken;
    try {
        const res = await openAssistantPage({
            rule: toPayload(draft.value),
            query: testQuery.value,
        });
        if (my !== runToken) return;
        pageId.value = String(res.id || '');
    } catch (e) {
        if (my !== runToken) return;
        notify('error', '站点规则', e instanceof Error ? e.message : String(e));
    }
}

async function useAsTemplate() {
    const my = runToken;
    let res;
    try {
        res = await readAssistantWindowUrl({
            id: pageId.value,
            query: testQuery.value,
        });
    } catch (e) {
        if (my !== runToken) return;
        notify('error', '站点规则', e instanceof Error ? e.message : String(e));
        pageId.value = '';
        return;
    }
    if (my !== runToken) return;
    if (!res.ok) {
        notify('warning', '站点规则', '当前页地址里没包含测试番号 —— 若是搜索站请改用第 2 步「录一遍操作」');
        return;
    }
    draft.value.detailUrl = String(res.template || '');
    autoFillId();
    notify('success', '站点规则', `已识别详情页模板：番号位置写作 ${res.hit}`);
}

function insertVar(v: string) {
    draft.value.detailUrl = `${draft.value.detailUrl || ''}${v}`;
    inserting.value = null;
}

async function pickField(field: FieldKey) {
    if (!ensureQueryIfNeeded()) return;
    const my = runToken;
    const ac = new AbortController();
    pickAbort = ac;
    picking.value = field;
    // 点选口径：封面用图，其余都是"点一段文字"（演员/标签的可点节点通常就是 <a>，
    // 名字取文本、链接由 `linkAttr` 在同一节点上取 href）
    const kind = field === 'cover' ? 'cover' : 'text';
    try {
        const res = await pickAssistantField({
            rule: toPayload(draft.value),
            query: testQuery.value,
            kind,
        }, { signal: ac.signal });
        if (my !== runToken) return;
        if (res.cancelled) { notify('warning', '站点规则', '已取消点选'); return; }
        if (!res.ok || (!res.selector && !res.xpath)) {
            notify('warning', '站点规则', '没点到元素 —— 在窗口里点击目标位置即可');
            return;
        }
        const useXpath = !res.selector || (!!res.weak && !!res.xpath);
        const cand = {
            kind: useXpath ? ('xpath' as const) : ('css' as const),
            selector: String(useXpath ? res.xpath : res.selector),
            attr: String(res.attr || (field === 'cover' ? 'src|data-src' : 'text')),
            ...(FIELD_MODES[field] === 'multi' ? { linkAttr: 'href' } : {}),
        };
        draft.value.fields[field].candidates.unshift(cand);
        if (field === 'cover') {
            pickHint.value = res.weak
                ? `已添加 XPath 到第 1 条（若改版失效可重新点选或试跑确认）`
                : `已添加到第 1 条：${cand.selector}（属性 ${cand.attr}）`;
        }
        notify('success', '站点规则', '已将点选结果加入第 1 条候选');
    } catch (e) {
        if (my !== runToken) return;
        // abort 会让 fetch 抛 AbortError —— 这不是失败，是本该有的"取消"
        if (ac.signal.aborted) notify('info', '站点规则', '已取消点选');
        else notify('error', '站点规则', String(e));
    } finally {
        if (my === runToken) {
            if (pickAbort === ac) pickAbort = null;
            picking.value = '';
        }
    }
}

async function recordSteps() {
    if (!ensureQueryIfNeeded()) return;
    if (!testQuery.value.trim()) {
        notify('info', '站点规则', '提示：未填调试番号时，输入的搜索词不会自动替换为 {q}');
    }
    const my = runToken;
    const ac = new AbortController();
    recAbort = ac;
    recording.value = true;
    try {
        const res = await recordAssistantSteps({
            rule: toPayload(draft.value),
            query: testQuery.value,
        }, { signal: ac.signal });
        if (my !== runToken) return;
        if (res.cancelled) { notify('info', '站点规则', '已取消录制'); return; }
        if (!res.ok) {
            notify('warning', '站点规则', '没录到动作 —— 操作完后记得点击底部红色的「结束录制」按钮');
            return;
        }
        const list = (res.steps ?? []) as { act: 'type' | 'click' | 'press'; selector: string; value?: string; key?: string }[];
        const mapped = list.map((s) => ({ act: s.act, selector: s.selector, value: s.value, key: s.key }));
        draft.value.steps = draft.value.steps.length ? [...draft.value.steps, ...mapped] : mapped;
        notify('success', '站点规则', `已录到 ${list.length} 步操作`);
    } catch (e) {
        if (my !== runToken) return;
        if (ac.signal.aborted) notify('info', '站点规则', '已取消录制');
        else notify('error', '站点规则', String(e));
    } finally {
        if (my === runToken) {
            if (recAbort === ac) recAbort = null;
            recording.value = false;
        }
    }
}

async function runTest() {
    const p = toPayload(draft.value);
    if (!p.detailUrl) { notify('warning', '站点规则', '请先填写入口地址'); return; }
    const my = runToken;
    const ac = new AbortController();
    testAbort = ac;
    running.value = true;
    last.value = null;
    try {
        const res = await dryRunAssistantRule({
            rule: p,
            query: testQuery.value,
            show: showWindow.value,
        }, { signal: ac.signal });
        if (my !== runToken) return;
        const f = (res?.fields ?? {}) as {
            cover?: string; title?: string;
            actors?: Array<{ name: string; link?: string }>;
            releaseDate?: string; duration?: string; director?: string;
            studio?: string; series?: string; tags?: string[]; summary?: string;
            imgCount?: number; sampleSrcs?: string[];
        };
        // 命中判据与后端 `isExtractReady` 同一条：抓封面就问封面，只抓资料就问 title + 详情
        const needCover = draft.value.capabilities.includes('cover');
        const metaReady = !!f.title && !!(
            (f.actors?.length ?? 0) || f.releaseDate || f.duration || f.director
            || f.studio || f.series || (f.tags?.length ?? 0) || f.summary
        );
        const hitOk = !!res?.ok && (needCover ? !!f.cover : metaReady);
        if (hitOk) {
            draft.value.verified = true;
            draft.value.verifiedAt = new Date().toISOString();
        }
        last.value = {
            kind: 'ok',
            ok: !!res?.ok,
            cf: !!res?.cf,
            httpStatus: Number(res?.httpStatus ?? 0),
            pageTitle: String(res?.pageTitle ?? ''),
            cover: String(f.cover ?? ''),
            title: String(f.title ?? ''),
            actors: f.actors ?? [],
            releaseDate: String(f.releaseDate ?? ''),
            duration: String(f.duration ?? ''),
            director: String(f.director ?? ''),
            studio: String(f.studio ?? ''),
            series: String(f.series ?? ''),
            tags: f.tags ?? [],
            summary: String(f.summary ?? ''),
            steps: res?.steps ?? [],
            imgCount: Number(f.imgCount ?? 0),
            sampleSrcs: (f.sampleSrcs ?? []) as string[],
            snapFile: String((res?.snapshot as { file?: string } | null)?.file ?? ''),
            snapUrl: String((res?.snapshot as { url?: string } | null)?.url ?? ''),
            gate: (res?.gate as TestRun['gate']) ?? null,
            gateLog: (res?.gateLog ?? []) as string[],
        };
    } catch (e) {
        if (my !== runToken) return;
        if (ac.signal.aborted) notify('info', '站点规则', '已取消试跑');
        else fail(String(e));
    } finally {
        if (my === runToken) {
            running.value = false;
            if (testAbort === ac) testAbort = null;
        }
    }
}

async function challengeAndRetry() {
    const my = runToken;
    challenging.value = true;
    try {
        const res = await challengeAssistantRule({
            rule: toPayload(draft.value),
            query: testQuery.value,
        });
        if (my !== runToken) return;
        if (res?.ok) {
            notify('success', '站点规则', '验证已通过，正在重新试跑');
            await runTest();
        } else if (!res?.abandoned) {
            notify('warning', '站点规则', '验证超时或未完成');
        }
    } catch (e) {
        if (my === runToken) {
            notify('error', '站点规则', `触发验证失败：${e instanceof Error ? e.message : String(e)}`);
        }
    } finally {
        if (my === runToken) challenging.value = false;
    }
}

async function clearSiteCookies() {
    try {
        const res = await clearAssistantRuleSession({
            rule: toPayload(draft.value),
            query: testQuery.value,
        });
        if (res?.ok) notify('success', '站点规则', '已清理该站点的本地 Cookie 与缓存');
        else notify('warning', '站点规则', '清理失败（请检查入口地址是否有效）');
    } catch (e) {
        notify('error', '站点规则', `清理站点会话失败：${e instanceof Error ? e.message : String(e)}`);
    }
}

const cancelTest = () => {
    testAbort?.abort();
};
const cancelPick = () => {
    pickAbort?.abort();
};
const cancelRecord = () => {
    recAbort?.abort();
};

/** 接管：撞上过不去的墙时，让人在真页面上点一下 —— 这一次就变成一条卡口 */
async function takeoverNow() {
    if (!ensureQueryIfNeeded()) return;
    const my = runToken;
    const ac = new AbortController();
    takeAbort = ac;
    takingOver.value = true;
    try {
        const res = await takeoverAssistantRule({
            rule: toPayload(draft.value),
            query: testQuery.value,
        }, { signal: ac.signal });
        if (my !== runToken) return;
        if (res.cancelled) { notify('info', '站点规则', '已取消接管'); return; }
        if (!res.ok || !res.gate) {
            notify('warning', '站点规则', '没点到按钮 —— 在窗口里点「点这个」，再点要按的那个按钮');
            return;
        }
        const g = res.gate as GateDraft;
        draft.value.gates.push({ ...g, id: `g${Date.now().toString(36)}` });
        notify('success', '站点规则', `记住了门槛「${g.name}」，记得保存`);
    } catch (e) {
        if (my !== runToken) return;
        if (ac.signal.aborted) notify('info', '站点规则', '已取消接管');
        else notify('error', '站点规则', String(e));
    } finally {
        if (my === runToken) {
            if (takeAbort === ac) takeAbort = null;
            takingOver.value = false;
        }
    }
}
const cancelTakeover = () => {
    takeAbort?.abort();
};

function gateSummary(g: GateDraft): string {
    const feat = g.when.map((w) => w.css || w.url || w.text || '').filter(Boolean).join(' | ');
    return g.do ? `${feat} → ${g.do}` : feat;
}
function setGateOn(g: GateDraft, v: boolean | string | number) {
    g.on = v ? 'auto' : 'human';
}
function removeGate(g: GateDraft) {
    const i = draft.value.gates.indexOf(g);
    if (i >= 0) draft.value.gates.splice(i, 1);
}

async function save() {
    saving.value = true;
    try {
        if (last.value?.ok && last.value?.cover) {
            draft.value.verified = true;
            draft.value.verifiedAt = new Date().toISOString();
        }
        await saveAssistantRule(toPayload(draft.value));
        savedSnap.value = JSON.stringify(toPayload(draft.value));
        await loadRules();
        isNew.value = false;
        notify('success', '站点规则', '已保存 —— 规则即时生效');
    } catch (e) {
        notify('error', '站点规则', e instanceof Error ? e.message : String(e));
    } finally {
        saving.value = false;
    }
}

async function init() {
    last.value = null;
    try {
        await loadRules();
    } catch (e) {
        notify('error', '站点规则', `加载规则列表失败：${e instanceof Error ? e.message : String(e)}`);
    }
    const first = rules.value[0];
    if (first) editRule(first);
    else newRule();
}

onMounted(init);

/**
 * 离开面板（KeepAlive 下切走只是 deactivated，不卸载）或卸载时把在飞的请求掐掉。
 * 不掐 ⇒ 连接不断 ⇒ 服务端 `abortOnClose` 收不到信号 ⇒ 那个可见窗继续活到 10 分钟上限。
 * 「关掉弹窗还一直转圈」的根因就在这里：只有按钮上的取消，没有"关窗即取消"。
 */
onDeactivated(abortLongRuns);
onBeforeUnmount(abortLongRuns);
</script>

<style lang="less" scoped>
.rules-wrap {
    display: flex;
    flex: 1 1 auto;
    min-height: 0;
    gap: 16px;
    /* 顶部间距放在外层：左侧站点列表与右侧编辑区同一起点，
       数值与 .page 左侧缩进一致（--ff-content-inset） */
    padding-top: var(--ff-content-inset);
}

.rules-main {
    flex: 1 1 auto;
    min-width: 0;
    overflow-y: auto;
    scrollbar-gutter: stable;
    /* 左/右/底 12px：给玻璃卡落影留位（贴边会被 overflow-y 裁掉），顶部由 .rules-wrap 统一给 */
    padding: 0 var(--ff-sp-3) var(--ff-sp-3);
    display: flex;
    flex-direction: column;
    gap: 12px;
}

/* 顶部固定栏是全页唯一「真的会盖住滚动内容」的面 ⇒ 只有这里吃 backdrop 模糊，
   所以走 --ff-glass-cover-*（够不透明，字不会从底下渗上来）。 */
.editor-head {
    position: sticky;
    top: 0;
    z-index: 2;
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 12px 16px;
    border-radius: var(--ff-r-card);
    background: var(--ff-glass-cover-bg);
    box-shadow: var(--ff-glass-cover-shadow);
    backdrop-filter: var(--ff-glass-cover-backdrop);
}

.editor-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
}

.editor-id {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
}

.editor-name {
    font-size: var(--ff-fs-title);
    font-weight: 500;
    color: var(--ff-text-1);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
}

.editor-acts {
    display: flex;
    align-items: center;
    gap: 8px;
    flex: 0 0 auto;
}

.debug-bar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    padding-top: 10px;
    border-top: 1px solid var(--ff-line);
}

.debug-lbl {
    font-size: var(--ff-fs-meta);
    font-weight: 500;
    color: var(--ff-text-2);
    white-space: nowrap;
}

.query-input {
    width: 170px;
    flex: 0 0 170px;
}

.rec-dot {
    color: var(--ff-danger);
}

.dirty-tag {
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-warn);
    white-space: nowrap;
}

/* 玻璃板：同 GeneralPanel 的 .set-card（不挂 backdrop，理由见 tokens 的 --ff-glass-*） */
.rule-card {
    padding: 14px 16px;
    border-radius: var(--ff-r-card);
    background: var(--ff-glass-bg);
    box-shadow: var(--ff-glass-shadow);
}

.step-head {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 12px;
}

.step-badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    border-radius: var(--ff-r-pill);
    background: var(--ff-raised);
    font-size: var(--ff-fs-meta);
    font-weight: 500;
    color: var(--ff-text-1);
    flex: 0 0 auto;
}

.step-title {
    font-size: var(--ff-fs-title);
    font-weight: 500;
    color: var(--ff-text-1);
}

.step-sub {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.field-grid {
    display: flex;
    gap: 12px;
}

.field-col {
    flex: 1 1 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
    gap: 5px;
}

.field-lbl {
    font-size: var(--ff-fs-meta);
    font-weight: 500;
    color: var(--ff-text-2);
}

.url-preview {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
    word-break: break-all;
    padding: 2px 2px 0;

    span {
        font-family: ui-monospace, monospace;
        color: var(--ff-text-1);
    }
}

.row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
}

.row > .n-input {
    flex: 1 1 220px;
    min-width: 0;
}

.test-bar {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
}

.no-wrap {
    white-space: nowrap;
    flex-shrink: 0;
}

.mt { margin-top: 10px; }
.mt-sm { margin-top: 6px; }

.lbl {
    font-size: var(--ff-fs-body);
    color: var(--ff-text-1);
    white-space: nowrap;
}

.note {
    font-size: var(--ff-fs-meta);
    line-height: 1.5;
    color: var(--ff-text-2);
}

.gate-block {
    padding-top: 10px;
    border-top: 1px solid var(--ff-line);
}

.gate-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 8px;
}

.gate-row {
    display: flex;
    align-items: center;
    gap: 10px;
    min-width: 0;
}

.gate-name {
    flex: 0 0 auto;
    max-width: 120px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--ff-fs-body);
    color: var(--ff-text-1);
}

/* 选择器这一列天然超长：必须能缩，否则整行被撑破（详见 LAYOUT-GOTCHAS） */
.gate-sel {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: ui-monospace, monospace;
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);
}

.gate-on {
    flex: 0 0 auto;
    font-size: var(--ff-fs-meta);
}

.gate-on.is-auto { color: var(--ff-ok); }
.gate-on.is-human { color: var(--ff-warn); }

.adv-fields {
    margin-top: 12px;
    padding: 10px 12px;
    border-radius: var(--ff-r-ctl);
    background: var(--ff-raised);

    summary {
        cursor: pointer;
        font-size: var(--ff-fs-body);
        font-weight: 500;
        color: var(--ff-text-1);
    }
}

.adv-block {
    margin-top: 10px;
}

/* 9 个字段各占一段，段间用一条发丝线分开 —— 同一套候选编辑器重复 9 次，
   不给分隔线就分不清"这条属于哪个字段" */
.adv-field + .adv-field {
    margin-top: 10px;
    padding-top: 10px;
    border-top: 1px solid var(--ff-line);
}

.adv-block .note code {
    padding: 0 4px;
    border-radius: 3px;
    background: var(--ff-field);
    font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
}

/* 能力开关行：与「第 3 步」同一张卡里的最后一行 */
.cap-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 10px;
    margin-top: 12px;
    padding-top: 12px;
    border-top: 1px solid var(--ff-line);
}
</style>
