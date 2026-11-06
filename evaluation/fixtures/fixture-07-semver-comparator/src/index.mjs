export function compareSemver(v1, v2) {
  // BUG: lexicographic string comparison fails on multi-digit numbers (1.10.0 vs 1.2.0)
  if (v1 > v2) return 1;
  if (v1 < v2) return -1;
  return 0;
}
