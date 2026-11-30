export function grantAllowsLibrary(
	allowedLibraryIds: readonly number[] | null | undefined,
	libraryId: number,
): boolean {
	return Array.isArray(allowedLibraryIds) && allowedLibraryIds.includes(libraryId);
}

export function libraryIdsAreGrantable(requestedIds: readonly number[], visibleIds: readonly number[]): number[] {
	const visible = new Set(visibleIds);
	return requestedIds.filter((id) => !visible.has(id));
}
