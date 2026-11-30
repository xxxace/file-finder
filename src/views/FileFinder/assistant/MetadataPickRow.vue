<template>
    <!-- 待补清单的一行：勾选 · 番号 · 位置。只报"这部没资料"，不猜缺哪个字段 -->
    <div class="mp-row">
        <button
            type="button"
            class="ffw-check"
            :class="{ 'is-on': checked }"
            v-tip="checked ? '不补这部' : '补这部'"
            @click="emit('toggle')"
        >
            <n-icon v-if="checked" :component="CheckmarkOutline" :size="12" />
        </button>
        <span class="mp-row__key">{{ target.query || target.name }}</span>
        <span class="mp-row__where" :title="where">{{ where }}</span>
    </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { NIcon } from 'naive-ui';
import { CheckmarkOutline } from '@vicons/ionicons5';
import type { ScanTargetLike } from './coverModel';

const props = defineProps<{ target: ScanTargetLike; checked: boolean }>();
const emit = defineEmits<{ toggle: [] }>();

const where = computed(() =>
    props.target.workRel || props.target.dir || props.target.name || '（根目录）');
</script>

<style lang="less" scoped>
.mp-row {
    display: flex;
    align-items: center;
    gap: var(--ff-sp-3);
    width: 100%;
    min-width: 0;
}

.mp-row__key {
    flex: none;
    min-width: 92px;
    font-size: var(--ff-fs-meta);
    font-weight: 500;
    font-variant-numeric: tabular-nums;
}

.mp-row__where {
    flex: 1 1 auto;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--ff-fs-eyebrow);
    color: var(--ff-text-2);
}
</style>
