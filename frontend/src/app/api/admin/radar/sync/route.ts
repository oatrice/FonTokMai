import { NextResponse } from "next/server";

export async function POST() {
  const backendUrl = process.env.BACKEND_URL || "http://localhost:8000";
  try {
    const res = await fetch(`${backendUrl}/api/v1/admin/radar/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
    });
    if (!res.ok) {
      const errorText = await res.text();
      return NextResponse.json(
        { status: "error", message: `Backend sync error (${res.status}): ${errorText}` },
        { status: res.status }
      );
    }
    const data = await res.json();
    return NextResponse.json(data);
  } catch (error: any) {
    return NextResponse.json(
      { status: "error", message: error.message || "Failed to trigger live TMD radar sync" },
      { status: 500 }
    );
  }
}
