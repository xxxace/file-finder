<!--
  搜索框 —— 220×30、放大镜、有内容才出清除钮。

  2026-12-05：`Actors/index.vue` 与 `ActorProfileView.vue` 各写了一套，
  `.search-box/.search-ico/.search-input/.search-clear` 四段样式逐字相同 ——
  连 `:focus-within` 的高亮线也一样。抽出来之后外观只改这一处。
-->
<template>
    <div class="search-box">
        <n-icon :component="SearchOutline" :size="14" class="search-ico" />
        <input
            :value="modelValue"
            type="text"
            class="search-input"
            :placeholder="placeholder"
            :aria-label="ariaLabel || placeholder || '搜索'"
            @input="onInput"
            @keydown.esc.stop="onBlurKey"
            @keydown.enter="onBlurKey"
        />
        <button
            v-if="modelValue"
            type="button"
            class="search-clear"
            title="清空"
            :aria-label="clearAria || '清空搜索'"
            @click="emit('update:modelValue', '')"
        >
            <n-icon :component="CloseOutline" :size="13" />
        </button>
    </div>
</template>

<script setup lang="ts">
import { NIcon } from 'naive-ui';
import { CloseOutline, SearchOutline } from '@vicons/ionicons5';

withDefaults(defineProps<{
    modelValue: string;
    placeholder?: string;
    /** 输入框给读屏的名字；不给就用 placeholder（占位符不是可靠的可访问名） */
    ariaLabel?: string;
    /** 清除钮给读屏的名字；默认「清空搜索」 */
    clearAria?: string;
}>(), { placeholder: '', clearAria: '', ariaLabel: '' });

const emit = defineEmits<{ 'update:modelValue': [value: string] }>();

const onInput = (e: Event) => emit('update:modelValue', (e.target as HTMLInputElement).value);

function onBlurKey(e: KeyboardEvent) {
    if (e.isComposing) return;
    (e.target as HTMLInputElement).blur();
}
</script>

<style scoped>
.search-box {
    position: relative;
    display: flex;
    align-items: center;
    flex: 0 1 220px;
    width: 220px;
    min-width: 120px;
    height: var(--ff-h-ctl);
    padding: 0 10px;
    box-sizing: border-box;
    border-radius: var(--ff-r-ctl);
    background: var(--ff-input-bg);
    border: 1px solid var(--ff-input-border);
    box-shadow: var(--ff-input-shadow);
    transition: border-color 140ms var(--ff-ease-move), background-color 140ms var(--ff-ease-move), box-shadow 140ms var(--ff-ease-move);
}

/* ⚠️ 不用 Less 的 `&:focus-within` 嵌套：本仓踩过「嵌套编译成祖先顺序反、静默失效」的坑 */
.search-box:focus-within {
    background: var(--ff-input-focus-bg);
    border-color: var(--ff-highlight);
    box-shadow: var(--ff-input-focus-shadow);
}

.search-ico {
    flex: 0 0 auto;
    color: var(--ff-text-2);
    margin-right: 6px;
}

.search-input {
    flex: 1 1 auto;
    min-width: 0;
    border: 0;
    outline: 0;
    background: transparent;
    color: var(--ff-text-1);
    font-family: var(--ff-font);
    font-size: var(--ff-fs-meta);
}

/* 占位符走专用令牌：`--ff-text-2` 压 `--ff-field` 在浅色下只有 4.46:1（< AA 4.5） */
.search-input::placeholder {
    color: var(--ff-placeholder);
}

.search-clear {
    position: relative;
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: var(--ff-text-2);
    cursor: pointer;
}

.search-clear::before {
    content: '';
    position: absolute;
    inset: -3px;
}

.search-clear:hover {
    background: var(--ff-ctl-hover);
    color: var(--ff-text-1);
}
</style>
