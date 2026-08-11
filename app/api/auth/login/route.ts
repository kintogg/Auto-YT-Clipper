import {
  adminSessionCookie,
  verifyAdminCredentials,
} from "@/lib/server/admin-auth";
import { ApiError, apiErrorResponse, json, parseJson } from "@/lib/server/http";

const attempts = new Map<string, { count: number; resetAt: number }>();

function enforceRateLimit(request: Request) {
  const key =
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown";
  const now = Date.now();
  const current = attempts.get(key);
  if (!current || current.resetAt <= now) {
    attempts.set(key, { count: 1, resetAt: now + 15 * 60_000 });
    return;
  }
  if (current.count >= 10) {
    throw new ApiError(429, "Too many sign-in attempts. Try again in 15 minutes.");
  }
  current.count += 1;
}

export async function POST(request: Request) {
  try {
    enforceRateLimit(request);
    const body = await parseJson<{ username?: string; password?: string }>(request);
    const username = String(body.username ?? "").trim().slice(0, 100);
    const password = String(body.password ?? "").slice(0, 256);
    if (!(await verifyAdminCredentials(username, password))) {
      throw new ApiError(401, "Incorrect username or password.");
    }
    attempts.clear();
    return json(
      { authenticated: true, username },
      { headers: { "set-cookie": adminSessionCookie(request) } },
    );
  } catch (error) {
    return apiErrorResponse(error);
  }
}
