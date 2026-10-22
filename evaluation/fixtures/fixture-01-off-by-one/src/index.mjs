export function paginateArray(items, page, pageSize) {
  // BUG: uses 0-based page offset and wrong end index
  const start = page * pageSize;
  const end = start + pageSize;
  return items.slice(start, end);
}
