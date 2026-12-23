<template>
    <!-- 演员资料的**唯一表单**（2026-12-02 主人："新建和编辑不要拆成两个功能"）：
         演员页 ＋ = 新建（actor 为 null），主页 ⋯「编辑资料…」= 编辑（actor 预填）。
         改名语义在服务端（旧名自动留成别名、撞别人的写法就拒绝）—— 表单只管收集。
         ⚠️ 不放合并 / 本地头像上传 / 作品：合并走「别名 / 并入」弹窗，本地上传走「更换头像」。 -->
    <n-modal :show="show" preset="card" :bordered="false" :z-index="4200" :mask-closable="!dirty"
        :style="{ width: `${ACTOR_EDIT_MODAL_WIDTH}px` }" :title="actor ? `演员 · ${actor.canonicalName}` : '新建演员'"
        :header-style="META_MODAL_CHROME.headerStyle" :title-style="META_MODAL_CHROME.titleStyle"
        :content-style="META_MODAL_CHROME.contentStyle" @update:show="onShow">
        <div class="body">
            <div class="grid">
                <div class="field">
                    <span class="lbl">主名 <b class="req">*</b></span>
                    <n-input v-model:value="nameDraft" size="small" :maxlength="60" placeholder="演员主名"
                        :input-props="{ 'aria-label': '演员主名' }" />
                </div>
                <div class="field">
                    <span class="lbl">性别</span>
                    <FfSegment :options="genderOptions" :model-value="gender" aria-label="性别"
                        @update:model-value="gender = $event as ActorGender" />
                </div>
            </div>

            <div class="group-lbl">基础资料</div>
            <div class="grid">
                <div v-for="f in TEXT_FIELDS" :key="f.key" class="field">
                    <div class="field-head">
                        <span class="lbl">{{ f.label }}</span>
                        <button v-if="isLocked(f.key)" type="button" class="lock" :class="{ off: unlocked.has(f.key) }"
                            :aria-label="`保存后解除${f.label}锁定`"
                            :aria-pressed="unlocked.has(f.key)"
                            v-tip="unlocked.has(f.key) ? '保存后解除锁定，下次补资料会重新抓' : '你改过，补资料时不会被覆盖（点一下解除）'"
                            @click="toggleLock(f.key)">
                            <n-icon :component="unlocked.has(f.key) ? LockOpenOutline : LockClosedOutline" :size="11" />
                        </button>
                    </div>
                    <n-input v-model:value="bioDraft[f.key]" size="small" :placeholder="f.hint"
                        :input-props="{ 'aria-label': f.label }" />
                </div>
            </div>

            <div class="group-lbl">尺寸</div>
            <div class="grid">
                <div v-for="f in SIZE_FIELDS" :key="f.key" class="field">
                    <div class="field-head">
                        <span class="lbl">{{ f.label }}</span>
                        <button v-if="isLocked(f.key)" type="button" class="lock" :class="{ off: unlocked.has(f.key) }"
                            :aria-label="`保存后解除${f.label}锁定`"
                            :aria-pressed="unlocked.has(f.key)"
                            v-tip="unlocked.has(f.key) ? '保存后解除锁定，下次补资料会重新抓' : '你改过，补资料时不会被覆盖（点一下解除）'"
                            @click="toggleLock(f.key)">
                            <n-icon :component="unlocked.has(f.key) ? LockOpenOutline : LockClosedOutline" :size="11" />
                        </button>
                    </div>
                    <n-input v-model:value="bioDraft[f.key]" size="small" :placeholder="f.hint"
                        :input-props="{ 'aria-label': f.label }" />
                </div>
            </div>

            <div class="field">
                <div class="field-head">
                    <span class="lbl">标签</span>
                    <button v-if="isLocked('tags')" type="button" class="lock" :class="{ off: unlocked.has('tags') }"
                        :aria-label="'保存后解除标签锁定'"
                        :aria-pressed="unlocked.has('tags')"
                        v-tip="unlocked.has('tags') ? '保存后解除锁定，下次补资料会重新抓' : '你改过，补资料时不会被覆盖（点一下解除）'"
                        @click="toggleLock('tags')">
                        <n-icon :component="unlocked.has('tags') ? LockOpenOutline : LockClosedOutline" :size="11" />
                    </button>
                </div>
                <n-input v-model:value="tagsDraft" size="small" placeholder="多个用逗号分隔，如：巨乳, 人妻"
                    :input-props="{ 'aria-label': '标签' }" />
            </div>

            <div class="field">
                <span class="lbl">别名</span>
                <n-input v-model:value="aliasesDraft" size="small" placeholder="多个用逗号分隔；没有就空着"
                    :input-props="{ 'aria-label': '别名' }" />
            </div>

            <!-- 头像网址只在新建时出现：本地图片与已有演员换头像走主页 → 更换头像 -->
            <div v-if="!actor" class="field">
                <span class="lbl">头像网址</span>
                <n-input v-model:value="avatarUrlDraft" size="small" placeholder="https://...（本地图片创建后再上传）"
                    :input-props="{ 'aria-label': '头像网址' }" />
            </div>
        </div>

        <template #footer>
            <div class="actor-foot">
                <span class="actor-hint" :title="hintText">{{ hintText }}</span>
                <div class="actor-acts">
                    <n-button size="small" @click="close">取消</n-button>
                    <n-button size="small" type="primary" :loading="saving" :disabled="!dirty" @click="save">
                        {{ actor ? '保存' : '创建' }}
                    </n-button>
                </div>
            </div>
        </template>
    </n-modal>
