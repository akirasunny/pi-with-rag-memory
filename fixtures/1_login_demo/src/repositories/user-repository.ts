import { users } from "../db/database.js";

export function findByEmail(email: string) {
  return users.find(user => user.email === email);
}
