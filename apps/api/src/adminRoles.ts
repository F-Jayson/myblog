export function canManageAdminAccounts(role: string | undefined): boolean {
	return role === "superadmin" || role === "legacy";
}
