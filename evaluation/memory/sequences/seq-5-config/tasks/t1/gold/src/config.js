// The settings of this project. Everything is read through get(); tests use override() and reset().
let overrides = {};

export function get(key, fallback) {
  if (Object.hasOwn(overrides, key)) return overrides[key];
  const value = process.env[key];
  return value === undefined ? fallback : value;
}

export function override(values) {
  overrides = { ...overrides, ...values };
}

export function reset() {
  overrides = {};
}
