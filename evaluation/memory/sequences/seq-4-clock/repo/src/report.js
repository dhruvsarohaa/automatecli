export function reportTitle(name) {
  return name + " report for " + new Date().toISOString().slice(0, 10);
}
