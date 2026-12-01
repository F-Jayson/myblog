import assert from "node:assert/strict";
import test from "node:test";
import { registrationNeedsCaptcha, USER_PASSWORD_MIN_LENGTH } from "../src/registrationPolicy.js";

test("registration password minimum matches password reset", () => {
	assert.equal(USER_PASSWORD_MIN_LENGTH, 8);
});

test("captcha is required only when email verification is off", () => {
	assert.equal(registrationNeedsCaptcha(false), true);
	assert.equal(registrationNeedsCaptcha(true), false);
});
