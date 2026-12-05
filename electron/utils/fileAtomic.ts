import * as fsasync from 'node:fs/promises';
import path from 'node:path';

/**
 * 按主键串行执行异步任务（同一主键严格排队，不同主键互不阻塞）。
 *
 * 用于替代各模块各自维护的 `Map<string, Promise>` 写链，
 * 避免同一文件 / 同一缓存主键的「读-改-写」或「删旧-插新」并发交错。
 */
export function createKeyedQueue(): <T>(key: string, task: () => Promise<T>) => Promise<T> {
    const chains = new Map<string, Promise<void>>();
    return <T>(key: string, task: () => Promise<T>): Promise<T> => {
        const prev = chains.get(key) ?? Promise.resolve();
        const next = prev.then(task, task);
        const tail = next.then(() => undefined, () => undefined);
        chains.set(key, tail);
        tail.finally(() => {
            if (chains.get(key) === tail) chains.delete(key);
        });
        return next;
    };
}

export interface AtomicWriteOptions {
    /** 指定临时文件路径（例如外部盘写封面时用点开头隐藏文件名） */
    tmpPath?: string;
    /** 无外层串行锁时为 tmp 文件名加 pid + 随机后缀，避免并发写冲突 */
    uniqueTmp?: boolean;
}

/**
 * 写临时文件后原子 rename 落位，避免读到写一半的文件；失败时清理残余 tmp。
 */
export async function atomicWrite(
    filePath: string,
    data: string | Uint8Array,
    opts?: AtomicWriteOptions,
): Promise<void> {
    await fsasync.mkdir(path.dirname(filePath), { recursive: true });
    const tmp = opts?.tmpPath
        ?? (opts?.uniqueTmp
            ? `${filePath}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
            : `${filePath}.tmp`);
    try {
        await fsasync.writeFile(tmp, data, typeof data === 'string' ? 'utf8' : undefined);
        await fsasync.rename(tmp, filePath);
    } catch (err) {
        await fsasync.unlink(tmp).catch(() => undefined);
        throw err;
    }
}
