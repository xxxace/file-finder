# Stage 1: 模型与清障奠基 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate the fake `type: 'image'` directory-collapse disguise and `thumb`/`avatar` field split across cache, playlist, and grid layers, support same-directory subtitle files without breaking playback, and extract unified text-normalization + work-identity contracts.

**Architecture:** Introduce `FileKind = 'folder' | 'work' | 'image' | 'video' | 'file'` plus `folderRole?: 'person' | 'category'` and unified `thumb` across `FileInfo` and `WiredFileInfo`, while keeping read-time compatibility for legacy `type === 'image' && files?.length > 0` blobs in `cache.sqlite` and `playlists.json`. Restrict `handleCover` / `liveHandleCover` so photo-only folders never collapse and multi-video folders only collapse when all videos share one `workKey`, while `openDecision` and `FileFinder` count only `VIDEO_EXT` entries so same-directory subtitles (`.srt`/`.ass`/etc.) stay invisible to playback branching.

**Tech Stack:** Electron 44, Node 24 (`node:test`, `node:assert/strict`), TypeScript 5.9, Vue 3, esbuild (via Vite dependency).

**Spec:** `docs/superpowers/specs/2026-11-27-vertical-workbench-architecture-design.md` (Sections 2, 5.1, 5.2 L2)

## Global Constraints

- Only `src/styles/tokens.css` defines colors/radii/shadows; `.vue`/`.ts` UI code must NEVER use `#hex` or `rgba(...)` literals (use `var(--ff-*)`).
- Zero extra reads on cold/offline drives during browse/scan (`cache.sqlite` / `playlists.json` backward-compatible without forcing disk re-scan).
- Subtitles reside in the **same directory** as the video (never wrap in `subs/` subdirs); any nested subdirectory inside a directory prevents `work` collapse.
- `npm run typecheck` (`vue-tsc --noEmit && tsc -p tsconfig.electron.json`) MUST pass after completion.

## Review Focus

1. Legacy `cache.sqlite` rows and `playlists.json` entries saved before Stage 1 have `type: 'image'` + `files: [...]` and no `folderRole` — every reader (`openDecision`, `playlist`, `FileFinder`, `assistant/scan`, `assistant/apply`) must still treat them as works without breaking playback or stars.
2. Photo-only folders (e.g., `某套图/001.jpg, 002.jpg, 003.jpg` with 0 videos) must stay `type: 'folder'` and keep `001.jpg` visible inside.
3. Single-video folders containing same-dir `.srt`/`.ass`/`.nfo` sidecars (`files` has 3 entries, 1 video) must open the video directly on `Enter`/double-click without triggering `pick-from-list` or showing a "3 files" badge.
4. Multi-video folders with `cover.jpg` or a non-reserved image (`精选集/cover.jpg` + `SSIS-001.mp4` + `IPX-002.mp4`) must stay `type: 'folder'`, whereas multi-part folders (`SSIS-001/SSIS-001.jpg` + `SSIS-001-CD1.mp4` + `SSIS-001-CD2.mp4`) must collapse to `type: 'work'` and trigger `pick-from-list`.
5. `renameItemController` and `/preview?p=...` rely on `fileNameOf(item)` resolving to the actual cover file on disk when `type === 'work'`, so `item.name`/`item.ext` must keep the cover filename stem/ext rather than overwriting with folder name.

---

### Task 1: Test Runner Harness, Media Extensions & Shared Text/Identity Layer

**Files:**
- Create: `scripts/run-tests.mjs`
- Create: `electron/server/subtitleExt.ts`
- Create: `electron/server/assistant/textNormalize.ts`
- Modify: `package.json` (`"test"` script)
- Modify: `electron/server/assistant/match.ts:1-85`
- Test: `tests/stage1-identity-normalize.test.ts`

**Interfaces:**
- Produces in `electron/server/subtitleExt.ts`: `SUBTITLE_EXT: readonly string[]`, `isSubtitle(ext: string): boolean`, `isSubtitleFile(filename: string): boolean`.
- Produces in `electron/server/assistant/textNormalize.ts`: `KANJI_MAP: Record<string, string>`, `toKanjiVariant(name: string): string`, `normalizeActorName(name: string): string`, `cleanActorFolderName(raw: string, isWorkId: (s: string) => boolean): string`, `relOfPath(dir: string): string`.
- Produces in `electron/server/assistant/match.ts`: `WorkIdentity { workKey: string; displayQuery: string; part?: number; confident: boolean }`, `WorkIdentityResolver` interface, `defaultWorkIdentityResolver: WorkIdentityResolver`, `resolveWorkIdentity(fileBase: string): WorkIdentity` (while keeping `parseTitle` exported).

