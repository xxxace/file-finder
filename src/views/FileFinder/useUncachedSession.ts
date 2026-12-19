import { computed, onDeactivated, onMounted, onUnmounted, shallowRef, watch, type Ref } from 'vue';
import {
    cacheFolder,
    isFolderCached,
    unCacheFolder,
    watchFolder,
    watchFolderStreamUrl,
} from '@/api/browse';
import { isCacheableDrivePath, sessionFolderKey } from './sessionPath';
import type { OverlayKind, ToastAction } from '@/components/Overlay/store';
import type { FolderWatchDirtyEvent, OpenMode } from '../../../shared/contracts';

export { isCacheableDrivePath, normalizeSessionFolderPath, sessionFolderKey } from './sessionPath';

export interface UncachedSessionDeps {
    pageActive: Readonly<Ref<boolean>>;
    currentPath: Readonly<Ref<string>>;
    currentMode: Readonly<Ref<OpenMode>>;
    canWatchCurrent: Readonly<Ref<boolean>>;
    canShowStatusPill: Readonly<Ref<boolean>>;
    notify: (type: OverlayKind, title?: string, message?: string, opts?: { silent?: boolean; duration?: number; action?: ToastAction }) => void;
    onDirty: (path: string, mode: OpenMode) => void;
    onCacheChanged?: (path: string, mode: OpenMode, cached: boolean) => void;
}

