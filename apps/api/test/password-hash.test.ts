import assert from "node:assert/strict";
import test from "node:test";
import { hashCommentPassword, verifyCommentPassword } from "../src/repository.js";

test("comment password hash verifies and a missing hash still returns false", async () => {
	const encoded = await hashCommentPassword("correct-horse");
	assert.match(encoded, /^scrypt\$[0-9a-f]+\$[0-9a-f]+$/);
	assert.equal(await verifyCommentPassword("correct-horse", encoded), true);
	assert.equal(await verifyCommentPassword("wrong-horse", encoded), false);
	assert.equal(await verifyCommentPassword("correct-horse", null), false);
});
