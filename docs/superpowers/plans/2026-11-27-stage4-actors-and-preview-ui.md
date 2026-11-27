# Stage 4: 「演员」一级页、预览图资料整合与规则 UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver the dedicated 「演员」 top-level navigation page (actors gallery, alias merge, cross-disk works, unassigned-works actor assignment, batch avatar backfill), integrate structured 10-field movie metadata + inline actor assignment into the enlarged cover preview experience, and expose the upgraded 10-field `SiteRulesPanel` editor.

**Architecture:** Add clean REST endpoints in `electron/server/libraryRoutes.ts` mounted in `server/index.ts`. Add `/actors` to `RailNav` (`src/views/Shell/nav.ts`, `src/router/index.ts`). Replace Naive UI's pure-image `n-image-group` overlay in `FileFinder/index.vue` with a custom `WorkPreviewOverlay.vue` driven by the exact `usePreview.ts` state invariants (`previewKey`, `sharpKey`, `syncCursor`, `revealCursor`, wheel zoom, keyboard `←/→/Enter/Esc`) so pure images look clean while `library.sqlite`-matched works open a split view with progressive image on the left and 10-field metadata + clickable actor chips + inline manual actor assignment + play action on the right.

**Tech Stack:** Vue 3 `<script setup>`, Naive UI, TypeScript 5.9, `src/styles/tokens.css` (`--ff-*`), Node 24 (`node:test`).

**Spec:** `docs/superpowers/specs/2026-11-27-vertical-workbench-architecture-design.md` (Sections 5.4, 6, 7)

## Global Constraints

- ALL styling in new/modified `.vue` / `.ts` files MUST come exclusively from `src/styles/tokens.css` (`var(--ff-*)`); NEVER write `#hex` or `rgba(...)` literals. Highlight color is restricted to `var(--ff-highlight*)`.
- Do NOT create a separate "Movies Library" page; movie metadata lives strictly inside the enlarged cover preview overlay.
- Clicking a work's cover in `FileFinder/index.vue` opens the enlarged preview; `Enter`/double-click continues to play the video directly.
- Offline works/actors must render cleanly via `bin.sqlite` `thumb`/`avatar_sig` and resolve `#<serial>/<relPath>` anchors on open/locate without touching unplugged disks.
- `npm run typecheck` MUST pass at the end.

## Review Focus

1. Closing the new `WorkPreviewOverlay.vue` via `Esc`, mask click, or「定位」must preserve `usePreview` invariants: cancel any pending `sharpTimer`, keep `previewKey` during fade-out (no broken `<img>`), sync `cursorKey`, and scroll/flash the grid tile into view.
2. Navigating from an actor chip inside `WorkPreviewOverlay` to `/actors?id=<actorId>` must close the preview cleanly (releasing body focus / keyboard guards) so keys in `/actors` work immediately.
3. In `WorkPreviewOverlay`, when `FileFinder` is in `picking`（「换封面」）mode, clicking a card thumbnail must still select the card instead of opening preview.
4. Merging two actors or manually assigning actors to an uncredited work in `/actors` or `WorkPreviewOverlay` must refresh reactive state immediately without stale `meta` or duplicate chips.
5. `SiteRulesPanel.vue` draft dirty-state comparison (`savedSnap`) and `canSave` must cover the new 10-field `fields` structure and `actor-avatar` mode without blocking saving of valid existing rules.

---

### Task 1: Library HTTP Endpoints (`libraryRoutes.ts`)

**Files:**
- Create: `electron/server/libraryRoutes.ts`
- Modify: `electron/server/index.ts` (register `createLibraryRoutes` in `route()` table)
- Modify: `electron/server/assistant/index.ts` (wire metadata-enrichment scan & job kind `'metadata'` + actor batch avatar job)
- Test: `tests/stage4-library-routes.test.ts`

