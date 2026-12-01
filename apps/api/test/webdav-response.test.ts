import assert from "node:assert/strict";
import test from "node:test";
import { webDavContentHeaders, webDavCacheStillValid } from "../src/webdav.js";

test("html and svg are downloaded as attachments", () => {
	const html = webDavContentHeaders("text/html; charset=utf-8", "note.html");
	assert.equal(html.contentType, "application/octet-stream");
	assert.match(html.disposition, /^attachment;/);
	const png = webDavContentHeaders("image/png", "a.png");
	assert.equal(png.contentType, "image/png");
	assert.match(png.disposition, /^inline;/);
});

test("cached webdav login dies when the password hash changes or the user is disabled", () => {
	assert.equal(webDavCacheStillValid("hash-a", "hash-a", true), true);
	assert.equal(webDavCacheStillValid("hash-a", "hash-b", true), false);
	assert.equal(webDavCacheStillValid("hash-a", "hash-a", false), false);
});
