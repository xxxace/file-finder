/**
 * 演员脸图的三态解析（**唯一真相源**）：
 *   ① 真头像（bin 缩略图键）→ 服务端 `/thumb`
 *   ② 已标记跳过、无真图     → 内置 "Now Printing" 占位图（打包资源，离线可用）
 *   ③ 都不是                 → null（调用方回落首字占位）
 */
import defaultAvatar from '@/assets/avatar-default.webp';
import { thumbUrl } from '@/utils/thumb';
import type { ActorSummaryRow } from '@/api/library';

export const DEFAULT_AVATAR_URL = defaultAvatar;

export function actorFaceUrl(actor: Pick<ActorSummaryRow, 'avatarThumb' | 'avatarSkip'>): string | undefined {
    if (actor.avatarThumb) return thumbUrl(actor.avatarThumb);
    if (actor.avatarSkip) return DEFAULT_AVATAR_URL;
    return undefined;
}