**Interfaces:**
- Consumes: `libraryRepo.ts` (`listActors`, `getActorDetail`, `mergeActors`, `importActorAliases`, `getWorkDetail`, `assignManualActors`, `listWorksMissingActors`), `actorMatch.ts`, `getDrives` (`driveIdentity.ts`), `thumbNameOf`/`hasBin` (`binStore.ts`).
- Produces routes:
  - `GET /library/actors?q=`
  - `GET /library/actor?id=` (returns actor + aliases + site refs + cross-disk works with live/anchor paths + `avatarThumb`)
  - `POST /library/actors/merge` (`{ fromActorId, toActorId }`)
  - `POST /library/actors/aliases/import` (`{ pairs }`)
  - `POST /library/actors/avatars/fill` (`{ actorIds?: string[] }` -> job)
  - `GET /library/work?key=` (by `workKey` or `?serial=&relPath=`)
  - `GET /library/works/missing-actors`
  - `POST /library/work/actors` (`{ workKey, actorIds?, newActorNames? }`)

- [ ] **Step 1: Write the failing test `tests/stage4-library-routes.test.ts`**

Test route handlers with mock `req`/`res` and temp `dataDir` DB: `/library/actor` returns resolved `#serial/relPath` for offline drives and `D:/...` for online drives; `/library/actors/merge` collapses two actors; `/library/work/actors` binds manual actors and clears work from `/library/works/missing-actors`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/stage4-library-routes.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `libraryRoutes.ts`, mount in `server/index.ts`, and wire `metadata` / `actor-avatar` jobs in `assistant/index.ts`**

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- tests/stage4-library-routes.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add electron/server/libraryRoutes.ts electron/server/index.ts electron/server/assistant/index.ts tests/stage4-library-routes.test.ts
git commit -m "feat(stage4): add library REST endpoints for actors, work details, and manual assignment"
```

---

### Task 2: 「演员」Top-Level Page (`src/views/Actors/index.vue`)

**Files:**
- Modify: `src/views/Shell/nav.ts:1-39` (add `actors` item with `PeopleOutline` icon, label `'演员'`)
- Modify: `src/router/index.ts:1-34` (add `/actors` lazy route)
- Create: `src/views/Actors/index.vue`
- Create: `src/views/Actors/ActorDetailDrawer.vue` (or inline split panel: aliases, cross-disk works, open/locate, play)
- Create: `src/views/Actors/ActorMergeModal.vue`
- Create: `src/views/Actors/ActorAssignModal.vue` (shared component also usable from `WorkPreviewOverlay`!)

**Interfaces:**
- Consumes: `/library/actors`, `/library/actor`, `/library/actors/merge`, `/library/actors/aliases/import`, `/library/actors/avatars/fill`, `/library/works/missing-actors`, `/library/work/actors`, `thumbUrl` (`@/utils/thumb`).
- Produces: `ActorAssignModal.vue` (`props: { show, workKey, currentActors }`, `emits: ['update:show', 'saved']`).

- [ ] **Step 1: Register `'actors'` route in `nav.ts` and `router/index.ts`**

- [ ] **Step 2: Implement `ActorAssignModal.vue`, `ActorMergeModal.vue`, `ActorDetailDrawer.vue`, and `src/views/Actors/index.vue`**

Ensure:
- Strict adherence to `src/styles/tokens.css` (`var(--ff-*)` only, zero `#hex`/`rgba(...)`).
- Two tabs/modes inside `/actors`:「全部演员」（search by name/alias, avatar grid using `avatarThumb`, click to inspect cross-disk works & merge aliases, batch补头像）and「待分配演员影片」（list works in `library.sqlite` with 0 actors, inline or modal assign/create actor）.
- Clicking a work in `/actors` supports direct play (`ipcRenderer.invoke('openFile', ...)` resolving `#serial` via `/resolveAnchor` just like `FileFinder`) or jump-locate to `FileFinder`.

- [ ] **Step 3: Run `npm run typecheck`**

Run: `npm run typecheck`
Expected: PASS with 0 errors.

- [ ] **Step 4: Commit**

```bash
git add src/views/Shell/nav.ts src/router/index.ts src/views/Actors/
git commit -m "feat(stage4): add Actors page with alias merge, cross-disk works, and missing-actor queue"
```

---

### Task 3: Enlarged Cover Preview Upgrade (`WorkPreviewOverlay.vue` + Metadata & Inline Actor Assign)

