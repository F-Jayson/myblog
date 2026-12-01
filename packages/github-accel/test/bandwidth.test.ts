import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SharedBandwidthGate } from "../src/bandwidth.js";

describe("游客带宽按 IP 共享", () => {
	it("同一 IP 的第二次领取要等令牌回满，另一个 IP 不受影响", () => {
		const gate = new SharedBandwidthGate(1000, 0.2);
		const now = 1_700_000_000_000;
		const burst = 8 * 1024;
		assert.equal(gate.reserve("10.0.0.1", burst, now), 0);
		const wait = gate.reserve("10.0.0.1", burst, now);
		assert.ok(wait >= 1000, "同一 IP 不应立刻再拿走一整桶");
		assert.equal(gate.reserve("10.0.0.2", burst, now), 0);
		assert.equal(gate.reserve("10.0.0.1", burst, now + wait), 0);
	});

	it("速率为 0 时不限制", () => {
		const gate = new SharedBandwidthGate(0);
		assert.equal(gate.reserve("10.0.0.1", 1_000_000, 0), 0);
		assert.equal(gate.reserve("10.0.0.1", 1_000_000, 0), 0);
	});
});
