import type { Metadata } from "next";
import { AdminLoginForm } from "./AdminLoginForm";

export const metadata: Metadata = {
  title: "Admin Login | FonMaYang",
  robots: { index: false, follow: false },
};

function sanitizeNextPath(value: string | string[] | undefined): string {
  if (typeof value !== "string") return "/admin/radar";
  if (!value.startsWith("/admin") || value.startsWith("//")) return "/admin/radar";
  return value;
}

export default async function AdminLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  const params = await searchParams;
  const nextPath = sanitizeNextPath(params.next);

  return (
    <main className="min-h-screen bg-slate-950 flex items-center justify-center px-4 py-16">
      <div className="w-full max-w-md">
        <div className="rounded-3xl border border-white/10 bg-slate-900/60 backdrop-blur-xl shadow-2xl shadow-cyan-500/10 p-8">
          <div className="mb-8 text-center">
            <div className="mx-auto mb-4 h-14 w-14 rounded-2xl bg-gradient-to-tr from-blue-600 to-cyan-400 p-0.5">
              <div className="h-full w-full rounded-[14px] bg-slate-950 flex items-center justify-center text-2xl">
                🔐
              </div>
            </div>
            <h1 className="text-xl font-bold text-white">FonMaYang Admin</h1>
            <p className="mt-2 text-sm text-slate-400">
              ใส่รหัสผู้ดูแลเพื่อเข้าหน้า admin
            </p>
          </div>

          <AdminLoginForm nextPath={nextPath} />
        </div>

        <p className="mt-6 text-center text-xs text-slate-500">
          หน้านี้ใช้สำหรับทีมผู้ดูแลเท่านั้น · Session หมดอายุใน 12 ชั่วโมง
        </p>
      </div>
    </main>
  );
}
