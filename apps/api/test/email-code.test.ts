import assert from "node:assert/strict";
import test from "node:test";
import { commentEmailCodeDigest, createEmailCode, emailCodeMatches } from "../src/emailCode.js";

test("password reset codes do not satisfy registration checks", () => {
	const code = "123456";
	const resetHash = commentEmailCodeDigest(code, "reset");
	assert.notEqual(resetHash, commentEmailCodeDigest(code, "register"));
	assert.equal(emailCodeMatches(code, resetHash, "reset"), true);
	assert.equal(emailCodeMatches(code, resetHash, "register"), false);
	assert.equal(emailCodeMatches("000000", resetHash, "reset"), false);
	assert.equal(emailCodeMatches(code, "too-short", "reset"), false);
});

test("email code digits come from the injected generator", () => {
	const seen: number[] = [];
	const code = createEmailCode((min, max) => {
		seen.push(min, max);
		return 100000;
	});
	assert.equal(code, "100000");
	assert.deepEqual(seen, [100000, 1000000]);
});
