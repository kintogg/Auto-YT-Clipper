import { optionalEnv } from "./env";
import { hasValidAdminSession } from "./admin-auth";

export type ApiUser = {
  id: string;
  email: string;
  local: boolean;
};

export function getApiUser(request: Request): ApiUser | null {
  if (hasValidAdminSession(request)) {
    const username = optionalEnv("CLIPPILOT_ADMIN_USERNAME") ?? "admin";
    return {
      id: `${username.toLowerCase()}@clippilot.local`,
      email: username,
      local: false,
    };
  }

  const email = request.headers.get("oai-authenticated-user-email");
  if (email) {
    return { id: email.toLowerCase(), email, local: false };
  }

  const url = new URL(request.url);
  const localHost = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (localHost && optionalEnv("ALLOW_LOCAL_DEV_AUTH") === "true") {
    return {
      id: "local@clippilot.dev",
      email: "local@clippilot.dev",
      local: true,
    };
  }

  return null;
}

export function requireApiUser(request: Request): ApiUser {
  const user = getApiUser(request);
  if (!user) throw new ApiError(401, "Authentication required.");
  return user;
}

export function json(data: unknown, init?: ResponseInit): Response {
  return Response.json(data, {
    ...init,
    headers: {
      "cache-control": "no-store",
      ...init?.headers,
    },
  });
}

export async function parseJson<T>(request: Request): Promise<T> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) {
    throw new ApiError(415, "Expected an application/json request.");
  }
  try {
    return (await request.json()) as T;
  } catch {
    throw new ApiError(400, "Invalid JSON request body.");
  }
}

export function apiErrorResponse(error: unknown): Response {
  if (error instanceof ApiError) {
    return json({ error: error.message, details: error.details }, { status: error.status });
  }

  const message = error instanceof Error ? error.message : "Unexpected server error.";
  const configurationError =
    error instanceof Error && error.name === "ConfigurationError";
  if (!configurationError) {
    console.error("[ClipPilot API]", error);
  }

  return json(
    {
      error: configurationError ? message : "Unexpected server error.",
      details: configurationError ? "Complete the server environment setup." : undefined,
    },
    { status: configurationError ? 503 : 500 },
  );
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
}