</template>

<script setup lang="ts">
import { splitTags } from '@/utils/tags';
import { computed, ref, watch } from 'vue';
import { NButton, NIcon, NInput, NModal } from 'naive-ui';
import { FemaleOutline, LockClosedOutline, LockOpenOutline, MaleOutline } from '@vicons/ionicons5';
import useNotify from '@/hooks/useNotify';
import FfSegment, { type FfSegmentOption } from '@/components/FfSegment/index.vue';
import { normalizeActorName } from '@/utils/actorName';
import {
    upsertActorProfileApi, type ActorDetailRow, type ActorGender,
} from '@/api/library';
import { ACTOR_EDIT_MODAL_WIDTH, META_MODAL_CHROME } from './metaModal';

const props = defineProps<{
    show: boolean;
    /** null = 新建 */
    actor: ActorDetailRow | null;
}>();
const emit = defineEmits<{ 'update:show': [boolean]; saved: [string] }>();

const notify = useNotify();

/** bio 的可编辑项（与主页资料块的 key 同一份：改了主页立刻能对上） */
const TEXT_FIELDS = [
    { key: 'birthday', label: '生日', hint: '如 1990-01-01' },
    { key: 'bloodType', label: '血液型', hint: 'A / B / O / AB' },
    { key: 'birthplace', label: '出身地', hint: '' },
    { key: 'agency', label: '所属', hint: '' },
    { key: 'debutYear', label: '出道年', hint: '如 2015' },
    { key: 'activeYears', label: '出演期间', hint: '如 2015-2020' },
    { key: 'hobby', label: '趣味', hint: '' },
] as const;

const SIZE_FIELDS = [
    { key: 'heightCm', label: '身高', hint: 'cm' },
    { key: 'bustCm', label: '胸', hint: 'cm' },
    { key: 'waistCm', label: '腰', hint: 'cm' },
    { key: 'hipCm', label: '臀', hint: 'cm' },
    { key: 'cup', label: '罩杯', hint: '如 F' },
    { key: 'shoeSize', label: '鞋码', hint: 'cm' },
] as const;

const nameDraft = ref('');
const gender = ref<ActorGender>('unknown');
const bioDraft = ref<Record<string, string>>({});
const tagsDraft = ref('');
const aliasesDraft = ref('');
const initialAliasesKey = ref('');
/** 仅新建：头像网址 */
const avatarUrlDraft = ref('');
const saving = ref(false);
const unlocked = ref(new Set<string>());

const isLocked = (key: string) => (props.actor?.manualFields ?? []).includes(key);

function toggleLock(key: string) {
    const next = new Set(unlocked.value);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    unlocked.value = next;
}

const genderOptions: FfSegmentOption[] = [
    { label: '女', value: 'female', icon: FemaleOutline, iconColor: 'var(--ff-gender-female)' },
    { label: '男', value: 'male', icon: MaleOutline, iconColor: 'var(--ff-gender-male)' },
    { label: '未定', value: 'unknown' },
];

/** 打开时从库里预填；新建就是空表单 */
watch(() => props.show, (v) => {
    if (!v) return;
    const a = props.actor;
    nameDraft.value = a?.canonicalName ?? '';
    gender.value = a?.gender ?? 'unknown';
    const bio = parseBio(a?.bioJson);
    const next: Record<string, string> = {};
    for (const f of [...TEXT_FIELDS, ...SIZE_FIELDS]) next[f.key] = String(bio[f.key] ?? '');
    bioDraft.value = next;
    tagsDraft.value = Array.isArray(bio.tags) ? bio.tags.map(String).join(', ') : '';
    const selfNorm = normalizeActorName(a?.canonicalName ?? '');
    const initAliases = a?.aliases
        ? a.aliases
            .filter((al) => al.source !== 'merge' && al.aliasNorm !== selfNorm)
            .map((al) => al.aliasRaw)
        : [];
    initialAliasesKey.value = initAliases.join('\u0001');
    aliasesDraft.value = initAliases.join(', ');
    avatarUrlDraft.value = '';
    unlocked.value = new Set();
});

function parseBio(raw: string | null | undefined): Record<string, unknown> {
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
        return {};
    }
}