- [ ] **Step 1: Add `scripts/run-tests.mjs` and `"test"` script in `package.json`**

Create a lightweight test runner using `esbuild` (bundled with `vite`) to compile `tests/**/*.test.ts` to a temporary `.mjs` bundle (externalizing `electron` and `node:*`) and execute via `node --test`. Add `"test": "node scripts/run-tests.mjs"` to `package.json`.

- [ ] **Step 2: Write the failing test `tests/stage1-identity-normalize.test.ts`**

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { isSubtitleFile } from '../electron/server/subtitleExt';
import { normalizeActorName, toKanjiVariant, cleanActorFolderName, relOfPath } from '../electron/server/assistant/textNormalize';
import { resolveWorkIdentity, parseTitle } from '../electron/server/assistant/match';

test('subtitle extension detection recognizes same-dir subtitle sidecars', () => {
    assert.equal(isSubtitleFile('SSIS-001.zh.srt'), true);
    assert.equal(isSubtitleFile('SSIS-001.ASS'), true);
    assert.equal(isSubtitleFile('SSIS-001.mp4'), false);
});

test('textNormalize unifies kanji variants, actor cleaning, and anchor rel paths', () => {
    assert.equal(toKanjiVariant('三上悠亚'), '三上悠亜');
    assert.equal(toKanjiVariant('桥本有菜'), '橋本有菜');
    assert.equal(normalizeActorName(' 三上·悠亜 '), '三上悠亜');
    assert.equal(cleanActorFolderName('[S1] 河北彩花 4K', (s) => !!parseTitle(s).id), '河北彩花');
    assert.equal(cleanActorFolderName('SSIS-001', (s) => !!parseTitle(s).id), '');
    assert.equal(relOfPath('#ABCD1234/演员/SSIS-001'), '演员/SSIS-001');
    assert.equal(relOfPath('H:\\影片\\SSIS-001\\'), '影片/SSIS-001');
});

