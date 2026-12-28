// Synthetic session handles for the in-memory fixture.
const sessions = new Map<string, { id: string; role: string }>();

export function issueAccessToken(user: { id: string; role: string }) {
  const token = crypto.randomUUID();
  sessions.set(token, user);
  return token;
}

export function parseAccessToken(token: string) {
  return sessions.get(token);
}
