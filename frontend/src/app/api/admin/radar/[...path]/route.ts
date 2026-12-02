import { NextRequest, NextResponse } from "next/server";
import {
  backendBaseUrl,
  requireAdminApi,
  withAdminSecret,
} from "@/lib/admin-api";

type RouteContext = { params: Promise<{ path: string[] }> };

async function forward(request: NextRequest, context: RouteContext) {
  const unauthorized = await requireAdminApi(request);
  if (unauthorized) return unauthorized;

  const { path } = await context.params;
  const suffix = path.map(encodeURIComponent).join("/");
  const target = `${backendBaseUrl()}/api/v1/admin/radar/${suffix}${request.nextUrl.search}`;

  const headers = withAdminSecret();
  const contentType = request.headers.get("content-type");
  if (contentType) headers["content-type"] = contentType;
  const accept = request.headers.get("accept");
  if (accept) headers["accept"] = accept;

  const init: RequestInit = { method: request.method, headers, cache: "no-store" };
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = await request.arrayBuffer();
  }

  try {
    const upstream = await fetch(target, init);
    const body = await upstream.arrayBuffer();
    return new NextResponse(body, {
      status: upstream.status,
      headers: {
        "content-type": upstream.headers.get("content-type") || "application/octet-stream",
        "cache-control": "no-store",
      },
    });
  } catch (error) {
    console.error("❌ [API Proxy /api/admin/radar] Backend error:", error);
    return NextResponse.json({ error: "backend_unreachable" }, { status: 502 });
  }
}

export async function GET(request: NextRequest, context: RouteContext) {
  return forward(request, context);
}

export async function POST(request: NextRequest, context: RouteContext) {
  return forward(request, context);
}

export async function PUT(request: NextRequest, context: RouteContext) {
  return forward(request, context);
}

export async function PATCH(request: NextRequest, context: RouteContext) {
  return forward(request, context);
}

export async function DELETE(request: NextRequest, context: RouteContext) {
  return forward(request, context);
}
