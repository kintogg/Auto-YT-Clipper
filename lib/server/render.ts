import { optionalEnv, requireEnv } from "./env";
import { ApiError } from "./http";

export type RenderStatus =
  | "queued"
  | "rendering"
  | "uploading"
  | "completed"
  | "failed";

export type RenderState = {
  status: RenderStatus;
  result: unknown;
  error: string | null;
  updatedAt: number | null;
};

export type RenderColumns = {
  render_status: RenderStatus | null;
  render_result_json: string | null;
  render_error_message: string | null;
  render_updated_at: number | null;
};

export function publicRenderState(row: RenderColumns): RenderState | null {
  if (!row.render_status) return null;
  return {
    status: row.render_status,
    result: row.render_result_json ? JSON.parse(row.render_result_json) : null,
    error: row.render_error_message,
    updatedAt: row.render_updated_at,
  };
}

function tokenMatches(expected: string, actual: string): boolean {
  const expectedBytes = new TextEncoder().encode(expected);
  const actualBytes = new TextEncoder().encode(actual);
  let mismatch = expectedBytes.length ^ actualBytes.length;
  const length = Math.max(expectedBytes.length, actualBytes.length);
  for (let index = 0; index < length; index += 1) {
    mismatch |= (expectedBytes[index] ?? 0) ^ (actualBytes[index] ?? 0);
  }
  return mismatch === 0;
}

export function validateRenderServiceAuthorization(request: Request): void {
  const expected = requireEnv("RENDER_SERVICE_TOKEN");
  const authorization = request.headers.get("authorization") ?? "";
  const actual = authorization.startsWith("Bearer ")
    ? authorization.slice(7)
    : "";
  if (!tokenMatches(expected, actual)) {
    throw new ApiError(401, "Invalid renderer service token.");
  }
}

export function automaticRenderUploadEnabled(): boolean {
  return /^(1|true|yes)$/i.test(optionalEnv("AUTO_RENDER_UPLOAD") ?? "");
}

export async function dispatchRender(input: {
  jobId: string;
  callbackBaseUrl: string;
}): Promise<void> {
  const serviceUrl = requireEnv("RENDER_SERVICE_URL").replace(/\/$/, "");
  const token = requireEnv("RENDER_SERVICE_TOKEN");
  const base = input.callbackBaseUrl.replace(/\/$/, "");
  let response: Response;
  try {
    response = await fetch(`${serviceUrl}/jobs`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jobId: input.jobId,
        planUrl: `${base}/api/jobs/${input.jobId}/render/input?kind=plan`,
        mediaUrl: `${base}/api/jobs/${input.jobId}/render/input?kind=media`,
        captionsUrl: `${base}/api/jobs/${input.jobId}/render/input?kind=captions`,
        callbackEventsUrl: `${base}/api/jobs/${input.jobId}/render/events`,
        callbackCompleteUrl: `${base}/api/jobs/${input.jobId}/render/complete`,
        callbackToken: token,
      }),
    });
  } catch {
    throw new ApiError(
      502,
      "The renderer is unreachable. Start or configure the render worker.",
    );
  }
  if (!response.ok) {
    const details = await response.text();
    throw new ApiError(
      502,
      "The renderer could not accept this clip job.",
      details.slice(0, 500),
    );
  }
}
