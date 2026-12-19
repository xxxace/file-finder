<template>
    <div class="ffo-banner" :role="role">
        <span class="ffo-banner__icon" :class="`is-${kind}`">
            <component :is="iconComp" />
        </span>
        <div class="ffo-banner__text">
            <div v-if="title" class="ffo-banner__title">{{ title }}</div>
            <div class="ffo-banner__body"><slot /></div>
        </div>
        <div v-if="$slots.actions" class="ffo-banner__actions">
            <slot name="actions" />
        </div>
    </div>
</template>

<script setup lang="ts">
/**
 * 页内告警条（替代 `n-alert`，全站所有"页面内提醒"共用这一份）。
 *
 * 视觉：与卡片同一套玻璃材质（`--ff-glass-bg` / `--ff-glass-shadow`）+ 卡片圆角；
 * 语义色只染左侧圆形图标章（弱水洗底 + 图形级状态色），整条不铺彩色底。
 * 有 `#actions` 槽时操作按钮贴右居中，不改变正文行高。
 * `icon` 可覆盖默认语义图标（如离线提示传 CloudOfflineOutline）。
 */
import { computed } from 'vue';
import { CheckmarkCircleOutline, InformationCircleOutline, WarningOutline, CloseCircleOutline } from '@vicons/ionicons5';
import type { OverlayKind } from './store';
import './overlay.css';

const props = defineProps<{
    /** 与 n-alert 的 type 同名（含 'default'），未知值一律当 info。 */
    type?: string;
    title?: string;
    icon?: unknown;
}>();

const kind = computed<OverlayKind>(() => {
    const t = props.type;
    return t === 'success' || t === 'warning' || t === 'error' ? t : 'info';
});

const ICONS: Record<OverlayKind, unknown> = {
    success: CheckmarkCircleOutline,
    info: InformationCircleOutline,
    warning: WarningOutline,
    error: CloseCircleOutline,
};

const iconComp = computed(() => props.icon ?? ICONS[kind.value]);

/** 警告/错误需要读屏立即播报；信息/成功用礼貌播报，不打断当前朗读。 */
const role = computed(() => (kind.value === 'warning' || kind.value === 'error' ? 'alert' : 'status'));
</script>
