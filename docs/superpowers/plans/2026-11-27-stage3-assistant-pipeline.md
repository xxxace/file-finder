# Stage 3: 助手管道收编与 10 字段规则引擎 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Upgrade `SiteRule` to collect the locked 10-field contract with capability-based completion, unify `avatar*` scraping and disk writes into the main L1–L4 assistant pipeline (retiring `javbus.ts` and `avatarApply.ts`), and drive `library.sqlite` enrichment strictly from cover-fill and explicit metadata-enrichment tasks.

**Architecture:** Refactor `rules.ts` (`capabilities`, `actors` paired extraction, 10 metadata fields, `actor-avatar` search-list mode), decouple `grab.ts` from `!!f.cover` single-column failure and `GrabRow.frame` patches, wrap `gfriends.ts` as `GfriendsSourceAdapter`, and unify L4 disk application inside `apply.ts` (`OrganizePolicy` + single `assistant/cover-backup/<serial>/` + `syncPlaylistsAfterApply`). Calibrate `PRESET_RULES.javbus` metadata & actor selectors against live/sample pages before enabling.

**Tech Stack:** Electron 44, Node 24 (`node:test`), TypeScript 5.9, Chromium hidden `BrowserWindow` (`siteFetch` / `siteActions`).

**Spec:** `docs/superpowers/specs/2026-11-27-vertical-workbench-architecture-design.md` (Sections 2.2, 5.2, 5.4, 6)

## Global Constraints

- Only `cover-fill` (`补封面`) and explicit `metadata-enrich` (`补全影片资料`) write to `library.sqlite`, and ONLY for items passing `WorkIdentityResolver` (`confident: true`) AND matching source data.
- `collectFaces` (`换封面`) MUST NEVER overwrite or trigger metadata scraping in `library.sqlite`.
- L1 runtime files (`siteFetch.ts`, `siteActions.ts`, `queue.ts`, `jobs.ts`, `coverImage.ts`) remain strictly domain-agnostic.
- Retire `electron/server/assistant/javbus.ts` and `electron/server/assistant/avatarApply.ts` completely once replacements pass tests.

## Review Focus

1. Multi-actress extraction (`actors` with `linkAttr: 'href'`) must never misalign name and link when one actor card omits an `<a>` link or contains whitespace.
2. Amateur/FC2 works that have a valid `title` + `cover` (and maybe `releaseDate` or `studio`) but 0 actors must pass `metadata` `isReady` without wasting 16s×N per fallback site.
3. Re-running metadata enrichment on a work with existing `source = 'manual'` actors must update `works` fields without deleting manual `work_actors` rows.
4. Replacing `javbus.ts` with `SiteRule` `actor-avatar` search-list mode must still handle simplified/traditional kanji variants (`textNormalize.toKanjiVariant`) and cache `avatar_sig` into `bin.sqlite`.
5. `OrganizePolicy` defaults (`wrapFolder: true`, `uppercaseBasename: true`, `coverNaming: 'match-folder'`) preserve identical behavior to current `apply.ts`.

---

### Task 1: 10-Field `SiteRule` Model, Paired `actors` Extractor & Actor-Avatar Rule Mode

**Files:**
- Modify: `electron/server/assistant/rules.ts:20-380`
- Test: `tests/stage3-rules-extract.test.ts`

**Interfaces:**
- Consumes: `toKanjiVariant`, `normalizeActorName` from `electron/server/assistant/textNormalize.ts`.
- Produces in `electron/server/assistant/rules.ts`:
  - `RuleCapability = 'cover' | 'metadata' | 'actor-avatar'`
  - `FieldCandidate` with optional `linkAttr?: string`, `multi?: boolean`
  - `SiteFields`: `cover`, `title`, `actors`, `releaseDate`, `duration`, `director`, `studio`, `series`, `tags`, `summary` (preserving backward-compat read of legacy `actress`/`actressLink` rules)
  - `ActorSearchSpec`: `{ listSelector: string; nameSelector: string; nameAttr?: string; avatarSelector: string; avatarAttr?: string; linkSelector?: string; linkAttr?: string }`
  - `ExtractedFields` matching the 10 fields (`cover?`, `title?`, `actors?: Array<{ name: string; link?: string }>`, `releaseDate?`, `duration?`, `director?`, `studio?`, `series?`, `tags?: string[]`, `summary?`, `imgCount`, `sampleSrcs`)
  - `isExtractReady(fields: ExtractedFields, mode: 'cover' | 'metadata' | 'cover+metadata'): boolean`
  - `buildExtractScript(fields: SiteFields)` & `buildActorListExtractScript(spec: ActorSearchSpec)`
  - Updated `PRESET_RULES` adding `capabilities` and JavBus `actor-avatar` preset rule (plus calibrated/ready slots for the 10 fields).

