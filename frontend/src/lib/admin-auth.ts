/**
 * Admin session helpers.
 *
 * Passwords stay on the server: the browser only receives an HMAC-signed,
 * HttpOnly session cookie. The signing key is derived from
 * `ADMIN_SESSION_SECRET` when set, otherwise from the admin password itself.
 */

export const ADMIN_SESSION_COOKIE = "fm_admin_session";
export const ADMIN_SESSION_TTL_SECONDS = 12 * 60 * 60;

const encoder = new TextEncoder();
const TOKEN_VERSION = "v1";

export function getAdminPassword(): string {
  return process.env.ADMIN_DASHBOARD_PASSWORD || process.env.CRON_SECRET || "";
}

function getSessionSecret(): string {
  const dedicated = process.env.ADMIN_SESSION_SECRET;
  if (dedicated) return dedicated;
  const password = getAdminPassword();
  return password ? `fm-admin-session:${password}` : "";
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function sha256(value: string): Promise<Uint8Array> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", encoder.encode(value));
  return new Uint8Array(digest);
}

async function hmacSha256(secret: string, payload: string): Promise<Uint8Array> {
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await globalThis.crypto.subtle.sign(
    "HMAC",
    key,
    encoder.encode(payload),
  );
  return new Uint8Array(signature);
}

export async function checkAdminPassword(candidate: string): Promise<boolean> {
  const expected = getAdminPassword();
  if (!expected || typeof candidate !== "string" || candidate.length === 0) return false;
  const [candidateHash, expectedHash] = await Promise.all([
    sha256(candidate),
    sha256(expected),
  ]);
  return constantTimeEqual(candidateHash, expectedHash);
}

export async function createAdminSessionToken(nowMs: number = Date.now()): Promise<string> {
  const secret = getSessionSecret();
  if (!secret) throw new Error("admin session secret is not configured");
  const expiresAt = Math.floor(nowMs / 1000) + ADMIN_SESSION_TTL_SECONDS;
  const payload = `${TOKEN_VERSION}.${expiresAt}`;
  const signature = await hmacSha256(secret, payload);
  return `${payload}.${toBase64Url(signature)}`;
}

export async function verifyAdminSessionToken(
  token: string | undefined | null,
  nowMs: number = Date.now(),
): Promise<boolean> {
  const secret = getSessionSecret();
  if (!secret || !token) return false;

  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [version, expiresAtRaw, signatureRaw] = parts;
  if (version !== TOKEN_VERSION) return false;

  const expiresAt = Number(expiresAtRaw);
  if (!Number.isFinite(expiresAt) || expiresAt <= Math.floor(nowMs / 1000)) return false;

  let provided: Uint8Array;
  try {
    provided = fromBase64Url(signatureRaw);
  } catch {
    return false;
  }

  const expected = await hmacSha256(secret, `${version}.${expiresAtRaw}`);
  return constantTimeEqual(provided, expected);
}
