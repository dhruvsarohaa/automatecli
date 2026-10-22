export function sanitizeUrl(url) {
  // BUG: naive lowercase check misses whitespace/control-char bypasses like "java\tscript:"
  if (!url) return "about:blank";
  if (url.startsWith("javascript:") || url.startsWith("data:")) return "about:blank";
  return url;
}
