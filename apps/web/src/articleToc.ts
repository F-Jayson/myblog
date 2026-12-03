export function getActiveTocId(
  headings: Array<{ id: string; top: number }>,
  offset: number,
  atPageBottom: boolean,
): string {
  if (headings.length === 0) return "";
  if (atPageBottom) return headings[headings.length - 1].id;

  let activeId = headings[0].id;
  for (const heading of headings) {
    if (heading.top > offset) break;
    activeId = heading.id;
  }
  return activeId;
}

export function getTocScrollTop(
  itemTop: number,
  itemHeight: number,
  containerHeight: number,
): number {
  return Math.max(0, itemTop - (containerHeight - itemHeight) / 2);
}
