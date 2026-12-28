// Demo-only password check: the stored hash is "hash:" + plain text password.
export function verifyPassword(password: string, passwordHash: string) {
  return passwordHash === "hash:" + password;
}
