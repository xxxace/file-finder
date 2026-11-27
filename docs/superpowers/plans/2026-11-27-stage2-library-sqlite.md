# Stage 2: `library.sqlite` 领域库与迁移备份 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the standalone `library.sqlite` domain database (`node:sqlite`), migrate legacy `assistant-hits.jsonl` / `javbus-actresses.json` / hardcoded `ALIAS_MAP`, integrate `actors.avatar_sig` with `storageCleanup.ts` and `.ffbak` incremental merge/restore, and sync paths on move/rename for already-tracked works.

**Architecture:** Keep `cache.sqlite` (`nedb.ts`) strictly isolated as volatile disk scan cache. Create `electron/server/libraryDb.ts` using `node:sqlite` (`WAL`, `PRAGMA busy_timeout = 5000`, serialized write queue) to store the 10-field `works` schema, `work_locations`, canonical `actors` (UUID primary key, never string name), `actor_aliases`, `actor_site_refs`, `work_actors`, and `scrape_hits`. Hook `.ffbak` export/restore/merge (`server/index.ts`, `ffbak.ts`) to snapshot `library-before-restore.sqlite` and incrementally merge `library.sqlite` (preserving `manual` records).

**Tech Stack:** Electron 44, Node 24 (`node:sqlite`, `node:test`), TypeScript 5.9, `binStore`, `.ffbak`.

**Spec:** `docs/superpowers/specs/2026-11-27-vertical-workbench-architecture-design.md` (Sections 4, 5.3, 5.4)

## Global Constraints

- `readFolder` / `scanAndCache` MUST NOT read or write `library.sqlite`.
- Uncoded (`confident: false`) or unmatched items MUST NOT enter `works` or `work_locations`.
- Old `assistant-hits.jsonl` records migrate into `scrape_hits (field_kind = 'cover')` only — NEVER set `works.meta_updated_at` from cover-only hits.
- `npm run typecheck` MUST pass after every stage.

## Review Focus

1. Merging an older `.ffbak` backup (or running `从文件还原…`) must NEVER overwrite newer `manual` actor merges or manual `work_actors` assignments in `library.sqlite`, and must snapshot `library-before-restore.sqlite` before modifying the DB.
2. Merging two actors (`mergeActors(fromId, toId)`) inside one transaction must transfer `work_actors` (preserving `manual` provenance on collisions instead of PK constraint error), `actor_aliases`, and `actor_site_refs`, record `from.canonical_name` as a `manual` alias of `toId`, and delete `fromId`.
3. `inventoryRedundantStorage` in `storageCleanup.ts` must include `actors.avatar_sig` alongside `cache_entries` and `playlists.json` so offline actor avatars in `bin.sqlite` are never deleted as orphans.
4. `renameItemController` and `apply.ts` folder-wrap must update `work_locations.rel_path` when a `(serial, oldRelPath)` row exists, without inserting rows for untracked works.
5. Re-running migration on startup when `.migrated` files already exist must be a fast no-op.

---

### Task 1: `libraryDb.ts` Schema, Lifecycle & One-Time Legacy Migration

**Files:**
- Create: `electron/server/libraryDb.ts`
- Modify: `electron/server/index.ts` (startup `initLibraryDb` & shutdown `closeLibraryDb`, plus `DATA_DIR` change hook)
- Modify: `electron/server/assistant/gfriends.ts:62-85` (export `SEED_ALIAS_PAIRS` / keep single seed source)
- Test: `tests/stage2-library-migration.test.ts`

**Interfaces:**
- Consumes: `normalizeActorName` from `electron/server/assistant/textNormalize.ts`; `ALIAS_MAP` seed entries from `electron/server/assistant/gfriends.ts`.
- Produces in `electron/server/libraryDb.ts`: `initLibraryDb(dataDir: string): Promise<void>`, `closeLibraryDb(): Promise<void>`, `snapshotLibraryTo(targetPath: string): Promise<void>`, `getLibraryDb(): DatabaseSync`, tables `works`, `work_locations`, `actors`, `actor_aliases`, `actor_site_refs`, `work_actors`, `scrape_hits`.

