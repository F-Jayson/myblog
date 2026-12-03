# Article TOC Scroll Spy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development (recommended) or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Synchronize the article right-hand TOC with the reader's current heading and keep the active link visible.

**Architecture:** Add pure TOC calculation helpers, then use them from `RightSidebar` with a requestAnimationFrame-throttled scroll spy. Update only the TOC's own scroll position and active-link styling; existing Markdown ids remain unchanged.

**Tech Stack:** React 19, TypeScript, CSS, Node.js 24 built-in test runner.

**Spec:** `docs/superpowers/specs/2026-12-03-article-toc-scroll-spy-design.md`

## Global Constraints

- Node.js >=22 and pnpm >=11; no new dependencies.
- Preserve the existing `toc-N` h2–h4 anchors and sticky three-column layout.
- Do not overwrite unrelated dirty-worktree changes; do not commit unless requested.

## Review Focus

- Missing headings during independent article/sidebar loading: ignore them and refresh when article DOM changes; tested by the empty-heading unit case and browser loading check.
- Very short articles: active selection must remain valid without an overflowing TOC; browser check.
- Page bottom: select the final heading; unit test.
- Reduced motion: use immediate rather than smooth TOC scrolling; browser/code verification.
- Narrow screens: retain the existing stacked layout and disable sticky behavior only as the current CSS already does; browser resize check.

---

### Task 1: TOC calculations

**Files:**
- Create: `apps/web/src/articleToc.ts`
- Create: `apps/web/test/article-toc.test.ts`
- Modify: `apps/web/package.json`

**Interfaces:**
- Produces: `getActiveTocId(headings: Array<{ id: string; top: number }>, offset: number, atPageBottom: boolean): string`
- Produces: `getTocScrollTop(itemTop: number, itemHeight: number, containerHeight: number): number`

- [ ] **Step 1: Write failing tests**

Cover: empty headings returns `""`; before the reading line selects the first heading; crossed headings select the last crossed heading; page bottom selects the final heading; centered scroll uses `itemTop - (containerHeight - itemHeight) / 2`; negative results clamp to zero.

- [ ] **Step 2: Run tests and verify failure**

Run: `node --test apps/web/test/article-toc.test.ts`
Expected: FAIL because `apps/web/src/articleToc.ts` does not exist.

- [ ] **Step 3: Implement minimal helpers**

Implement only the two exported pure functions and add `test: "node --test test/*.test.ts"` to the existing web scripts without changing other script content.

- [ ] **Step 4: Run tests and verify success**

Run: `pnpm --dir apps/web test`
Expected: all TOC tests PASS.

### Task 2: Sidebar integration and active styling

**Files:**
- Modify: `apps/web/src/App.tsx` (`RightSidebar`)
- Modify: `apps/web/src/styles.css` (`.article-toc` rules)

**Interfaces:**
- Consumes: both Task 1 helper signatures.

- [ ] **Step 1: Add the scroll spy**

Store `activeTocId`, read matching DOM headings, schedule updates with requestAnimationFrame, and listen to window scroll/resize plus article DOM mutations. Measure the reading offset from the actual navbar height. Clean up listeners, observers, and pending frames.

- [ ] **Step 2: Keep the active item visible**

On active-item change, calculate the link's position relative to the TOC and scroll the TOC only. Use `behavior: "auto"` when `prefers-reduced-motion: reduce` matches, otherwise `"smooth"`.

- [ ] **Step 3: Render active state**

Add the active class, `aria-current="location"`, and active-link CSS using existing theme variables.

- [ ] **Step 4: Verify static checks and tests**

Run: `pnpm --dir apps/web test && pnpm --dir apps/web type-check && pnpm --dir apps/web build`
Expected: tests PASS, TypeScript has no errors, production build succeeds.

### Task 3: Browser verification

**Files:**
- No planned source changes unless verification exposes a defect; any defect gets a failing regression test first.

- [ ] **Step 1: Inspect article behavior**

Open an article, record the initial active item, scroll to middle and bottom headings, and confirm both the article position and active TOC item change together.

- [ ] **Step 2: Inspect long TOC and navigation**

Confirm an overflowing TOC keeps its active item visible, clicking a link still navigates to its heading, and no main-page horizontal overflow is introduced. Resize below 768px and confirm the existing mobile stack remains intact.

- [ ] **Step 3: Review the final diff**

Run: `git diff -- apps/web/src/articleToc.ts apps/web/test/article-toc.test.ts apps/web/src/App.tsx apps/web/src/styles.css apps/web/package.json docs/superpowers/specs/2026-12-03-article-toc-scroll-spy-design.md docs/superpowers/plans/2026-12-03-article-toc-scroll-spy.md`
Expected: only the scoped TOC feature and its tests/docs are included; unrelated worktree changes remain untouched.
