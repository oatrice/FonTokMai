"use client";

import { FormEvent, useState } from "react";
import { navigateTo } from "@/lib/navigate";

export function AdminLoginForm({ nextPath }: { nextPath: string }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [redirecting, setRedirecting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (loading || redirecting) return;
    setLoading(true);
    setError(null);
    let navigating = false;

    try {
      const res = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });

      if (res.ok) {
        // Keep the button in a redirecting state: router.replace() + refresh()
        // could be interrupted before the new session cookie was used, leaving
        // the user on /admin/login with no feedback (#372). A full navigation
        // makes the server re-check the cookie for the target page.
        navigating = true;
        setRedirecting(true);
        navigateTo(nextPath);
        return;
      }

      if (res.status === 503) {
        setError("ยังไม่ได้ตั้งรหัสผู้ดูแลบนเซิร์ฟเวอร์ (ADMIN_DASHBOARD_PASSWORD หรือ CRON_SECRET)");
      } else if (res.status === 401) {
        setError("รหัสผ่านไม่ถูกต้อง");
      } else {
        setError(`เข้าสู่ระบบไม่สำเร็จ (HTTP ${res.status})`);
      }
    } catch {
      setError("เชื่อมต่อเซิร์ฟเวอร์ไม่ได้ กรุณาลองใหม่");
    } finally {
      // On success the page is navigating away; keep the redirecting state so
      // the form does not flash back to idle before the browser leaves.
      if (!navigating) setLoading(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div>
        <label htmlFor="admin-password" className="block text-sm font-medium text-slate-300 mb-2">
          รหัสผ่านผู้ดูแล
        </label>
        <input
          id="admin-password"
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete="current-password"
          autoFocus
          required
          disabled={redirecting}
          className="w-full rounded-xl border border-white/10 bg-slate-950/70 px-4 py-3 text-sm text-white placeholder:text-slate-500 outline-none transition focus:border-cyan-400/60 focus:ring-2 focus:ring-cyan-500/20"
          placeholder="••••••••••••"
        />
      </div>

      {error && (
        <p role="alert" className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
          {error}
        </p>
      )}

      {redirecting && (
        <p
          role="status"
          className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-200"
        >
          เข้าสู่ระบบสำเร็จ กำลังพาไปหน้าแดชบอร์ด…
        </p>
      )}

      <button
        type="submit"
        disabled={loading || redirecting || password.length === 0}
        className="w-full rounded-xl bg-gradient-to-r from-blue-600 to-cyan-500 px-4 py-3 text-sm font-semibold text-white shadow-lg shadow-cyan-500/20 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {redirecting ? "กำลังพาไปหน้าแดชบอร์ด…" : loading ? "กำลังเข้าสู่ระบบ…" : "เข้าสู่ระบบ"}
      </button>
    </form>
  );
}
