import { parseAccessToken } from "../utils/token.js";

export function profile(authorization = "") {
  const token = authorization.match(/^Bearer (\S+)$/)?.[1];
  const user = token && parseAccessToken(token);
  return user
    ? { status: 200, body: user }
    : { status: 401, body: "Unauthorized" };
}
