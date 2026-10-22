export function formatUtcIso(date) {
  // BUG: uses local time getters instead of UTC and omits zero-padding and Z
  const y = date.getFullYear();
  const m = date.getMonth() + 1;
  const d = date.getDate();
  const h = date.getHours();
  const min = date.getMinutes();
  const s = date.getSeconds();
  return `${y}-${m}-${d}T${h}:${min}:${s}`;
}