- [ ] **Step 1: Write the failing test `tests/stage2-library-migration.test.ts`**

Using a temp `dataDir`:
1. Seed a sample `assistant-hits.jsonl` (including duplicate IDs + tombstone), `javbus-actresses.json` (`starId`, `avatarUrl`), and call `initLibraryDb(tmpDir)`.
2. Verify all 7 tables exist; `scrape_hits` holds active non-tombstone rows (`field_kind = 'cover'`); `works.meta_updated_at` is NOT populated; `actors` + `actor_site_refs` (`site_id = 'javbus'`) + `actor_aliases` (`source = 'seed'`) are populated; source files are renamed to `*.migrated`.
3. Call `initLibraryDb(tmpDir)` a second time and verify idempotency (no duplicates, no crash).

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/stage2-library-migration.test.ts`
Expected: FAIL (`Cannot find module '../electron/server/libraryDb'`).

- [ ] **Step 3: Implement `libraryDb.ts` schema & migration and wire init/close in `server/index.ts`**

Define exact columns matching Spec §5.3 + `director TEXT` in `works`, WAL + `busy_timeout = 5000`, serialized write queue, idempotent seed insertion for `actor_aliases`, and atomic `.migrated` rename after commit.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- tests/stage2-library-migration.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add electron/server/libraryDb.ts electron/server/index.ts electron/server/assistant/gfriends.ts tests/stage2-library-migration.test.ts
git commit -m "feat(stage2): add library.sqlite schema and one-time legacy data migration"
```

---

### Task 2: Domain Repository API (Works, Actors, Aliases, Manual Assign & Merge)

**Files:**
- Create: `electron/server/libraryRepo.ts`
- Test: `tests/stage2-library-repo.test.ts`

**Interfaces:**
- Consumes: `getLibraryDb` from `electron/server/libraryDb.ts`; `normalizeActorName`, `toKanjiVariant` from `electron/server/assistant/textNormalize.ts`.
- Produces in `electron/server/libraryRepo.ts`:
  - `WorkMetadataInput`: `{ workKey: string; title?: string | null; releaseDate?: string | null; duration?: string | null; director?: string | null; studio?: string | null; series?: string | null; tags?: string[] | null; summary?: string | null; actors?: { name: string; link?: string }[]; metaSource: string; markMetaComplete: boolean }`
  - `upsertWorkAndActors(dataDir: string, input: WorkMetadataInput, location?: { serial: string; relPath: string; kind: 'work' | 'bare-file' }): Promise<void>`
  - `resolveOrCreateActor(siteId: string | null, actor: { name: string; link?: string }): string`
  - `assignManualActors(workKey: string, actorIds: string[]): void`
  - `mergeActors(fromActorId: string, toActorId: string): { movedWorks: number; addedAliases: number }`
  - `syncWorkLocationPath(serial: string, oldRelPath: string, newRelPath: string, newKind?: 'work' | 'bare-file'): boolean`
  - `getWorkDetail(workKey: string)`, `listActors(opts?: { q?: string })`, `listWorksMissingActors()`, `importActorAliases(pairs: Array<{ canonical: string; alias: string }>): { added: number }`
  - `getScrapeHit`, `saveScrapeHit`, `markScrapeTombstone`

- [ ] **Step 1: Write the failing test `tests/stage2-library-repo.test.ts`**