- [ ] **Step 1: Write the failing test `tests/stage3-rules-extract.test.ts`**

Test:
1. Generated `buildExtractScript` logic (executed in Node via `vm` or `JSDOM`/lightweight DOM shim) extracts paired `actors: [{ name, link }]`, `tags: string[]`, `releaseDate`, `duration`, `director`, `studio`, `series`, `summary`, AND falls back cleanly when legacy `actress`/`actressLink` candidates are provided.
2. `isExtractReady` returns `true` for `metadata` mode when `title` + `studio` exist (even without `cover` or `actors`), `false` when only `title` exists with zero detail fields, and `true` for `cover+metadata` when verified `cover` is present.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/stage3-rules-extract.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `rules.ts` schema, extractors, `isExtractReady`, and preset JavBus actor rule**

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- tests/stage3-rules-extract.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add electron/server/assistant/rules.ts tests/stage3-rules-extract.test.ts
git commit -m "feat(stage3): expand SiteRule to 10-field contract, paired actors, and actor-avatar mode"
```

---

### Task 2: Capability-Driven `grab.ts`, `CoverSource` Union & Metadata Enrichment Scan

**Files:**
- Modify: `electron/server/assistant/grab.ts:1-561`
- Modify: `electron/server/assistant/frame.ts:30-50,350-420` (emit `source: { kind: 'frame', frameFile }`)
- Modify: `electron/server/assistant/scan.ts` (add `scanMissingMetadata(serial, scope)` checking `libraryRepo` for recognized works with `meta_updated_at IS NULL` or not yet in `works`)
- Test: `tests/stage3-grab-pipeline.test.ts`

**Interfaces:**
- Consumes: `isExtractReady`, `ExtractedFields`, `SiteRule` from `rules.ts`; `upsertWorkAndActors`, `getScrapeHit`, `saveScrapeHit`, `markScrapeTombstone` from `libraryRepo.ts`; `resolveWorkIdentity` from `match.ts`.
- Produces: `CoverSource = { kind: 'remote'; url: string } | { kind: 'frame'; frameFile: string }`, `GrabMode = 'cover' | 'metadata' | 'face-replace'`, updated `GrabRow` (carrying `source?: CoverSource` and `metadata?: ExtractedFields` instead of `frame`/`frameFile` hacks), `runGrab(targets, rules, job, dataDir, opts: { mode: GrabMode; force?: boolean; append?: boolean })`, `scanMissingMetadata(serial: string, scope: string)`.

- [ ] **Step 1: Write the failing test `tests/stage3-grab-pipeline.test.ts`**

Test:
1. `mode: 'cover'` succeeds with cover + writes 10-field metadata + actors into `library.sqlite` via mocked fetcher.
2. `mode: 'metadata'` succeeds without requiring `cover` when `title` + detail fields match, updating `works.meta_updated_at`.
3. `mode: 'face-replace'` (`换封面`) does NOT call `upsertWorkAndActors` or overwrite existing `works` metadata.
4. `scanMissingMetadata` returns recognized disk works missing `meta_updated_at` while ignoring uncoded files (`confident: false`).

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/stage3-grab-pipeline.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `grab.ts`, `frame.ts`, and `scanMissingMetadata` in `scan.ts`**

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- tests/stage3-grab-pipeline.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add electron/server/assistant/grab.ts electron/server/assistant/frame.ts electron/server/assistant/scan.ts tests/stage3-grab-pipeline.test.ts
git commit -m "feat(stage3): unify grab modes, CoverSource union, and metadata enrichment scan"
```

