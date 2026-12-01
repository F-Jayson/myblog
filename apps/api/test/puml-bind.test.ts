import assert from "node:assert/strict";
import test from "node:test";
import { localPumlJavaArgs } from "../src/pumlLocal.js";

test("local plantuml server is bound to loopback and not picoweb", () => {
	const args = localPumlJavaArgs("data/plantuml/plantuml.jar", 43123);
	assert.equal(args.includes("-picoweb:43123"), false);
	assert.ok(args.includes("127.0.0.1"));
	assert.ok(args.includes("43123"));
});
