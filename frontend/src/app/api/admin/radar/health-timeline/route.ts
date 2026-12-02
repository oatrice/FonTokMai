import { NextRequest, NextResponse } from "next/server";
import { backendBaseUrl, requireAdminApi, withAdminSecret } from "@/lib/admin-api";

export async function GET(request: NextRequest) {
  const unauthorized = await requireAdminApi(request);
  if (unauthorized) return unauthorized;

  const { searchParams } = new URL(request.url);
  const stationCode = searchParams.get("station_code");

  try {
    const url = stationCode
      ? `${backendBaseUrl()}/api/v1/admin/radar/health-timeline?station_code=${encodeURIComponent(stationCode)}`
      : `${backendBaseUrl()}/api/v1/admin/radar/health-timeline`;

    const res = await fetch(url, { cache: "no-store", headers: withAdminSecret() });
    if (res.ok) {
      const data = await res.json();
      return NextResponse.json(data);
    }
  } catch (err) {
    console.error("❌ [API Proxy /api/admin/radar/health-timeline] Backend error:", err);
  }

  // Fallback empty response
  return NextResponse.json({
    status: "ok",
    total_buckets: 96,
    bucket_minutes: 15,
    stations: [],
  });
}
