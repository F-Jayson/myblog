import assert from "node:assert/strict";
import test from "node:test";
import { grantAllowsLibrary, libraryIdsAreGrantable } from "../src/knowledge/grantScope.js";

test("an empty grant allows no library", () => {
	assert.equal(grantAllowsLibrary([], 1), false);
	assert.equal(grantAllowsLibrary(undefined, 1), false);
	assert.equal(grantAllowsLibrary(null, 1), false);
	assert.equal(grantAllowsLibrary([2], 1), false);
	assert.equal(grantAllowsLibrary([1, 2], 1), true);
});

test("grantable check reports ids the user cannot see", () => {
	assert.deepEqual(libraryIdsAreGrantable([1, 9], [1]), [9]);
	assert.deepEqual(libraryIdsAreGrantable([1], [1, 2]), []);
});
