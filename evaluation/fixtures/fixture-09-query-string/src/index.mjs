export function parseQueryString(qs) {
  // BUG: does not convert '+' to space and overwrites duplicate keys
  const res = {};
  if (!qs) return res;
  const str = qs.startsWith("?") ? qs.slice(1) : qs;
  for (const pair of str.split("&")) {
    if (!pair) continue;
    const [k, v = ""] = pair.split("=");
    res[decodeURIComponent(k)] = decodeURIComponent(v);
  }
  return res;
}
