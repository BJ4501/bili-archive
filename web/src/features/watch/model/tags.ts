export function tagNames(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  return tags.flatMap((tag: unknown) => {
    const name =
      typeof tag === 'string' ? tag : tag && typeof tag === 'object' && 'tag_name' in tag ? tag.tag_name : null;
    return typeof name === 'string' && name.trim() ? [name] : [];
  });
}
