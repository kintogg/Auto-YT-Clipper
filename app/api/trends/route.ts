import { optionalEnv, requireEnv } from "@/lib/server/env";
import {
  ApiError,
  apiErrorResponse,
  json,
  parseJson,
  requireApiUser,
} from "@/lib/server/http";

async function trendService(
  pathname: "/state" | "/settings" | "/run",
  init?: RequestInit,
) {
  const serviceUrl = requireEnv("TREND_AUTOPILOT_SERVICE_URL").replace(
    /\/$/,
    "",
  );
  const token = requireEnv("TREND_AUTOPILOT_SERVICE_TOKEN");
  let response: Response;
  try {
    response = await fetch(`${serviceUrl}${pathname}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    throw new ApiError(
      502,
      "Trend AutoPilot is offline. Start the local AutoPilot service.",
    );
  }
  const payload = (await response.json().catch(() => null)) as
    | Record<string, unknown>
    | null;
  if (!response.ok) {
    throw new ApiError(
      response.status === 401 ? 502 : response.status,
      String(payload?.error ?? "Trend AutoPilot request failed."),
    );
  }
  return payload;
}

export async function GET(request: Request) {
  try {
    requireApiUser(request);
    if (
      !optionalEnv("TREND_AUTOPILOT_SERVICE_URL") ||
      !optionalEnv("TREND_AUTOPILOT_SERVICE_TOKEN")
    ) {
      return json({
        settings: {
          enabled: false,
          autoUpload: false,
          region: "US",
          categoryId: "0",
          intervalMinutes: 360,
          maxPerRun: 1,
          visibility: "private",
          aiProvider: "openrouter",
          allowedChannelIds: [],
        },
        candidates: [],
        running: false,
        lastRunAt: null,
        nextRunAt: null,
        lastError: null,
        configured: false,
      });
    }
    return json({ ...(await trendService("/state")), configured: true });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PUT(request: Request) {
  try {
    requireApiUser(request);
    const body = await parseJson<Record<string, unknown>>(request);
    return json(
      await trendService("/settings", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    requireApiUser(request);
    return json(
      await trendService("/run", {
        method: "POST",
      }),
      { status: 202 },
    );
  } catch (error) {
    return apiErrorResponse(error);
  }
}
