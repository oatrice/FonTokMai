import { NextRequest, NextResponse } from "next/server";
import { backendBaseUrl, requireAdminApi, withAdminSecret } from "@/lib/admin-api";

export async function GET(request: NextRequest) {
  const unauthorized = await requireAdminApi(request);
  if (unauthorized) return unauthorized;

  const search = request.nextUrl.search || "";

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);

    const res = await fetch(`${backendBaseUrl()}/api/v1/admin/rain-alert-log${search}`, {
      cache: "no-store",
      headers: withAdminSecret(),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (!res.ok) {
      console.error(`❌ [API Proxy /api/admin/rain-alert-log] Backend returned ${res.status}`);
      return NextResponse.json(
        { items: [], count: 0, error: `Backend returned ${res.status}` },
        { status: 200 },
      );
    }

    return NextResponse.json(await res.json());
  } catch (e) {
    console.error("❌ [API Proxy /api/admin/rain-alert-log] Backend error:", e);
    return NextResponse.json({ items: [], count: 0, error: "backend_unreachable" }, { status: 200 });
  }
}
