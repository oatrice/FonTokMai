import { NextRequest, NextResponse } from "next/server";

export async function GET(request: NextRequest) {
  const backendUrl = process.env.BACKEND_URL || "http://127.0.0.1:8000";
  const search = request.nextUrl.search || "";

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);

    const res = await fetch(`${backendUrl}/api/v1/admin/rain-alert-log${search}`, {
      cache: "no-store",
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (!res.ok) {
      console.error(`❌ [API Proxy /api/admin/rain-alert-log] Backend returned ${res.status}`);
      return NextResponse.json(
        { items: [], count: 0, error: `Backend returned ${res.status}` },
        { status: 200 }
      );
    }

    return NextResponse.json(await res.json());
  } catch (e) {
    console.error("❌ [API Proxy /api/admin/rain-alert-log] Backend error:", e);
    return NextResponse.json({ items: [], count: 0, error: "backend_unreachable" }, { status: 200 });
  }
}
