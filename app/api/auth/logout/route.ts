import { expiredAdminSessionCookie } from "@/lib/server/admin-auth";
import { json } from "@/lib/server/http";

export async function POST() {
  return json(
    { authenticated: false },
    { headers: { "set-cookie": expiredAdminSessionCookie() } },
  );
}
