import { NextRequest, NextResponse } from "next/server";
import { requireAdminApi } from "@/lib/admin-api";

export async function GET(request: NextRequest) {
  const unauthorized = await requireAdminApi(request);
  if (unauthorized) return unauthorized;

  const backendUrl = process.env.BACKEND_URL || "http://localhost:8000";
  const cronSecret = process.env.CRON_SECRET || "";

  try {
    const res = await fetch(`${backendUrl}/api/locations`, {
      cache: "no-store",
      headers: {
        "x-cron-secret": cronSecret,
        "Content-Type": "application/json",
      },
    });

    if (res.ok) {
      const data = await res.json();
      return NextResponse.json(data);
    }
    return NextResponse.json({ error: "Failed to fetch locations from backend" }, { status: res.status });
  } catch (err) {
    console.error("❌ [API Proxy /api/locations] Backend error:", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
