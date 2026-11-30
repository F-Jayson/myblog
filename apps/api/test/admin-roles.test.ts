import assert from "node:assert/strict";
import test from "node:test";
import { canManageAdminAccounts } from "../src/adminRoles.js";

test("only superadmin and the legacy token manage admin accounts", () => {
	assert.equal(canManageAdminAccounts("superadmin"), true);
	assert.equal(canManageAdminAccounts("legacy"), true);
	assert.equal(canManageAdminAccounts("admin"), false);
	assert.equal(canManageAdminAccounts(undefined), false);
});
