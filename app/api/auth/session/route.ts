import { getApiUser, json } from "@/lib/server/http";

export async function GET(request: Request) {
  const user = getApiUser(request);
  return json({
    authenticated: Boolean(user),
    user: user ? { email: user.email, local: user.local } : null,
  });
}