Test:
1. `upsertWorkAndActors` resolves actors by `(siteId, externalKey)` first (so renaming `"河北彩花"` -> `"河北彩伽"` with same `/star/ok8` reuses the same `actor_id`), then by `actor_aliases (alias_norm)`, then creates new `actors` UUID.
2. Re-scraping a work (`source = 'scraped'`) preserves existing `work_actors` where `source = 'manual'` and never deletes manual links.
3. `mergeActors(b, a)` transfers works cleanly even when both `a` and `b` are linked to the same work (keeps highest provenance `manual > folder > scraped`), records `b.canonical_name` as alias, and deletes `b`.
4. `syncWorkLocationPath` updates an existing location row and leaves untracked paths untouched.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/stage2-library-repo.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `libraryRepo.ts`**

Implement transactional SQLite operations with normalized keys, `extractSiteActorKey(siteId, link)` helper, provenance priority handling (`manual > folder > scraped`), and read queries for actors & work details.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- tests/stage2-library-repo.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add electron/server/libraryRepo.ts tests/stage2-library-repo.test.ts
git commit -m "feat(stage2): implement libraryRepo for works, actors, aliases, and merges"
```

---

### Task 3: `storageCleanup`, `.ffbak` Incremental Merge/Restore, and Move Sync

**Files:**
- Modify: `electron/server/storageCleanup.ts:1-62,120-295`
- Modify: `electron/utils/ffbak.ts` (allow optional `library` section in `FfbakMeta`, preserving backward-compatible reading of v1/old `.ffbak` packages)
- Modify: `electron/server/index.ts:1696-1955,2295-2480`
- Modify: `electron/server/libraryRepo.ts` (`exportLibrarySnapshot`, `mergeLibrarySnapshot`)
- Test: `tests/stage2-backup-and-cleanup.test.ts`

**Interfaces:**
- Consumes: `collectActorAvatarSigs`, `exportLibrarySnapshot`, `mergeLibrarySnapshot`, `syncWorkLocationPath` from `electron/server/libraryRepo.ts`; `snapshotLibraryTo` from `electron/server/libraryDb.ts`.
- Produces: `storageCleanup.ts` including `collectActorAvatarSigs()` in active `sigs` set + `library-before-restore.sqlite` in leftover cleanup list; `.ffbak` export/restore/merge supporting `library` payload.

- [ ] **Step 1: Write the failing test `tests/stage2-backup-and-cleanup.test.ts`**

Test:
1. `collectActiveSigs` / `inventoryRedundantStorage` does not classify an `actors.avatar_sig` in `binStore` as an orphan even when absent from `cache_entries` and `playlists.json`.
2. `mergeLibrarySnapshot` imports new `works`/`actors` from an older backup while preserving newer local `manual` actor merges and `work_actors` (`manual`).
3. Older `.ffbak` packages without `meta.library` restore cleanly without errors.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/stage2-backup-and-cleanup.test.ts`
Expected: FAIL.

- [ ] **Step 3: Wire `storageCleanup.ts`, `ffbak.ts`, `libraryRepo.ts`, and `server/index.ts`**

- Add `collectActorAvatarSigs()`, `exportLibrarySnapshot()`, `mergeLibrarySnapshot()` in `libraryRepo.ts`.
- Update `storageCleanup.ts` to union `collectActorAvatarSigs()` into referenced sigs and list `library-before-restore.sqlite` in `scanLeftoverFiles`.
- Update `runBackupToFile`, `runRestoreFromFile`, and `runMergeCache` in `server/index.ts` (snapshot `library-before-restore.sqlite` before merging `library` on restore, stream `actors.avatar_sig` images in `.ffbak`).
- Update `renameItemController` in `server/index.ts` to call `syncWorkLocationPath` when renaming an already-tracked file or bundle.

- [ ] **Step 4: Run test suite & `npm run typecheck`**

Run: `npm test && npm run typecheck`
Expected: PASS and exit 0.

- [ ] **Step 5: Commit**

```bash
git add electron/server/libraryRepo.ts electron/server/storageCleanup.ts electron/utils/ffbak.ts electron/server/index.ts tests/stage2-backup-and-cleanup.test.ts
git commit -m "feat(stage2): integrate library.sqlite with orphan cleanup, .ffbak merge, and rename sync"
```
