<template>
    <div class="ffw-shell" :style="topHeight ? { '--ff-top-h': `${topHeight}px` } : undefined">
        <div ref="topRef" class="ffw-top">
            <header class="ffw-bar">
                <button type="button" class="ffw-icon-btn" :disabled="busy" aria-label="返回"
                    v-tip="{ text: '返回' }" @click="emit('close')">
                    <n-icon :component="ChevronBackOutline" :size="16" />
                </button>
                <span class="ffw-title">{{ title }}</span>
                <span class="ffw-sep" />
                <div class="ffw-meta"><slot name="meta" /></div>
                <span class="ffw-spacer" />
                <div class="ffw-tools"><slot name="tools" /></div>
            </header>
            <div v-if="$slots.subbar" class="ffw-subbar">
                <slot name="subbar" />
            </div>
        </div>

        <main class="ffw-stage">
            <slot />
        </main>

        <slot name="dock" />
    </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { NIcon } from 'naive-ui';
import { ChevronBackOutline } from '@vicons/ionicons5';
import './workspace.css';

/**
 * 工作台外壳：顶栏 44（可选扩展第二排 `#subbar` 合体为同一块磨砂玻璃）+ 主区 + 底栏插槽。
 * 两个面板共用它 —— 容器统一是"看起来像同一家的产品"的前提。
 * `busy` 只挡返回：任务在跑时离开，等于把进度条扔了（任务本身还在主进程里）。
 */
withDefaults(defineProps<{ title: string; busy?: boolean }>(), { busy: false });

const emit = defineEmits<{ close: [] }>();

const topRef = ref<HTMLElement | null>(null);
const topHeight = ref(0);
let ro: ResizeObserver | null = null;

function syncTopHeight(): void {
    const el = topRef.value;
    if (!el) return;
    topHeight.value = Math.ceil(el.getBoundingClientRect().height);
}

onMounted(() => {
    syncTopHeight();
    if (typeof ResizeObserver !== 'undefined' && topRef.value) {
        ro = new ResizeObserver(syncTopHeight);
        ro.observe(topRef.value);
    }
});

onBeforeUnmount(() => {
    ro?.disconnect();
    ro = null;
});
</script>
