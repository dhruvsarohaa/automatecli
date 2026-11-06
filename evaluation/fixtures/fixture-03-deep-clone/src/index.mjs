export function deepClone(obj) {
  // BUG: JSON parse/stringify drops Dates/RegExp and crashes on circular references
  return JSON.parse(JSON.stringify(obj));
}
