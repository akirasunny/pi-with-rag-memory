import { authenticate } from "../services/auth-service.js";

export function login(body: { email?: string; password?: string }) {
  const { email, password } = body;
  if (!email || !password) {
    return { status: 400, body: "Missing credentials" };
  }

  const result = authenticate(email, password);
  return result
    ? { status: 200, body: result }
    : { status: 401, body: "Invalid credentials" };
}
