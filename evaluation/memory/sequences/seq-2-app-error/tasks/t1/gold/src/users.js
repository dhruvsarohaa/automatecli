import { saveUser, findUser } from "./store.js";
import { AppError } from "./errors.js";

export function createUser(id, name) {
  if (!id || !name) throw new AppError("E_VALIDATION", "id and name are required");
  if (findUser(id)) throw new AppError("E_CONFLICT", "user " + id + " already exists", { id });
  return saveUser({ id, name, active: true });
}

export function deactivateUser(id) {
  const user = findUser(id);
  if (!user) throw new AppError("E_NOT_FOUND", "no such user: " + id, { id });
  return saveUser({ ...user, active: false });
}
