import assert from "node:assert/strict";
import { test } from "node:test";
import {
	deriveVersionCode,
	isTrustedGitHubAssetUrl,
	parseAbiFromApkName,
	parseSha256Sums,
	verifySyncToken,
} from "../src/scheduleReleaseSync.js";

test("parseAbiFromApkName recognizes all MobileSchedule ABI splits", () => {
	assert.equal(parseAbiFromApkName("mobileschedule-v1.6.0-arm64-v8a-release.apk"), "arm64-v8a");
	assert.equal(parseAbiFromApkName("mobileschedule-v1.6.0-armeabi-v7a-release.apk"), "armeabi-v7a");
	assert.equal(parseAbiFromApkName("mobileschedule-v1.6.0-x86_64-release.apk"), "x86_64");
	assert.equal(parseAbiFromApkName("mobileschedule-v1.6.0-universal-release.apk"), "universal");
	assert.equal(parseAbiFromApkName("mobileschedule.apk"), "universal");
});

test("parseSha256Sums parses GNU coreutils sha256sum output", () => {
	const digestA = "a".repeat(64);
	const digestB = "B".repeat(64);
	const parsed = parseSha256Sums(
		`${digestA}  mobileschedule-v1.6.0-arm64-v8a-release.apk\n${digestB} *mobileschedule-v1.6.0-universal-release.apk\n`,
	);
	assert.equal(parsed.get("mobileschedule-v1.6.0-arm64-v8a-release.apk"), digestA);
	assert.equal(parsed.get("mobileschedule-v1.6.0-universal-release.apk"), "b".repeat(64));
});

test("deriveVersionCode produces strictly increasing version codes", () => {
	assert.equal(deriveVersionCode("1.6.0", 8), 10600);
	assert.equal(deriveVersionCode("v1.5.2", 8), 10502);
	assert.equal(deriveVersionCode("1.6.0", 10600), 10601);
	assert.equal(deriveVersionCode("1.6.0", 8, 99), 99);
});

test("isTrustedGitHubAssetUrl blocks non-HTTPS and non-GitHub hosts", () => {
	assert.equal(isTrustedGitHubAssetUrl("https://github.com/F-Jayson/MobileSchedule/releases/download/v1.6.0/app.apk"), true);
	assert.equal(isTrustedGitHubAssetUrl("https://objects.githubusercontent.com/github-production-release-asset/foo"), true);
	assert.equal(isTrustedGitHubAssetUrl("https://release-assets.githubusercontent.com/bar.apk"), true);
	assert.equal(isTrustedGitHubAssetUrl("http://github.com/F-Jayson/MobileSchedule/releases/download/v1.6.0/app.apk"), false);
	assert.equal(isTrustedGitHubAssetUrl("https://evil.example.com/app.apk"), false);
	assert.equal(isTrustedGitHubAssetUrl("http://127.0.0.1:5180/secret"), false);
});

test("verifySyncToken checks tokens in constant time", () => {
	assert.equal(verifySyncToken("secret-token-123456", "secret-token-123456"), true);
	assert.equal(verifySyncToken("wrong-token", "secret-token-123456"), false);
	assert.equal(verifySyncToken("", "secret-token-123456"), false);
	assert.equal(verifySyncToken("secret-token-123456", ""), false);
});