**Files:**
- Create: `src/views/FileFinder/WorkPreviewOverlay.vue`
- Modify: `src/views/FileFinder/usePreview.ts:1-450` (keep `previewKey`, `sharpKey`, zoom/flip/locate invariants; expose `previewFile`, `zoomScale`, `next`, `prev`, `closePreview`, `locateInGrid`)
- Modify: `src/views/FileFinder/index.vue:504-514,2460-2520` (replace `<n-image-group>` with `<WorkPreviewOverlay>`, wire `resolveWorkKey` lookup against `/library/work`, wire play + jump to `/actors?id=...` + `ActorAssignModal`)
- Modify: `src/views/FileFinder/AssistantCoverModal.vue` (add optional「补全资料」trigger/mode for `meta_updated_at IS NULL` works)

**Interfaces:**
- Consumes: `usePreview` state, `ActorAssignModal.vue`, `/library/work`, `WorkIdentityResolver` query (`workKey` derived or passed from item), `openFile(item)`.
- Produces: Dual-layout preview modal (compact centered lightbox for pure images / un-cataloged files; split image + 10-field metadata drawer for `library.sqlite` works with actor pills + inline assign + play button).

- [ ] **Step 1: Extract clean preview controls from `usePreview.ts` without breaking existing `←/→/Enter/Esc` / `sharpUpgrade` / `revealAndFlash` behavior**

- [ ] **Step 2: Build `WorkPreviewOverlay.vue` using `var(--ff-*)` tokens**

Left pane: image viewer with progressive `/preview` upgrade, wheel zoom, prev/next buttons, toolbar (`1:1`/zoom/locate/close). Right pane (shown automatically when `workDetail` exists, or collapsible): title, `workKey`, `releaseDate`, `duration`, `director`, `studio`, `series`, `tags`, `summary`, clickable `actors` chips (navigates to `/actors?id=...` after closing preview cleanly), inline「分配/编辑演员」button opening `ActorAssignModal`, and「播放视频」button.

- [ ] **Step 3: Wire `WorkPreviewOverlay.vue` into `FileFinder/index.vue` and metadata-enrichment entry into `AssistantCoverModal.vue`**

- [ ] **Step 4: Run `npm test && npm run typecheck`**

Run: `npm test && npm run typecheck`
Expected: PASS and exit 0.

- [ ] **Step 5: Commit**

```bash
git add src/views/FileFinder/WorkPreviewOverlay.vue src/views/FileFinder/usePreview.ts src/views/FileFinder/index.vue src/views/FileFinder/AssistantCoverModal.vue
git commit -m "feat(stage4): integrate 10-field work metadata and actor assignment into cover preview overlay"
```

---

### Task 4: Upgrade `SiteRulesPanel.vue` & `ruleDraft.ts` for 10 Fields & Actor Rules

**Files:**
- Modify: `src/views/FileFinder/rules/ruleDraft.ts:1-250`
- Modify: `src/views/Settings/SiteRulesPanel.vue:1-747`
- Test: `tests/stage4-rule-draft.test.ts`

**Interfaces:**
- Consumes: updated `SiteRule` (`capabilities`, 10 fields, `actors.linkAttr`, `actorSearch` list selectors) from `electron/server/assistant/rules.ts`.
- Produces: updated `SiteRuleDraft`, `toPayload`, `cloneRule`, `canSave`, UI editors for the 10 metadata fields + capability toggles + `actor-avatar` list-rule fields.

- [ ] **Step 1: Write the failing test `tests/stage4-rule-draft.test.ts`**

Test `cloneRule` -> `toPayload` round-trips all 10 fields, `capabilities`, `actors[].linkAttr`, and `actorSearch`, while cleanly importing legacy 4-field `SiteRule` JSON without losing candidates.

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- tests/stage4-rule-draft.test.ts`
Expected: FAIL.

- [ ] **Step 3: Update `ruleDraft.ts` and `SiteRulesPanel.vue`**

- [ ] **Step 4: Run full suite, `npm run typecheck`, and `vite build` smoke check**

Run: `npm test && npm run typecheck && npx vite build`
Expected: All unit tests PASS, `typecheck` exits 0, `vite build` bundles cleanly.

- [ ] **Step 5: Commit**

```bash
git add src/views/FileFinder/rules/ruleDraft.ts src/views/Settings/SiteRulesPanel.vue tests/stage4-rule-draft.test.ts
git commit -m "feat(stage4): update SiteRulesPanel and ruleDraft for 10 metadata fields and actor rules"
```
