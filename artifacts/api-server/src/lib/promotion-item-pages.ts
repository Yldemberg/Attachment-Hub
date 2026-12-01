/** Junta as páginas de candidatos. Para quando o cursor repete ou a página não traz item novo. */
export function collectPromotionItemPages<T extends { id: string }>(
  pages: Array<{ results: T[]; searchAfter: string | null }>,
): T[] {
  const items: T[] = [];
  const seenItems = new Set<string>();
  const seenCursors = new Set<string>();

  for (const batch of pages) {
    let added = 0;
    for (const item of batch.results) {
      if (!item.id || seenItems.has(item.id)) continue;
      seenItems.add(item.id);
      items.push(item);
      added++;
    }
    if (
      !batch.searchAfter ||
      seenCursors.has(batch.searchAfter) ||
      batch.results.length === 0 ||
      added === 0
    ) {
      break;
    }
    seenCursors.add(batch.searchAfter);
  }

  return items;
}