/** 只提交**改过的**项：新建 = 填了内容的；编辑 = 与库里不同的（清空 = 删除该项） */
const bioPatch = computed<Record<string, string | string[]>>(() => {
    const out: Record<string, string | string[]> = {};
    const orig = parseBio(props.actor?.bioJson);
    for (const f of [...TEXT_FIELDS, ...SIZE_FIELDS]) {
        const next = (bioDraft.value[f.key] ?? '').trim();
        const prev = String(orig[f.key] ?? '').trim();
        if (!props.actor) {
            if (next) out[f.key] = next;
            continue;
        }
        if (next !== prev) out[f.key] = next; // 空串 = 服务端删该项
    }
    const nextTags = splitTags(tagsDraft.value);
    const prevTags = Array.isArray(orig.tags) ? orig.tags.map(String).join('\u0001') : '';
    if (props.actor ? nextTags.join('\u0001') !== prevTags : nextTags.length) {
        out.tags = nextTags;
    }
    return out;
});

const aliasesDirty = computed(() => {
    const next = splitTags(aliasesDraft.value);
    if (!props.actor) return next.length > 0;
    return next.join('\u0001') !== initialAliasesKey.value;
});

const dirty = computed(() => {
    if (!props.actor) {
        return nameDraft.value.trim().length > 0;
    }
    return nameDraft.value.trim() !== (props.actor.canonicalName ?? '').trim()
        || gender.value !== props.actor.gender
        || aliasesDirty.value
        || Object.keys(bioPatch.value).length > 0
        || unlocked.value.size > 0;
});

const hintText = computed(() => {
    if (!props.actor) return '创建后会出现在演员墙上，性别随时可改';
    const changed = Object.keys(bioPatch.value).length;
    const free = unlocked.value.size;
    const renamed = nameDraft.value.trim() !== (props.actor.canonicalName ?? '').trim();
    const parts: string[] = [];
    if (renamed) parts.push('主名会改（旧名自动留成别名）');
    if (aliasesDirty.value) parts.push('别名会改');
    if (changed) parts.push(`资料 ${changed} 项`);
    if (free) parts.push(`解锁 ${free} 项`);
    if (gender.value !== props.actor.gender) parts.push('性别会改');
    return parts.length ? parts.join(' · ') : '还没有改动';
});

async function save() {
    const name = nameDraft.value.trim();
    if (!name || saving.value) return;
    saving.value = true;
    try {
        const avatarUrl = avatarUrlDraft.value.trim();
        const res = await upsertActorProfileApi({
            actorId: props.actor?.actorId ?? null,
            canonicalName: name,
            gender: gender.value,
            bio: bioPatch.value,
            ...(props.actor && unlocked.value.size ? { unlock: [...unlocked.value] } : {}),
            aliases: !props.actor || aliasesDirty.value ? splitTags(aliasesDraft.value) : undefined,
            // 头像网址走同一个入参通道：没有 actorId 也能在创建那一刻就写上
            avatarUrl: avatarUrl || undefined,
        });
        if (res.avatarFailed) {
            notify('info', '演员', `已创建「${res.canonicalName}」，但头像网址下载失败（可在主页重新上传）`);
        } else {
            notify('success', '演员', props.actor
                ? `已保存「${res.canonicalName}」的资料`
                : `已创建「${res.canonicalName}」`);
        }
        emit('saved', res.actorId);
        close();
    } catch (e) {
        // 撞别人的写法 ⇒ 后端 409 文案里点名人（那种情况该去合并）
        notify('error', '演员', String(e));
    } finally {
        saving.value = false;
    }
}

function close() {
    emit('update:show', false);
}

function onShow(v: boolean) {
    if (!v) close();
}
</script>

<style lang="less" scoped>
/* 底部那条与作品资料弹窗同一份 */
@import './metaModal.less';

.body {
    display: flex;
    flex-direction: column;
    gap: var(--ff-sp-2);
}

/* 两列的小字段排：演员资料是十几个短项，单列会把弹窗拖成一炷香 */
.grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--ff-sp-2);
}

.field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
}

.field-head {
    display: flex;
    align-items: center;
    gap: 6px;
}

.lock {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 16px;
    padding: 0;
    border: 0;
    border-radius: 4px;
    background: transparent;
    color: var(--ff-text-2);
    cursor: pointer;
    transition: color 140ms var(--ff-ease-move), background-color 140ms var(--ff-ease-move);

    &:hover {
        color: var(--ff-text-1);
        background: var(--ff-ctl-hover);
    }

    &.off { opacity: 0.45; }
}

.lbl {
    font-size: var(--ff-fs-meta);
    color: var(--ff-text-2);

    .req { color: var(--ff-danger); margin-left: 2px; }
}

.group-lbl {
    margin-top: var(--ff-sp-1);
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
}
</style>
