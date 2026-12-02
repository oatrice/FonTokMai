"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import { GlassNavbar } from "@/components/GlassNavbar";
import { AlertTriangle, CalendarClock, CloudRain, ImageOff, RefreshCw, X } from "lucide-react";

interface RainAlertLogItem {
  id: number;
  station_id: string;
  triggered_at: string | null;
  rain_level: number;
  storage_path: string | null;
  snapshot_url: string | null;
  evaluation: Record<string, unknown> | null;
}

const BKK_FORMATTER = new Intl.DateTimeFormat("th-TH", {
  timeZone: "Asia/Bangkok",
  dateStyle: "medium",
  timeStyle: "short",
});

function formatBkk(iso: string | null): string {
  if (!iso) return "—";
  const parsed = new Date(iso.endsWith("Z") ? iso : `${iso}Z`);
  if (Number.isNaN(parsed.getTime())) return "—";
  return BKK_FORMATTER.format(parsed);
}

export default function RainAlertHistoryPage() {
  const [items, setItems] = useState<RainAlertLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [stationFilter, setStationFilter] = useState("");
  const [days, setDays] = useState(30);
  const [preview, setPreview] = useState<RainAlertLogItem | null>(null);
  const [previewError, setPreviewError] = useState(false);

  const fetchItems = useCallback(async (): Promise<RainAlertLogItem[]> => {
    const params = new URLSearchParams({ days: String(days), limit: "200" });
    if (stationFilter) params.set("station_id", stationFilter);

    const res = await fetch(`/api/admin/rain-alert-log?${params.toString()}`, { cache: "no-store" });
    const data = await res.json();

    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    if (data.error) throw new Error(String(data.error));

    return Array.isArray(data.items) ? data.items : [];
  }, [days, stationFilter]);

  const applyResult = useCallback((pending: Promise<RainAlertLogItem[]>) => {
    pending
      .then((next) => {
        setItems(next);
        setError(null);
      })
      .catch((e) => {
        setError(e instanceof Error ? e.message : "โหลดข้อมูลไม่สำเร็จ");
        setItems([]);
      })
      .finally(() => {
        setLoading(false);
      });
  }, []);

  const refresh = () => {
    setLoading(true);
    applyResult(fetchItems());
  };

  useEffect(() => {
    applyResult(fetchItems());
  }, [applyResult, fetchItems]);

  const stations = useMemo(
    () => Array.from(new Set(items.map((item) => item.station_id))).sort(),
    [items]
  );

  const snapshotCount = items.filter((item) => item.snapshot_url).length;

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <GlassNavbar />
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-bold flex items-center gap-2">
              <CloudRain className="h-6 w-6 text-sky-400" aria-hidden="true" />
              ประวัติการแจ้งเตือนฝน
            </h1>
            <p className="text-sm text-slate-400 mt-1">
              เรดาร์ที่บันทึกไว้ตอนแจ้งเตือน พร้อมลิงก์ภาพที่สร้างใหม่ทุกครั้งที่เปิดหน้า
            </p>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={stationFilter}
              onChange={(event) => setStationFilter(event.target.value)}
              className="rounded-lg bg-slate-900 border border-white/10 px-3 py-2 text-sm"
              aria-label="กรองตามสถานีเรดาร์"
            >
              <option value="">ทุกสถานี</option>
              {stations.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
            <select
              value={days}
              onChange={(event) => setDays(Number(event.target.value))}
              className="rounded-lg bg-slate-900 border border-white/10 px-3 py-2 text-sm"
              aria-label="ช่วงเวลาย้อนหลัง"
            >
              <option value={7}>7 วัน</option>
              <option value={30}>30 วัน</option>
              <option value={90}>90 วัน</option>
            </select>
            <button
              onClick={refresh}
              disabled={loading}
              className="flex items-center gap-2 rounded-lg bg-sky-500/20 border border-sky-400/30 px-3 py-2 text-sm font-semibold text-sky-200 hover:bg-sky-500/30 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} aria-hidden="true" />
              รีเฟรช
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mt-6">
          <div className="rounded-xl border border-white/10 bg-white/5 p-4">
            <div className="text-xs text-slate-400">รายการทั้งหมด</div>
            <div className="text-2xl font-bold mt-1">{items.length}</div>
          </div>
          <div className="rounded-xl border border-white/10 bg-white/5 p-4">
            <div className="text-xs text-slate-400">มีภาพเรดาร์</div>
            <div className="text-2xl font-bold mt-1 text-sky-300">{snapshotCount}</div>
          </div>
          <div className="rounded-xl border border-white/10 bg-white/5 p-4">
            <div className="text-xs text-slate-400">ช่วงเวลาที่แสดง</div>
            <div className="text-2xl font-bold mt-1 flex items-center gap-2">
              <CalendarClock className="h-5 w-5 text-slate-400" aria-hidden="true" />
              {days} วัน
            </div>
          </div>
        </div>

        {error && (
          <div className="mt-6 flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-200">
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            โหลดประวัติไม่สำเร็จ: {error}
          </div>
        )}

        <div className="mt-6 overflow-hidden rounded-xl border border-white/10">
          <table className="w-full text-sm">
            <thead className="bg-white/5 text-slate-300">
              <tr>
                <th className="px-4 py-3 text-left font-semibold">เวลา (ไทย)</th>
                <th className="px-4 py-3 text-left font-semibold">สถานีเรดาร์</th>
                <th className="px-4 py-3 text-right font-semibold">ฝน (mm/hr)</th>
                <th className="px-4 py-3 text-left font-semibold">ภาพเรดาร์</th>
              </tr>
            </thead>
            <tbody>
              {loading && (
                <tr>
                  <td colSpan={4} className="px-4 py-10 text-center text-slate-400">
                    กำลังโหลด…
                  </td>
                </tr>
              )}
              {!loading && items.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-4 py-10 text-center text-slate-400">
                    ยังไม่มีประวัติการแจ้งเตือนในช่วงนี้
                  </td>
                </tr>
              )}
              {!loading &&
                items.map((item) => (
                  <tr key={item.id} className="border-t border-white/5 hover:bg-white/5">
                    <td className="px-4 py-3 text-slate-200">{formatBkk(item.triggered_at)}</td>
                    <td className="px-4 py-3 font-mono text-slate-300">{item.station_id}</td>
                    <td className="px-4 py-3 text-right font-semibold text-sky-300">
                      {item.rain_level.toFixed(1)}
                    </td>
                    <td className="px-4 py-3">
                      {item.snapshot_url ? (
                        <button
                          onClick={() => {
                            setPreviewError(false);
                            setPreview(item);
                          }}
                          className="rounded-lg border border-sky-400/30 bg-sky-500/10 px-3 py-1 text-xs font-semibold text-sky-200 hover:bg-sky-500/20"
                        >
                          ดูภาพ
                        </button>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-xs text-slate-500">
                          <ImageOff className="h-3.5 w-3.5" aria-hidden="true" />
                          ไม่มีภาพ
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </main>

      {preview && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="ภาพเรดาร์ตอนแจ้งเตือน"
          onClick={() => setPreview(null)}
        >
          <div
            className="w-full max-w-3xl rounded-2xl border border-white/10 bg-slate-900 p-4"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="text-sm font-semibold text-slate-200">
                  {preview.station_id} · {formatBkk(preview.triggered_at)}
                </div>
                <div className="text-xs text-slate-400 mt-1">
                  ฝน {preview.rain_level.toFixed(1)} mm/hr
                  {preview.evaluation?.location_name ? ` · ${String(preview.evaluation.location_name)}` : ""}
                </div>
              </div>
              <button
                onClick={() => setPreview(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
                aria-label="ปิด"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
            {preview.snapshot_url && !previewError ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={preview.snapshot_url}
                alt={`ภาพเรดาร์ ${preview.station_id}`}
                onError={() => setPreviewError(true)}
                className="mt-4 w-full rounded-xl border border-white/10 bg-black/40"
              />
            ) : (
              <div className="mt-4 rounded-xl border border-white/10 px-4 py-10 text-center text-slate-400">
                ไม่มีภาพสำหรับรายการนี้
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
