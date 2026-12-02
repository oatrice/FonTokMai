import { NextRequest, NextResponse } from "next/server";
import {
  ADMIN_SESSION_COOKIE,
  ADMIN_SESSION_TTL_SECONDS,
  checkAdminPassword,
  createAdminSessionToken,
  getAdminPassword,
} from "@/lib/admin-auth";

export async function POST(request: NextRequest) {
  if (!getAdminPassword()) {
    return NextResponse.json(
      { error: "admin_login_not_configured" },
      { status: 503 },
    );
  }

  let password = "";
  try {
    const body = await request.json();
    if (body && typeof body.password === "string") password = body.password;
  } catch {
    // fall through to the generic invalid-password response
  }

  const valid = await checkAdminPassword(password);
  if (!valid) {
    // Slow down brute-force attempts; real rate limiting belongs at the edge.
    await new Promise((resolve) => setTimeout(resolve, 400));
    return NextResponse.json({ error: "invalid_password" }, { status: 401 });
  }

  const token = await createAdminSessionToken();
  const response = NextResponse.json({ ok: true });
  response.cookies.set({
    name: ADMIN_SESSION_COOKIE,
    value: token,
    httpOnly: true,
    sameSite: "lax",
    secure: request.nextUrl.protocol === "https:",
    path: "/",
    maxAge: ADMIN_SESSION_TTL_SECONDS,
  });
  return response;
}
