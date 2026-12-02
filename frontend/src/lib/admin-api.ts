import { NextRequest, NextResponse } from "next/server";
import { ADMIN_SESSION_COOKIE, verifyAdminSessionToken } from "./admin-auth";

export async function isAdminRequestAuthorized(request: NextRequest): Promise<boolean> {
  const token = request.cookies.get(ADMIN_SESSION_COOKIE)?.value;
  return verifyAdminSessionToken(token);
}

/**
 * Defence in depth: proxy.ts already gates /api/admin/*, but each route handler
 * checks the session again so a matcher change cannot silently expose data.
 */
export async function requireAdminApi(request: NextRequest): Promise<NextResponse | null> {
  if (await isAdminRequestAuthorized(request)) return null;
  return NextResponse.json({ error: "unauthorized" }, { status: 401 });
}

export function backendBaseUrl(): string {
  return process.env.BACKEND_URL || "http://127.0.0.1:8000";
}

/** Server-side only: never expose CRON_SECRET to the browser. */
export function withAdminSecret(headers: Record<string, string> = {}): Record<string, string> {
  const secret = process.env.CRON_SECRET;
  if (!secret) return headers;
  return { ...headers, "x-cron-secret": secret };
}
