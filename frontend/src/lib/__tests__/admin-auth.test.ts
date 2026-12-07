/** @jest-environment node */

import {
  ADMIN_SESSION_TTL_SECONDS,
  checkAdminPassword,
  createAdminSessionToken,
  verifyAdminSessionToken,
} from "@/lib/admin-auth";

const PASSWORD = "correct-horse-battery-staple";

describe("admin auth helpers", () => {
  beforeEach(() => {
    process.env.ADMIN_DASHBOARD_PASSWORD = PASSWORD;
    delete process.env.ADMIN_SESSION_SECRET;
  });

  afterAll(() => {
    delete process.env.ADMIN_DASHBOARD_PASSWORD;
    delete process.env.ADMIN_SESSION_SECRET;
    delete process.env.CRON_SECRET;
  });

  it("accepts the configured password only", async () => {
    await expect(checkAdminPassword(PASSWORD)).resolves.toBe(true);
    await expect(checkAdminPassword("wrong")).resolves.toBe(false);
    await expect(checkAdminPassword("")).resolves.toBe(false);
  });

  it("falls back to CRON_SECRET when no dashboard password is set", async () => {
    delete process.env.ADMIN_DASHBOARD_PASSWORD;
    process.env.CRON_SECRET = "cron-secret-value";
    await expect(checkAdminPassword("cron-secret-value")).resolves.toBe(true);
    await expect(checkAdminPassword(PASSWORD)).resolves.toBe(false);
  });

  it("round-trips a signed session token", async () => {
    const token = await createAdminSessionToken();
    await expect(verifyAdminSessionToken(token)).resolves.toBe(true);
  });

  it("rejects expired, tampered and malformed tokens", async () => {
    const expired = await createAdminSessionToken(
      Date.now() - (ADMIN_SESSION_TTL_SECONDS + 60) * 1000,
    );
    await expect(verifyAdminSessionToken(expired)).resolves.toBe(false);

    const valid = await createAdminSessionToken();
    const [version, exp, signature] = valid.split(".");
    const tampered = `${version}.${Number(exp) + 60}.${signature}`;
    await expect(verifyAdminSessionToken(tampered)).resolves.toBe(false);

    await expect(verifyAdminSessionToken(undefined)).resolves.toBe(false);
    await expect(verifyAdminSessionToken("not-a-token")).resolves.toBe(false);
    await expect(verifyAdminSessionToken("v1.9999999999.bad")).resolves.toBe(false);
  });

  it("rejects sessions signed with a different secret", async () => {
    const token = await createAdminSessionToken();
    process.env.ADMIN_SESSION_SECRET = "a-different-secret";
    await expect(verifyAdminSessionToken(token)).resolves.toBe(false);
  });
});
