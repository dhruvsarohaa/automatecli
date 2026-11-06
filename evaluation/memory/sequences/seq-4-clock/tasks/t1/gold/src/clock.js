// The time source of this project. Tests replace it with setClock.
const real = () => Date.now();
let source = real;

export function now() {
  return source();
}

export function setClock(fn) {
  source = fn ?? real;
}
