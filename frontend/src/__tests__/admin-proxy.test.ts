/** @jest-environment node */

import { NextRequest } from "next/server";
import { proxy } from "@/proxy";
import { ADMIN_SESSION_COOKIE, createAdminSessionToken } from "@/lib/admin-auth";

const PASSWORD = "proxy-test-password";

describe("admin proxy", () => {
  beforeEach(() => {
    process.env.ADMIN_DASHBOARD_PASSWORD = PASSWORD;
    delete process.env.ADMIN_SESSION_SECRET;
  });

  afterAll(() => {
    delete process.env.ADMIN_DASHBOARD_PASSWORD;
    delete process.env.ADMIN_SESSION_SECRET;
  });

  it("redirects anonymous page requests to the login page", async () => {
    const response = await proxy(new NextRequest("https://example.com/admin/radar?tab=1"));
    expect(response.status).toBe(307);
    const location = response.headers.get("location") || "";
    expect(location).toContain("/admin/login");
    expect(location).toContain("next=%2Fadmin%2Fradar");
  });

  it("returns 401 for anonymous admin API requests", async () => {
    const response = await proxy(new NextRequest("https://example.com/api/admin/radar"));
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "unauthorized" });
  });

  it("leaves the login page and login endpoint public", async () => {
    const page = await proxy(new NextRequest("https://example.com/admin/login"));
    expect(page.status).toBe(200);
    expect(page.headers.get("x-middleware-next")).toBe("1");

    const api = await proxy(new NextRequest("https://example.com/api/admin/login", { method: "POST" }));
    expect(api.status).toBe(200);
  });

  it("allows requests with a valid session cookie", async () => {
    const token = await createAdminSessionToken();
    const request = new NextRequest("https://example.com/api/admin/rain-alert-log", {
      headers: { cookie: `${ADMIN_SESSION_COOKIE}=${token}` },
    });
    const response = await proxy(request);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("redirects /admin to the radar page once authenticated", async () => {
    const token = await createAdminSessionToken();
    const request = new NextRequest("https://example.com/admin", {
      headers: { cookie: `${ADMIN_SESSION_COOKIE}=${token}` },
    });
    const response = await proxy(request);
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://example.com/admin/radar");
  });
});