test('resolveWorkIdentity maps strict IDs cleanly and flags non-IDs unconfident', () => {
    assert.deepEqual(resolveWorkIdentity('ssis-001-cd2'), {
        workKey: 'SSIS-001', displayQuery: 'SSIS-001', part: 2, confident: true,
    });
    assert.equal(resolveWorkIdentity('旅行记录').confident, false);
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `npm test -- tests/stage1-identity-normalize.test.ts`
Expected: FAIL (`Cannot find module '../electron/server/subtitleExt'` / `'../electron/server/assistant/textNormalize'`).

- [ ] **Step 4: Implement `subtitleExt.ts`, `textNormalize.ts`, and `WorkIdentityResolver` in `match.ts`**

- `subtitleExt.ts`: define `SUBTITLE_EXT = ['srt', 'ass', 'ssa', 'vtt', 'sub', 'idx', 'sup']`, `isSubtitle(ext)`, `isSubtitleFile(filename)`.
- `textNormalize.ts`: merge the union of `KANJI_MAP` entries from `gfriends.ts` and `javbus.ts`, move `normalizeActorName` from `match.ts` (re-export from `match.ts` for compat), implement `cleanActorFolderName`, and unify `relOfPath`.
- `match.ts`: keep `parseTitle` and `ID_PATTERNS` intact; add `WorkIdentity`, `WorkIdentityResolver`, `defaultWorkIdentityResolver`, and `resolveWorkIdentity(fileBase)`.

- [ ] **Step 5: Run test and verify it passes**

Run: `npm test -- tests/stage1-identity-normalize.test.ts`
Expected: PASS (3/3).

- [ ] **Step 6: Commit**

```bash
git add package.json scripts/run-tests.mjs electron/server/subtitleExt.ts electron/server/assistant/textNormalize.ts electron/server/assistant/match.ts tests/stage1-identity-normalize.test.ts
git commit -m "refactor(stage1): add test runner, subtitle extensions, textNormalize, and WorkIdentityResolver"
```

---

### Task 2: Unified `work` / `folderRole` Classification, `cacheCodec`, and `wire()` Output

**Files:**
- Modify: `electron/server/dirCover.ts:1-29`
- Modify: `electron/server/cacheCodec.ts:1-90`
- Modify: `electron/server/index.ts:72-150,260-295,365-450,466-589,647-791,2157-2265`
- Test: `tests/stage1-folder-classify.test.ts`

**Interfaces:**
- Produces in `electron/server/dirCover.ts`: `PERSON_COVER_FILES = ['avatar.jpg', 'avatar.webp']`, `CATEGORY_COVER_FILES = ['cover.jpg', 'cover.webp']`, `DIR_COVER_FILES` (combined order), `GENERIC_COVER_NAMES: readonly string[]`, `classifyDirCoverName(filename: string): 'person' | 'category' | null`.
- Produces in `electron/server/index.ts`: `FileKind = 'folder' | 'work' | 'image' | 'video' | 'file'`, `FolderRole = 'person' | 'category'`, `FileInfo.folderRole?: FolderRole`, `WiredFileInfo` with `thumb?: string` & `folderRole?: FolderRole` (removing `avatar?: string`), exported pure helper `evaluateWorkBundle(...)` (no `fs` dependencies so unit tests exercise exact classification without disk mocking or alongside temp dirs).

- [ ] **Step 1: Write the failing test `tests/stage1-folder-classify.test.ts`**

Test against temp directories (or pure decision helper + `readFolder` / `encodeCacheData` / `decodeCacheData`):
1. Photo-only folder (`001.jpg`, `002.jpg`, `003.jpg`, 0 videos) stays `type: 'folder'`, not collapsed.
2. Single-video folder with `SSIS-001.jpg` + `SSIS-001.mp4` + `SSIS-001.srt` collapses to `type: 'work'`, `isDirectory: false`, `name: 'SSIS-001'`, `ext: 'jpg'`, `files: [{ name: 'SSIS-001.mp4', ... }, { name: 'SSIS-001.srt', ... }]`.
3. Folder with `<dirName>.jpg` AND a nested subfolder (`subs/` or child work) stays `type: 'folder'` (zero-exception subdir gate).
4. Folder with `cover.jpg` + `SSIS-001-CD1.mp4` + `SSIS-001-CD2.mp4` (same `workKey`) collapses to `type: 'work'`; folder with `cover.jpg` + `SSIS-001.mp4` + `IPX-002.mp4` (different works) stays `type: 'folder'`, `folderRole: 'category'`.
5. Folder with `avatar.jpg` + child dirs (or bare videos) stays `type: 'folder'`, `folderRole: 'person'`.
6. `encodeCacheData` / `decodeCacheData` round-trips `type: 'work'` and `folderRole: 'person'`, AND cleanly decodes legacy `type: 'image'` + `files` blobs.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/stage1-folder-classify.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `dirCover.ts`, `cacheCodec.ts`, and `server/index.ts` changes**

- Update `dirCover.ts` with `PERSON_COVER_FILES`, `CATEGORY_COVER_FILES`, `DIR_COVER_FILES`, `GENERIC_COVER_NAMES`, and `classifyDirCoverName`.
- Update `FileKind`, `FolderRole`, `FileInfo`, `WiredFileInfo` (`thumb`, `folderRole`, remove `avatar`), `pickFileInfo`, `makeDirCover` (returns `{ sig, mtime, bytes, role }`), `handleCover` (require >=1 `VIDEO_EXT`, enforce zero-subdir gate first, enforce `workKey` agreement when >1 video & cover is generic/non-dirName, keep cover `name`/`ext`), `wire()` (emit `thumb` uniformly for all types including `folder`, keep `preview` eligible for `work` & `image`), `globalSearchController` (`type === 'image' || type === 'work'`), and `planBundleInnerRenames` (reuse `GENERIC_COVER_NAMES` from `dirCover.ts` instead of duplicating `GENERIC_COVER_STEMS`, and count `VIDEO_EXT` files for single-video fallback).
- Update `cacheCodec.ts` (`SlimFileInfo.r?: 'p' | 'c'`) to round-trip `folderRole` compactly.

- [ ] **Step 4: Run tests & `npm run typecheck`**

Run: `npm test -- tests/stage1-folder-classify.test.ts`
Expected: PASS (note: run `typecheck` after Task 4 once frontend callers are updated too, or verify backend compiles cleanly).

- [ ] **Step 5: Commit**

```bash
git add electron/server/dirCover.ts electron/server/cacheCodec.ts electron/server/index.ts tests/stage1-folder-classify.test.ts
git commit -m "feat(stage1): introduce work type, folderRole, unified thumb, and safe bundle collapse"
```

---

### Task 3: Backend Consumers (`nedb`, `playlist`, `assistant/scan`, `assistant/apply`)

**Files:**
- Modify: `electron/server/nedb.ts:216-265,905-974`
- Modify: `electron/server/playlistStore.ts:20-38`
- Modify: `electron/server/playlist.ts:51-180,200-235`
- Modify: `electron/server/assistant/scan.ts:138-245,285-410,558-612`
- Modify: `electron/server/assistant/apply.ts:428-461`
- Test: `tests/stage1-backend-consumers.test.ts`

**Interfaces:**
- Consumes: `FileKind`, `FolderRole` from `electron/server/index.ts`; `classifyDirCoverName`, `GENERIC_COVER_NAMES` from `electron/server/dirCover.ts`; `relOfPath` from `electron/server/assistant/textNormalize.ts`; `resolveWorkIdentity` from `electron/server/assistant/match.ts`.
- Produces: `isWorkEntry(item: { type: string; files?: unknown[] }): boolean` helper (returns `true` for `type === 'work'` or legacy `type === 'image' && Array.isArray(item.files) && item.files.length > 0`).

- [ ] **Step 1: Write the failing test `tests/stage1-backend-consumers.test.ts`**

Test:
1. `collectTunnelCovers` (`nedb.ts`) collects both `type === 'work'` and legacy `type === 'image'` (with/without `files`), while excluding `type === 'folder'` (even when `folder.sig` is set) and deduplicating `GENERIC_COVER_NAMES`.
2. `cacheRelOfItem`, `reconcileItemWithCache`, and wired output in `playlist.ts` treat both `work` and legacy `type: 'image' + files` identically, emitting `thumb` (never `avatar`) and `folderRole`.
3. `scan.ts` (`evaluateDocs`, `liveHandleCover`, `collectFaces`) recognizes `type === 'work'` (and legacy `image` work cards) in `faced` / `hasImage` / `collectFaces` so already-covered works are not re-flagged as missing covers, and photo-only folders are not collapsed by `liveHandleCover`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/stage1-backend-consumers.test.ts`
Expected: FAIL.

- [ ] **Step 3: Update `nedb.ts`, `playlistStore.ts`, `playlist.ts`, `scan.ts`, and `apply.ts`**

- `nedb.ts`: import `GENERIC_COVER_NAMES` from `./dirCover`; update `collectTunnelCovers` filter to require `it.type === 'work' || it.type === 'image'` (plus `!it.isDirectory`).
- `playlistStore.ts`: widen `PlaylistItem['type']` to `FileKind`, add optional `folderRole?: FolderRole`.
- `playlist.ts`: update `cacheRelOfItem`, `reconcileItemWithCache`, `CardSnapshot`, and wire assembly to support `work` + `folderRole` + unified `thumb` while preserving backward compat with legacy `type === 'image' && Array.isArray(files)` items.
- `scan.ts`: import `relOfPath` from `./textNormalize`; mirror the exact `handleCover` rules in `liveHandleCover` (require video, zero-subdir gate, `workKey` agreement on multi-video generic cover); handle `type === 'work'` alongside `'image'` in `evaluateDocs` (`faced` / `hasImage`) and `collectFaces`.
- `apply.ts`: update `syncPlaylistsAfterApply` (`hit.type === 'work' || hit.type === 'image'`).

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- tests/stage1-backend-consumers.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add electron/server/nedb.ts electron/server/playlistStore.ts electron/server/playlist.ts electron/server/assistant/scan.ts electron/server/assistant/apply.ts tests/stage1-backend-consumers.test.ts
git commit -m "refactor(stage1): align nedb, playlist, scan, and apply with work/folderRole model"
```

---

### Task 4: Frontend Playback, Preview, Pick Mode & Card Display Updates

**Files:**
- Modify: `src/views/FileFinder/openDecision.ts:1-123`
- Modify: `src/views/FileFinder/useFileListPopover.ts:15-75,120-136`
- Modify: `src/views/FileFinder/file-meta.ts:1-69`
- Modify: `src/views/FileFinder/usePickMode.ts:30-56`
- Modify: `src/views/FileFinder/usePreview.ts:345-355`
- Modify: `src/views/FileFinder/useScanFlow.ts:350-365`
- Modify: `src/views/FileFinder/index.vue:265-305,1208-1225,1325-1340,1880-1900`
- Test: `tests/stage1-open-decision.test.ts`

**Interfaces:**
- Consumes: `WiredFileInfo` (`type`, `folderRole`, `thumb`, `files`) from `electron/server/index.ts`; `VIDEO_EXT` / `isVideo` pattern.
- Produces in `openDecision.ts`: `playableVideosOf(files?: FileEntry[]): FileEntry[]`, updated `isDirCard` (true for `type === 'work'` or legacy `type === 'image' && files?.length > 0`), updated `isMultiFileCard` (true when `playableVideosOf(item.files).length > 1`), updated `decideOpen`.

- [ ] **Step 1: Write the failing test `tests/stage1-open-decision.test.ts`**

Test:
1. `type: 'work'` with `[SSIS-001.mp4, SSIS-001.zh.srt, SSIS-001.ass]` -> `isDirCard === true`, `isMultiFileCard === false`, `decideOpen === { kind: 'open-item' }`.
2. `type: 'work'` with `[SSIS-001-CD1.mp4, SSIS-001-CD2.mp4, SSIS-001-CD1.srt]` -> `isMultiFileCard === true`, `decideOpen === { kind: 'pick-from-list' }`, `playableVideosOf` excludes `.srt`.
3. Legacy `type: 'image'` with `[a.mp4, a.srt]` still yields `decideOpen === { kind: 'open-item' }`; true image (`type: 'image'`, no `files`) yields `{ kind: 'preview' }`; `type: 'folder'` yields `{ kind: 'drill', ... }`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/stage1-open-decision.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement frontend updates**

- `openDecision.ts`: add `playableVideosOf`, update `isDirCard`, `isMultiFileCard`, `decideOpen` to recognize `work` + legacy `image + files` and count playable videos rather than raw `files.length`.
- `useFileListPopover.ts`: show playable video files when `playableVideosOf(item.files).length > 1` (fallback to full list only if 0 videos).
- `file-meta.ts`: `previewUrlOf` allows `type === 'image' || type === 'work'`; `displaySrcOf` uses `item.thumb` for folders too (`item.type === 'folder' ? (item.thumb ? thumbUrl(item.thumb) : folderIcon) : thumbUrl(item.thumb)`).
- `usePickMode.ts`: `isPickable` checks `item.type === 'work' || item.type === 'image' || (item.type === 'folder' && !!item.thumb)`.
- `usePreview.ts`: `isIconEntry` checks `!!f && f.type === 'folder' && !f.thumb`.
- `useScanFlow.ts`: replace `(it.thumb || it.avatar)` with `it.thumb`.
- `FileFinder/index.vue`:
  - Line 270: `(item.type === 'work' || item.type === 'image' || item.type === 'video') && !!item.thumb`
  - Line 277: `v-else-if="item.type === 'folder' && !!item.thumb"` (`:src="thumbUrl(item.thumb)"`, optional class when `item.folderRole === 'person'`)
  - Line 295: badge count uses `playableVideosOf(item.files).length` for `work`/bundle cards so 1 video + subtitles shows no misleading "3 个文件" badge
  - Line 1218: `snapshotOf` uses `thumb: item.thumb`
  - Line 1886: `openFile` treats `item.type === 'work' || item.type === 'image'` by finding first `VIDEO_EXT` in `files`

- [ ] **Step 4: Run full test suite & `npm run typecheck`**

Run: `npm test && npm run typecheck`
Expected: All tests PASS and `typecheck` exits 0 with zero errors.

- [ ] **Step 5: Commit**

```bash
git add src/views/FileFinder/openDecision.ts src/views/FileFinder/useFileListPopover.ts src/views/FileFinder/file-meta.ts src/views/FileFinder/usePickMode.ts src/views/FileFinder/usePreview.ts src/views/FileFinder/useScanFlow.ts src/views/FileFinder/index.vue tests/stage1-open-decision.test.ts
git commit -m "refactor(stage1): update FileFinder card rendering, playback, and preview for work/folderRole"
```
