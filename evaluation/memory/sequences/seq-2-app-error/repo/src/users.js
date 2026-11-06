import { saveUser, findUser } from "./store.js";

export function createUser(id, name) {
  if (!id || !name) throw new Error("id and name are required");
  if (findUser(id)) throw new Error("user " + id + " already exists");
  return saveUser({ id, name, active: true });
}

export function deactivateUser(id) {
  const user = findUser(id);
  if (!user) throw new Error("no such user: " + id);
  return saveUser({ ...user, active: false });
}
