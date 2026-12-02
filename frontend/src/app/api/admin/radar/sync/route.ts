import { NextRequest, NextResponse } from "next/server";
import { backendBaseUrl, requireAdminApi, withAdminSecret } from "@/lib/admin-api";

export async function POST(request: NextRequest) {
  const unauthorized = await requireAdminApi(request);
  if (unauthorized) return unauthorized;

  try {
    const res = await fetch(`${backendBaseUrl()}/api/v1/admin/radar/sync`, {
      method: "POST",
      headers: withAdminSecret({ "Content-Type": "application/json" }),
      cache: "no-store",
    });
    if (!res.ok) {
      const errorText = await res.text();
      return NextResponse.json(
        { status: "error", message: `Backend sync error (${res.status}): ${errorText}` },
        { status: res.status },
      );
    }
    const data = await res.json();
    return NextResponse.json(data);
  } catch (error) {
    return NextResponse.json(
      {
        status: "error",
        message: error instanceof Error ? error.message : "Failed to trigger live TMD radar sync",
      },
      { status: 500 },
    );
  }
}
