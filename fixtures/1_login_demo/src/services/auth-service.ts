import { findByEmail } from "../repositories/user-repository.js";
import { verifyPassword } from "../utils/password.js";
import { issueAccessToken } from "../utils/token.js";

export function authenticate(email: string, password: string) {
  const record = findByEmail(email);
  if (!record || !verifyPassword(password, record.passwordHash)) {
    return undefined;
  }

  const user = { id: record.id, role: record.role };
  return { accessToken: issueAccessToken(user), user };
}
