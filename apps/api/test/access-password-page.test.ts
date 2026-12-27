import { strict as assert } from "node:assert";
import test from "node:test";

import { drivePasswordPage } from "../src/accessPassword.js";

test("受密码文件解锁页把 token 放在表单数据里，而不是从当前路径猜", () => {
	const html = drivePasswordPage("测试提示", "abc123");
	assert.match(html, /<form id="gate" data-token="abc123">/u);
	assert.match(html, /const token = form\.dataset\.token \|\| "";/u);
	assert.match(html, /fetch\("\/" \+ encodeURIComponent\(token\) \+ "\/unlock"/u);
	assert.doesNotMatch(html, /location\.pathname\.split/u);
});

test("受密码文件解锁页对 token 做 HTML 属性转义", () => {
	const html = drivePasswordPage("", `x" onfocus="alert(1)`);
	assert.match(html, /data-token="x&quot; onfocus=&quot;alert\(1\)"/u);
	assert.doesNotMatch(html, /data-token="x" onfocus="alert\(1\)"/u);
});
