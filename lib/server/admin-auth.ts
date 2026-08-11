import { optionalEnv, requireEnv } from "./env";

export const SESSION_COOKIE = "clippilot_session";

function decodeBase64(value: string): Uint8Array {
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function constantTimeTextEqual(left: string, right: string): boolean {
  const length = Math.max(left.length, right.length);
  let difference = left.length ^ right.length;
  for (let index = 0; index < length; index += 1) {
    difference |= (left.charCodeAt(index) || 0) ^ (right.charCodeAt(index) || 0);
  }
  return difference === 0;
}

export function sessionTokenFromRequest(request: Request): string | null {
  const cookieHeader = request.headers.get("cookie") ?? "";
  for (const part of cookieHeader.split(";")) {
    const [name, ...valueParts] = part.trim().split("=");
    if (name === SESSION_COOKIE) {
      return decodeURIComponent(valueParts.join("="));
    }
  }
  return null;
}

export function hasValidAdminSession(request: Request): boolean {
  const expected = optionalEnv("CLIPPILOT_SESSION_TOKEN");
  const actual = sessionTokenFromRequest(request);
  return Boolean(expected && actual && constantTimeTextEqual(actual, expected));
}

export async function verifyAdminCredentials(
  username: string,
  password: string,
): Promise<boolean> {
  const expectedUsername = requireEnv("CLIPPILOT_ADMIN_USERNAME");
  const encodedHash = requireEnv("CLIPPILOT_ADMIN_PASSWORD_HASH");
  if (!constantTimeTextEqual(username, expectedUsername)) return false;
  const [algorithm, iterationsText, saltText, hashText] = encodedHash.split(/[$:]/);
  const iterations = Number.parseInt(iterationsText ?? "", 10);
  if (
    algorithm !== "pbkdf2_sha256" ||
    !Number.isFinite(iterations) ||
    iterations < 100_000 ||
    !saltText ||
    !hashText
  ) {
    throw new Error("CLIPPILOT_ADMIN_PASSWORD_HASH is invalid.");
  }
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const expectedHash = decodeBase64(hashText);
  const derived = new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        hash: "SHA-256",
        salt: decodeBase64(saltText),
        iterations,
      },
      key,
      expectedHash.byteLength * 8,
    ),
  );
  let difference = derived.byteLength ^ expectedHash.byteLength;
  for (let index = 0; index < Math.max(derived.length, expectedHash.length); index += 1) {
    difference |= (derived[index] || 0) ^ (expectedHash[index] || 0);
  }
  return difference === 0;
}

export function adminSessionCookie(request: Request): string {
  const secure =
    optionalEnv("CLIPPILOT_COOKIE_SECURE") !== "false" &&
    (request.headers.get("x-forwarded-proto") === "https" ||
      new URL(request.url).protocol === "https:");
  return [
    `${SESSION_COOKIE}=${encodeURIComponent(requireEnv("CLIPPILOT_SESSION_TOKEN"))}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    "Max-Age=604800",
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

export function expiredAdminSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
}
