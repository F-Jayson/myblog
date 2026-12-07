import assert from "node:assert/strict";
import test from "node:test";
import { oidcReturnPath } from "../src/commentOidc.js";

const blog = new URL("https://blog.example.test");

test("return to the original blog page including its query and fragment", () => {
	assert.equal(oidcReturnPath("/posts/example?tab=comments#reply", blog), "/posts/example?tab=comments#reply");
	assert.equal(oidcReturnPath("/知识库", blog), "/%E7%9F%A5%E8%AF%86%E5%BA%93");
});

test("return paths stay on the blog after URL normalization", () => {
	for (const input of ["https://other.test", "//other.test", "/\\other.test", "/posts/..//other.test", "/%2e%2e//other.test", "/\n/other.test", ["/posts/a"]]) {
		assert.equal(oidcReturnPath(input, blog), "/", JSON.stringify(input));
	}
});

test("a login return target cannot be a service or the completion page", () => {
	for (const path of ["/api/auth/oidc/start", "/admin/login", "/oauth/authorize", "/dav", "/auth/oidc", "/AUTH/OIDC/"]) {
		assert.equal(oidcReturnPath(path, blog), "/", path);
	}
});
