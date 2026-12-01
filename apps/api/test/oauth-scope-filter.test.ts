import assert from "node:assert/strict";
import test from "node:test";
import { filterOauthGrantableScopes } from "../src/knowledge/remoteOAuthRoutes.js";

test("oauth consent drops sensitive scopes instead of granting them", () => {
	const result = filterOauthGrantableScopes(["kb:read", "kb:write", "kb:publish", "kb:export", "nope"]);
	assert.deepEqual(result.granted, ["kb:read", "kb:write"]);
	assert.deepEqual(result.unknown, ["nope"]);
});