export function useUncachedSession(deps: UncachedSessionDeps) {
    /** 本次运行期间用户明确选过「仅打开（不缓存）」的目录，退出应用自动清空 */
    const sessionNoSaveKeys = new Set<string>();

    const currentFolderCached = shallowRef<boolean | null>(null);
    const promotingCache = shallowRef(false);
    const promotedJustNow = shallowRef(false);

    let syncSeq = 0;
    let promotedTimer: ReturnType<typeof setTimeout> | null = null;
    let stream: EventSource | null = null;
    let lastFocusCheckAt = 0;

    const clearPromotedFlash = () => {
        if (promotedTimer !== null) {
            clearTimeout(promotedTimer);
            promotedTimer = null;
        }
        promotedJustNow.value = false;
    };

    const hasSessionNoSave = (path: string, mode: OpenMode) =>
        sessionNoSaveKeys.has(sessionFolderKey(path, mode));

    const markSessionNoSave = (path: string, mode: OpenMode) => {
        if (!isCacheableDrivePath(path)) return;
        sessionNoSaveKeys.add(sessionFolderKey(path, mode));
    };

    const clearSessionNoSave = (path: string, mode: OpenMode) => {
        sessionNoSaveKeys.delete(sessionFolderKey(path, mode));
    };

    /** 更新当前屏的永久缓存态，供地址栏胶囊与实时监听共用（带序号防竞态） */
    const syncCacheStatus = async (path: string, mode: OpenMode, cachedHint?: boolean) => {
        const seq = ++syncSeq;
        clearPromotedFlash();
        if (!isCacheableDrivePath(path) || !deps.canShowStatusPill.value) {
            currentFolderCached.value = null;
            return;
        }
        if (cachedHint !== undefined) {
            currentFolderCached.value = cachedHint;
            return;
        }
        try {
            const res = await isFolderCached(path, mode);
            if (seq !== syncSeq) return;
            currentFolderCached.value = res.cacheable ? res.cached : null;
            if (res.cacheable && res.cached) clearSessionNoSave(path, mode);
        } catch {
            if (seq === syncSeq) currentFolderCached.value = null;
        }
    };

    /** 来自后台核对或其它流程的就地同步：不触发额外的 isFolderCached 请求 */
    const applySyncedCacheState = (path: string, mode: OpenMode, cached: boolean) => {
        if (cached) clearSessionNoSave(path, mode);
        if (sessionFolderKey(deps.currentPath.value, deps.currentMode.value) !== sessionFolderKey(path, mode)) {
            return;
        }
        clearPromotedFlash();
        currentFolderCached.value = deps.canShowStatusPill.value ? cached : null;
    };

    const showUncachedPill = computed(() =>
        deps.canShowStatusPill.value
        && (currentFolderCached.value === false || promotedJustNow.value),
    );

    const promoteCurrentToCache = async () => {
        const path = deps.currentPath.value;
        const mode = deps.currentMode.value;
        if (!isCacheableDrivePath(path) || promotingCache.value || promotedJustNow.value) return;

        promotingCache.value = true;
        try {
            await cacheFolder({ path, mode });
            clearSessionNoSave(path, mode);
            deps.onCacheChanged?.(path, mode, true);

            if (sessionFolderKey(deps.currentPath.value, deps.currentMode.value) === sessionFolderKey(path, mode)) {
                currentFolderCached.value = true;
                promotedJustNow.value = true;
                if (promotedTimer !== null) clearTimeout(promotedTimer);
                promotedTimer = setTimeout(() => {
                    promotedTimer = null;
                    promotedJustNow.value = false;
                }, 1100);
            }

            deps.notify('success', '已缓存该文件夹', path, {
                duration: 5000,
                action: {
                    label: '撤销',
                    onClick: async () => {
                        try {
                            await unCacheFolder(path, mode);
                            markSessionNoSave(path, mode);
                            deps.onCacheChanged?.(path, mode, false);
                            if (sessionFolderKey(deps.currentPath.value, deps.currentMode.value) === sessionFolderKey(path, mode)) {
                                clearPromotedFlash();
                                currentFolderCached.value = deps.canShowStatusPill.value ? false : null;
                            }
                            deps.notify('info', '已撤销缓存', path);
                        } catch (err) {
                            deps.notify('error', '撤销缓存失败', String(err));
                        }
                    },
                },
            });
        } catch (err) {
            deps.notify('error', '缓存文件夹失败', String(err));
        } finally {
            promotingCache.value = false;
        }
    };

    const watchTarget = computed<{ path: string; mode: OpenMode } | null>(() => {
        if (!deps.pageActive.value || !deps.canWatchCurrent.value) return null;
        if (currentFolderCached.value !== false) return null;
        const p = deps.currentPath.value;
        if (!isCacheableDrivePath(p)) return null;
        return { path: p, mode: deps.currentMode.value };
    });

    const disconnectStream = () => {
        if (stream) {
            stream.close();
            stream = null;
        }
    };

    const ensureStream = () => {
        if (stream || typeof EventSource === 'undefined') return;
        const es = new EventSource(watchFolderStreamUrl());
        es.onmessage = (event) => {
            if (!deps.pageActive.value) return;
            const cur = watchTarget.value;
            if (!cur) return;
            try {
                const payload = JSON.parse(event.data) as FolderWatchDirtyEvent;
                if (sessionFolderKey(payload.path, payload.mode) === sessionFolderKey(cur.path, cur.mode)) {
                    lastFocusCheckAt = Date.now();
                    deps.onDirty(cur.path, cur.mode);
                }
            } catch {
                // 忽略非 JSON 心跳或畸形消息
            }
        };
        stream = es;
    };

    watch(
        watchTarget,
        (target, prev) => {
            const nextKey = target ? sessionFolderKey(target.path, target.mode) : '';
            const prevKey = prev ? sessionFolderKey(prev.path, prev.mode) : '';
            if (nextKey === prevKey) return;
            if (target) {
                ensureStream();
                void watchFolder({ path: target.path, mode: target.mode }).catch(() => undefined);
            } else {
                void watchFolder({ path: null }).catch(() => undefined);
            }
        },
        { immediate: true },
    );

    const onWindowFocus = () => {
        if (!deps.pageActive.value) return;
        const cur = watchTarget.value;
        if (!cur) return;
        const now = Date.now();
        if (now - lastFocusCheckAt < 800) return;
        lastFocusCheckAt = now;
        deps.onDirty(cur.path, cur.mode);
    };

    onMounted(() => {
        if (typeof window !== 'undefined') {
            window.addEventListener('focus', onWindowFocus);
        }
    });

    onDeactivated(() => {
        disconnectStream();
        void watchFolder({ path: null }).catch(() => undefined);
    });

    onUnmounted(() => {
        clearPromotedFlash();
        disconnectStream();
        if (typeof window !== 'undefined') {
            window.removeEventListener('focus', onWindowFocus);
        }
        void watchFolder({ path: null }).catch(() => undefined);
    });

    return {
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
    };
}