---

### Task 3: Retire `javbus.ts` & `avatarApply.ts`; Unify Avatar Match & L4 `apply.ts`

**Files:**
- Create: `electron/server/assistant/actorMatch.ts` (combines `GfriendsSourceAdapter` + `SiteRule` `actor-avatar` runner via `siteFetch`/`queue` + `textNormalize` kanji matching + caching `avatar_sig` to `binStore`)
- Modify: `electron/server/assistant/apply.ts:1-542` (`OrganizePolicy`, unified `CoverSource`, `kind: 'person'` writing `avatar.jpg` + linking `actors` in `libraryRepo`, unified `assistant/cover-backup/<serial>/`, `syncWorkLocationPath` when `file` wraps into `<query>/`)
- Modify: `electron/server/assistant/index.ts:1-1148` (wire `actorMatch.ts`, `/assistant/jobs` `kind: 'metadata'`, retire `javbus.ts` & `avatarApply.ts` imports; map `/assistant/avatar/match` & `/assistant/avatar/apply` to unified L1–L4 pipeline)
- Delete: `electron/server/assistant/javbus.ts`
- Delete: `electron/server/assistant/avatarApply.ts`
- Test: `tests/stage3-actor-unification.test.ts`

**Interfaces:**
- Consumes: `runExtract` / `queue` from L1, `GfriendsIndex` / `matchGfriends` from `gfriends.ts`, `resolveOrCreateActor` / `updateActorAvatar` from `libraryRepo.ts`, `putBin` / `transcodeImage` from `coverImage.ts`.
- Produces: `OrganizePolicy { wrapFolder: boolean; uppercaseBasename: boolean; coverNaming: 'match-folder' }` (`DEFAULT_ORGANIZE_POLICY`), `matchActorAvatar(...)`, `apply.ts` handling `'file' | 'dir' | 'cover' | 'person'`.

- [ ] **Step 1: Write the failing test `tests/stage3-actor-unification.test.ts`**

Test:
1. `matchActorAvatar` resolves via `actor_site_refs` first, then `SiteRule` `actor-avatar` search-list match (with kanji normalization), then `GfriendsSourceAdapter`, and caches downloaded avatar into `binStore` returning `avatar_sig`.
2. `buildGroups` & `runApply` handles `kind: 'person'` (writes `avatar.jpg`, backs up to `assistant/cover-backup/<serial>/`, invalidates cache, syncs playlists, creates/binds `actors` row), and `kind: 'file'` respects `OrganizePolicy` + syncs `work_locations`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/stage3-actor-unification.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `actorMatch.ts`, update `apply.ts` & `assistant/index.ts`, delete `javbus.ts` & `avatarApply.ts`**

- [ ] **Step 4: Run test suite & `npm run typecheck`**

Run: `npm test && npm run typecheck`
Expected: PASS and exit 0 (zero lingering imports of deleted files).

- [ ] **Step 5: Commit**

```bash
git rm electron/server/assistant/javbus.ts electron/server/assistant/avatarApply.ts
git add electron/server/assistant/actorMatch.ts electron/server/assistant/apply.ts electron/server/assistant/index.ts tests/stage3-actor-unification.test.ts
git commit -m "refactor(stage3): retire javbus.ts and avatarApply.ts into unified L1-L4 assistant pipeline"
```

---

### Task 4: Calibrate Preset JavBus Metadata & Actor Search Selectors

**Files:**
- Modify: `electron/server/assistant/rules.ts` (`PRESET_RULES` `javbus` metadata + `actor-avatar` selectors)

- [ ] **Step 1: Inspect live JavBus detail & star-search page structure (via user assistance or built-in `dryrun` / `openPage` check if site reachable)**

*(Note: If JavBus HTML structure changed or is Cloudflare-blocked in the local test environment, ask the user for quick sample assistance per Spec Section 6.)*

- [ ] **Step 2: Calibrate and verify with `dryrun` test query + `npm run typecheck`**

- [ ] **Step 3: Commit**

```bash
git add electron/server/assistant/rules.ts
git commit -m "feat(stage3): calibrate preset javbus 10-field metadata and actor-avatar rules"
```
