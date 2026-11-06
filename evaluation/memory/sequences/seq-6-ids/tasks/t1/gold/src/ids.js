// Every entity id of this project comes from here: a prefix and a counter shared by all prefixes.
let counter = 0;

export function newId(prefix) {
  counter += 1;
  return prefix + "_" + counter;
}

export function resetIds() {
  counter = 0;
}
