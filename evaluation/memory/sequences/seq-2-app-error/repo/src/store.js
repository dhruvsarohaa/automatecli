const users = new Map();
const stock = new Map();

export function saveUser(user) {
  users.set(user.id, { ...user });
  return { ...user };
}

export function findUser(id) {
  const user = users.get(id);
  return user ? { ...user } : null;
}

export function stockOf(sku) {
  return stock.get(sku) ?? 0;
}

export function setStock(sku, quantity) {
  stock.set(sku, quantity);
}

export function resetStore() {
  users.clear();
  stock.clear();
}
