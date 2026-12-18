<!--
  一个数值维度的 min / max 输入（身高 / 胸围 / 腰围 / 臀围共用）。

  ⚠️ 输入框是**非受控草稿**（`draftMin` / `draftMax` 自己持有），只在值有效时往外发：
     受控写法下，用户敲 `0`（无效、不提交）会被父级回传的值立刻改回去，
     `0` 后面那半截 `0.5` 就永远敲不出来。
  ⚠️ 占位符 = 该维度的库内实际边界（`facets.ranges.*`）：这一版没有滑杆，
     不给这个提示，用户就得靠猜"填多少才有结果"。
  ⚠️ 空串按**删除该端**处理（不是"改成 0"）：0 在身高上是个有意义的筛选值，
     两者混为一谈会让"清空"变成"筛出 0 条"。
-->
<template>
    <div class="rng">
        <span class="rng-label">{{ label }}</span>
        <div class="rng-inputs">
            <input
                type="number"
                class="rng-in"
                :class="{ 'is-invalid': inverted }"
                min="1"
                step="1"
                inputmode="numeric"
                :placeholder="minHint"
                :value="draftMin"
                :aria-label="`${label}最小值`"
                :aria-invalid="inverted || undefined"
                :title="inverted ? '最小值不能大于最大值' : undefined"
                @input="onInput('min', $event)"
                @blur="syncDrafts"
            />
            <span class="rng-sep" aria-hidden="true">–</span>
            <input
                type="number"
                class="rng-in"
                :class="{ 'is-invalid': inverted }"
                min="1"
                step="1"
                inputmode="numeric"
                :placeholder="maxHint"
                :value="draftMax"
                :aria-label="`${label}最大值`"
                :aria-invalid="inverted || undefined"
                :title="inverted ? '最小值不能大于最大值' : undefined"
                @input="onInput('max', $event)"
                @blur="syncDrafts"
            />
        </div>
    </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { LibraryNumericBounds, NumericRange } from '../../../shared/contracts';

const props = defineProps<{
    label: string;
    bounds: LibraryNumericBounds;
    range?: NumericRange;
}>();

const emit = defineEmits<{
    (e: 'update:range', min: number | undefined, max: number | undefined): void;
}>();

const format = (n: number | undefined) => (n === undefined ? '' : String(n));

/** 有效值 = 正数。0 / 负数 / 非数字一律当作"没填"（`undefined` = 删掉这一端） */
function parse(raw: string): number | undefined {
    if (raw.trim() === '') return undefined;
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
}

const draftMin = ref(format(props.range?.min));
const draftMax = ref(format(props.range?.max));

const minHint = computed(() => (props.bounds.min === null ? '' : String(props.bounds.min)));
const maxHint = computed(() => (props.bounds.max === null ? '' : String(props.bounds.max)));

const inverted = computed(() => {
    const lo = parse(draftMin.value);
    const hi = parse(draftMax.value);
    return lo !== undefined && hi !== undefined && lo > hi;
});

// 只回写「草稿与已提交值对不上」的那一端。无条件覆盖会把正在输入的中间态抹掉
// （敲 `1` 就已提交 min=1，父级回传 1，若整体回写，光标后的 `70` 会被截断成 `1`）。
watch(() => [props.range?.min, props.range?.max], () => {
    if (inverted.value) return;
    if (parse(draftMin.value) !== props.range?.min) draftMin.value = format(props.range?.min);
    if (parse(draftMax.value) !== props.range?.max) draftMax.value = format(props.range?.max);
});

const onInput = (end: 'min' | 'max', e: Event) => {
    const raw = (e.target as HTMLInputElement).value;
    if (end === 'min') draftMin.value = raw;
    else draftMax.value = raw;

    const lo = parse(draftMin.value);
    const hi = parse(draftMax.value);
    if (lo !== undefined && hi !== undefined && lo > hi) return;

    emit('update:range', lo, hi);
};

/** 失焦把草稿拉回"已提交值"：`0` / `abc` 这类不进筛选的输入不该一直挂在框里 */
const syncDrafts = () => {
    draftMin.value = format(props.range?.min);
    draftMax.value = format(props.range?.max);
};
</script>

<style scoped>
.rng {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 26px;
}

.rng-label {
    flex: 0 0 auto;
    width: 32px;
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
}

.rng-inputs {
    flex: 1 1 auto;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 4px;
}

.rng-in {
    flex: 1 1 0;
    min-width: 0;
    height: 22px;
    padding: 0 6px;
    box-sizing: border-box;
    border: 1px solid var(--ff-tag-glass-line);
    border-radius: var(--ff-r-pill);
    background: var(--ff-tag-glass-bg);
    color: var(--ff-text-1);
    font-family: var(--ff-font);
    font-size: var(--ff-fs-eyebrow);
    font-variant-numeric: tabular-nums;
    outline: 0;
}

.rng-in::placeholder {
    color: var(--ff-placeholder);
}

.rng-in:focus {
    border-color: var(--ff-highlight-line);
}

.rng-in.is-invalid {
    border-color: var(--ff-danger-badge);
}

/* 数字框的原生上下箭头会吃掉 6px 宽的输入区，窄栏里必须去掉 */
.rng-in::-webkit-inner-spin-button,
.rng-in::-webkit-outer-spin-button {
    appearance: none;
    margin: 0;
}

.rng-sep {
    flex: 0 0 auto;
    color: var(--ff-text-2);
    font-size: var(--ff-fs-eyebrow);
}
</style>
