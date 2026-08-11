import { getCodexAuth, startCodexDeviceAuth } from "@/lib/server/codex";
import { apiErrorResponse, json, requireApiUser } from "@/lib/server/http";

export async function GET(request: Request) {
  try {
    requireApiUser(request);
    return json(await getCodexAuth());
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    requireApiUser(request);
    return json(await startCodexDeviceAuth(), { status: 202 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
