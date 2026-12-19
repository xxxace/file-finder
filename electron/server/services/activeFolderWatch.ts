/**
 * 当前停驻目录的轻量单点监听（仅在用户在文件页停留在某个在线未缓存目录时生效）。
 *
 * 约束（硬件保护）：最多只持有 1 个 `fs.FSWatcher` 句柄；切走目录、回到首页、切走页面或关窗时
 * 必须立即 `close()`，避免占用外接移动硬盘句柄导致 Windows 无法安全弹出设备。
 */
import * as fs from 'node:fs';
import { excludedFiles } from './folderCache';
import { markEphemeralNeedsRevalidate } from './ephemeralFolder';
import type { FolderWatchDirtyEvent, OpenMode } from '../../../shared/contracts';

export interface ActiveWatchTarget {
    fullPath: string;
    serial: string;
    relPath: string;
    mode: OpenMode;
}

const DEBOUNCE_MS = 350;

let currentTarget: ActiveWatchTarget | null = null;
let watcher: fs.FSWatcher | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

const listeners = new Set<(ev: FolderWatchDirtyEvent) => void>();

const targetKey = (t: ActiveWatchTarget) =>
    `${t.serial}\u0000${t.relPath.toLowerCase()}\u0000${t.mode}\u0000${t.fullPath.replace(/\\/g, '/').toLowerCase()}`;

function isRelevantChange(rawName: string | Buffer | null | undefined, recursive: boolean): boolean {
    if (!rawName) return true;
    const rel = String(rawName).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!rel) return true;
    const parts = rel.split('/').filter(Boolean);
    if (parts.length === 0) return true;
    // 只关心当前层及 cover 模式下一级作品子目录内部的文件变动，忽略更深层子树噪声
    if (recursive && parts.length > 2) return false;
    for (const seg of parts) {
        if (seg.startsWith('.') || excludedFiles.includes(seg)) return false;
    }
    return true;
}

function emitDirty(target: ActiveWatchTarget): void {
    const ev: FolderWatchDirtyEvent = {
        path: target.fullPath,
        serial: target.serial,
        relPath: target.relPath,
        mode: target.mode,
    };
    for (const fn of listeners) {
        try {
            fn(ev);
        } catch {
            // 单个订阅方异常不影响其余订阅方
        }
    }
}

function scheduleDirty(target: ActiveWatchTarget): void {
    markEphemeralNeedsRevalidate(target.serial, target.relPath, target.mode, true);
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (!currentTarget || targetKey(currentTarget) !== targetKey(target)) return;
        emitDirty(target);
    }, DEBOUNCE_MS);
}

/** 释放监听句柄与待发定时器，但保留 `currentTarget`（SSE 重连/重新订阅时据此恢复监听） */
function suspendActiveFolderWatch(): void {
    if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
    }
    if (watcher) {
        try {
            watcher.close();
        } catch {
            // 盘已拔出或句柄已失效时静默忽略
        }
        watcher = null;
    }
}

export function stopActiveFolderWatch(): void {
    suspendActiveFolderWatch();
    currentTarget = null;
}

function attachWatcher(target: ActiveWatchTarget): fs.FSWatcher | null {
    const useRecursive = target.relPath !== '' && (process.platform === 'win32' || process.platform === 'darwin');

    const attach = (recursive: boolean): fs.FSWatcher => {
        return fs.watch(target.fullPath, { persistent: false, recursive }, (_event, filename) => {
            if (!isRelevantChange(filename, recursive)) return;
            scheduleDirty(target);
        });
    };

    let next: fs.FSWatcher;
    try {
        next = attach(useRecursive);
    } catch {
        if (!useRecursive) return null;
        try {
            next = attach(false);
        } catch {
            return null;
        }
    }
    next.on('error', () => {
        const snapshot = currentTarget;
        stopActiveFolderWatch();
        if (snapshot) {
            markEphemeralNeedsRevalidate(snapshot.serial, snapshot.relPath, snapshot.mode, true);
            emitDirty(snapshot);
        }
    });
    return next;
}

export function setActiveFolderWatch(target: ActiveWatchTarget | null): boolean {
    if (!target) {
        stopActiveFolderWatch();
        return false;
    }
    if (currentTarget && watcher && targetKey(currentTarget) === targetKey(target)) {
        return true;
    }

    stopActiveFolderWatch();
    const next: ActiveWatchTarget = { ...target };
    currentTarget = next;
    watcher = attachWatcher(next);
    if (!watcher) {
        currentTarget = null;
        return false;
    }
    return true;
}

export function subscribeActiveFolderWatch(fn: (ev: FolderWatchDirtyEvent) => void): () => void {
    listeners.add(fn);
    // SSE 断线重连 / 新订阅接入：期望目标仍在但句柄曾被 suspend ⇒ 恢复监听
    if (currentTarget && !watcher) {
        watcher = attachWatcher(currentTarget);
    }
    return () => {
        listeners.delete(fn);
        // 没有订阅者时先收句柄（避免占外接盘），但保留目标供重连恢复；离开由 /watchFolder(null) 或关窗清空
        if (listeners.size === 0) {
            suspendActiveFolderWatch();
        }
    };
}

export function getActiveWatchTargetForTest(): ActiveWatchTarget | null {
    return currentTarget ? { ...currentTarget } : null;
}
