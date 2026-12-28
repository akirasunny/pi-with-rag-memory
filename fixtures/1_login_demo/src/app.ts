// In-process handlers for the offline agent exercises. No HTTP listener.
import { login } from "./routes/login.js";
import { profile } from "./middleware/auth-middleware.js";

export const routes = {
  "POST /api/login": login,
  "GET /api/profile": profile,
};
