import test from "node:test";
import assert from "node:assert/strict";
import { getActiveTocId, getTocScrollTop } from "../src/articleToc.ts";

const headings = [
  { id: "toc-0", top: 180 },
  { id: "toc-1", top: 320 },
  { id: "toc-2", top: 640 },
];

test("empty headings produce no active TOC item", () => {
  assert.equal(getActiveTocId([], 100, false), "");
});

test("reading before the first heading keeps the first TOC item active", () => {
  assert.equal(getActiveTocId(headings, 100, false), "toc-0");
});

test("reading selects the last heading at or above the reading line", () => {
  assert.equal(getActiveTocId(headings, 320, false), "toc-1");
  assert.equal(getActiveTocId(headings, 500, false), "toc-1");
  assert.equal(getActiveTocId(headings, 700, false), "toc-2");
});

test("reaching the page bottom selects the final TOC item", () => {
  assert.equal(getActiveTocId(headings, 100, true), "toc-2");
});

test("TOC scrolling centers the active link", () => {
  assert.equal(getTocScrollTop(300, 40, 200), 220);
});

test("TOC scrolling clamps the first link to the container top", () => {
  assert.equal(getTocScrollTop(20, 40, 200), 0);
});
