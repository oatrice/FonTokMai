"use client";

import React, { useState } from "react";
import {
  GcpTiePoint,
  GcpSolveResult,
  Bbox,
  Crop,
  Calibration,
  solveGcpCalibration,
  generatePresetGcpPoints,
  generatePhsMueangGcpPoints,
  generateRygGcpPoints,
  projectCanvasToGeo,
  projectGeoJsonToCanvas,
  DEFAULT_GCP_COLORS,
} from "./gcpSolver";
import {
  MapPin,
  Crosshair,
  Check,
  Plus,
  Trash2,
  Zap,
  Crop as CropIcon,
  RotateCcw,
  AlertCircle,
  HelpCircle,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowDown,
  Save,
  Copy,
  Download,
} from "lucide-react";

interface Props {
  bbox: Bbox;
  centerLat: number;
  centerLng: number;
  crop: Crop;
  calibration: Calibration;
  tiePoints: GcpTiePoint[];
  onChangeTiePoints: (points: GcpTiePoint[]) => void;
  onApplyCalibration: (cal: { offsetLat: number; offsetLng: number; scaleLat: number; scaleLng: number }) => void;
  onApplyCrop: (crop: Crop) => void;
  pinningMode: "none" | "image" | "map";
  onChangePinningMode: (mode: "none" | "image" | "map") => void;
  activePointId: string | null;
  onSelectActivePoint: (id: string | null) => void;
  overlayMode?: "rectangle" | "azimuthal";
  radiusKm?: number;
  stationCode?: string;
  canvasWidth?: number;
  canvasHeight?: number;
}

export function GcpTiePointsPanel({
  bbox,
  centerLat,
  centerLng,
  crop,
  calibration,
  tiePoints,
  onChangeTiePoints,
  onApplyCalibration,
  onApplyCrop,
  pinningMode,
  onChangePinningMode,
  activePointId,
  onSelectActivePoint,
  overlayMode = "rectangle",
  radiusKm = 240,
  stationCode,
  canvasWidth = 800,
  canvasHeight = 800,
}: Props) {
  const [showHelp, setShowHelp] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saved" | "copied" | "imported" | "cleared">("idle");

  // Solve calibration parameters in real-time
  const solveResult: GcpSolveResult | null = React.useMemo(() => {
    return solveGcpCalibration(tiePoints, bbox, centerLat, centerLng, crop, canvasWidth, canvasHeight);
  }, [tiePoints, bbox, centerLat, centerLng, crop, canvasWidth, canvasHeight]);

  // Handler to load standard 4 corners + center preset
  const handleLoadPresets = () => {
    const presets = generatePresetGcpPoints(bbox, centerLat, centerLng, crop, calibration);
    onChangeTiePoints(presets);
    if (presets.length > 0) {
      onSelectActivePoint(presets[0].id);
    }
  };

  // Handler to load 18 Mueang Districts for Phitsanulok phs240
  const handleLoadPhsMueang = () => {
    const points = generatePhsMueangGcpPoints(crop, centerLat, centerLng);
    onChangeTiePoints(points);
    if (points.length > 0) {
      onSelectActivePoint(points[0].id);
    }
  };

  // Handler to load 18 Landmarks for Rayong ryg
  const handleLoadRygLandmarks = () => {
    const points = generateRygGcpPoints(crop, centerLat, centerLng);
    onChangeTiePoints(points);
    if (points.length > 0) {
      onSelectActivePoint(points[0].id);
    }
  };

  // Add custom point with distributed spiral offset so pins do not pile up in the center
  const handleAddCustomPoint = () => {
    const newId = `gcp-${Date.now()}`;
    const count = tiePoints.length;
    const angleRad = ((count * 45 + 25) * Math.PI) / 180;
    const offsetPx = 80 + (count % 4) * 30; // 80px to 170px away from center
    const rawCx = crop.x + crop.width / 2;
    const rawCy = crop.y + crop.height / 2;
    const newImgX = Math.round(rawCx + offsetPx * Math.cos(angleRad));
    const newImgY = Math.round(rawCy + offsetPx * Math.sin(angleRad));

    // Calculate model-projected lat/lng for this pixel
    const newGeo = projectCanvasToGeo(newImgX, newImgY, bbox, centerLat, centerLng, crop, calibration);
    const color = DEFAULT_GCP_COLORS[count % DEFAULT_GCP_COLORS.length];

    const newPoint: GcpTiePoint = {
      id: newId,
      name: `Custom Pin #${count + 1}`,
      imageX: newImgX,
      imageY: newImgY,
      mapLat: parseFloat(newGeo.lat.toFixed(4)),
      mapLng: parseFloat(newGeo.lng.toFixed(4)),
      enabled: true,
      color,
    };
    onChangeTiePoints([...tiePoints, newPoint]);
    onSelectActivePoint(newId);
  };

  // Delete point
  const handleDeletePoint = (id: string) => {
    const updated = tiePoints.filter((p) => p.id !== id);
    onChangeTiePoints(updated);
    if (activePointId === id) {
      onSelectActivePoint(updated.length > 0 ? updated[0].id : null);
    }
  };

  // Toggle enabled
  const handleToggleEnabled = (id: string) => {
    const updated = tiePoints.map((p) => (p.id === id ? { ...p, enabled: !p.enabled } : p));
    onChangeTiePoints(updated);
  };

  // Update field
  const handleUpdateField = (id: string, field: keyof GcpTiePoint, value: any) => {
    const updated = tiePoints.map((p) => (p.id === id ? { ...p, [field]: value } : p));
    onChangeTiePoints(updated);
  };

  // Explicit Save to LocalStorage
  const handleSaveManually = () => {
    if (typeof window === "undefined") return;
    const key = `gcp_tie_points_${stationCode || "default"}`;
    try {
      localStorage.setItem(key, JSON.stringify(tiePoints));
      setSaveStatus("saved");
      setTimeout(() => setSaveStatus("idle"), 2500);
    } catch (err) {
      console.error("Save tie points failed", err);
    }
  };

  // Export to clipboard as JSON
  const handleExportJson = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(tiePoints, null, 2));
      setSaveStatus("copied");
      setTimeout(() => setSaveStatus("idle"), 2500);
    } catch (err) {
      console.error("Export tie points failed", err);
    }
  };

  // Import from JSON prompt
  const handleImportJson = () => {
    const raw = window.prompt("วางข้อมูล JSON ของหมุด GCP ที่ต้องการนำเข้า:");
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        const valid = parsed.every(
          (p: any) =>
            typeof p.imageX === "number" &&
            typeof p.imageY === "number" &&
            typeof p.mapLat === "number" &&
            typeof p.mapLng === "number"
        );
        if (!valid) {
          alert("รูปแบบ JSON ไม่ถูกต้อง: ขาดพิกัด imageX, imageY, mapLat หรือ mapLng");
          return;
        }
        onChangeTiePoints(parsed);
        if (typeof window !== "undefined") {
          localStorage.setItem(`gcp_tie_points_${stationCode || "default"}`, JSON.stringify(parsed));
        }
        setSaveStatus("imported");
        setTimeout(() => setSaveStatus("idle"), 2500);
      } else {
        alert("ไม่พบรายการหมุดใน JSON");
      }
    } catch (err) {
      alert("ไม่สามารถอ่านข้อมูล JSON ได้: " + (err instanceof Error ? err.message : String(err)));
    }
  };

  // Clear all points
  const handleClearAll = () => {
    if (tiePoints.length === 0) return;
    if (window.confirm(`ต้องการลบหมุด GCP ทั้งหมด (${tiePoints.length} จุด) ของสถานีนี้ใช่หรือไม่?`)) {
      onChangeTiePoints([]);
      onSelectActivePoint(null);
      if (typeof window !== "undefined") {
        localStorage.removeItem(`gcp_tie_points_${stationCode || "default"}`);
      }
      setSaveStatus("cleared");
      setTimeout(() => setSaveStatus("idle"), 2000);
    }
  };

  return (
    <div className="bg-gray-900 rounded-xl border border-gray-700 p-4 space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <MapPin suppressHydrationWarning className="text-cyan-400" size={16} />
          <h2 className="text-sm font-semibold text-gray-200">GCP Tie-Points Pinning & Solver</h2>
          <button
            onClick={() => setShowHelp(!showHelp)}
            className="text-gray-500 hover:text-gray-300"
            title="วิธีใช้งาน"
          >
            <HelpCircle size={14} />
          </button>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={handleLoadPresets}
            className="text-xs bg-gray-800 hover:bg-gray-700 text-cyan-300 px-2.5 py-1 rounded border border-gray-600 flex items-center gap-1 transition-colors"
            title="ปักหมุด 4 มุมมาตรฐาน + ศูนย์กลาง"
          >
            <RotateCcw size={12} /> 4 มุม + Pivot
          </button>
          {stationCode?.includes("ryg") ? (
            <button
              type="button"
              suppressHydrationWarning
              onClick={handleLoadRygLandmarks}
              className="text-xs bg-emerald-950/70 hover:bg-emerald-900 text-emerald-300 px-2.5 py-1 rounded border border-emerald-700/60 flex items-center gap-1 transition-colors"
              title="ปักหมุด 18 จุดอ้างอิงตะวันออกและอ่าวไทย ในรัศมี 240km ของเรดาร์ระยอง"
            >
              <MapPin size={12} /> 18 จุดอ้างอิง (ryg)
            </button>
          ) : (
            <button
              type="button"
              suppressHydrationWarning
              onClick={handleLoadPhsMueang}
              className="text-xs bg-emerald-950/70 hover:bg-emerald-900 text-emerald-300 px-2.5 py-1 rounded border border-emerald-700/60 flex items-center gap-1 transition-colors"
              title="ปักหมุด 18 อำเภอเมืองในรัศมี 240km ของเรดาร์พิษณุโลก"
            >
              <MapPin size={12} /> 18 อำเภอเมือง (phs240)
            </button>
          )}
          <button
            onClick={handleAddCustomPoint}
            className="text-xs bg-cyan-900/60 hover:bg-cyan-800/80 text-cyan-200 px-2.5 py-1 rounded border border-cyan-700/60 flex items-center gap-1 transition-colors"
          >
            <Plus size={12} /> เพิ่มหมุด
          </button>
        </div>
      </div>

      {/* Persistence / Storage Bar */}
      <div className="flex items-center justify-between flex-wrap gap-2 bg-gray-950/70 px-3 py-2 rounded-lg border border-gray-800 text-xs">
        <div className="flex items-center gap-2 text-gray-300">
          <Save size={13} className="text-cyan-400" />
          <span className="font-mono text-[11px] text-gray-400">
            หมุดบันทึกอัตโนมัติ: <b className="text-cyan-300">{tiePoints.length}</b> จุด
          </span>
          {saveStatus === "saved" && (
            <span className="text-emerald-400 font-semibold text-[10px] flex items-center gap-0.5 animate-pulse">
              <Check size={11} /> บันทึกแล้ว ✓
            </span>
          )}
          {saveStatus === "copied" && (
            <span className="text-cyan-400 font-semibold text-[10px] flex items-center gap-0.5">
              <Check size={11} /> คัดลอก JSON แล้ว ✓
            </span>
          )}
          {saveStatus === "imported" && (
            <span className="text-emerald-400 font-semibold text-[10px] flex items-center gap-0.5">
              <Check size={11} /> นำเข้าสำเร็จ ✓
            </span>
          )}
          {saveStatus === "cleared" && (
            <span className="text-amber-400 font-semibold text-[10px] flex items-center gap-0.5">
              ล้างหมุดแล้ว
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={handleSaveManually}
            className="px-2 py-1 bg-cyan-950/80 hover:bg-cyan-900 text-cyan-200 rounded border border-cyan-700/60 text-[11px] flex items-center gap-1 transition-colors"
            title="บันทึกหมุดลงหน่วยความจำเบราว์เซอร์สำหรับสถานีนี้ทันที"
          >
            <Save size={11} /> 💾 บันทึกหมุด
          </button>
          <button
            type="button"
            onClick={handleExportJson}
            className="px-2 py-1 bg-gray-800 hover:bg-gray-700 text-gray-300 rounded border border-gray-700 text-[11px] flex items-center gap-1 transition-colors"
            title="คัดลอก JSON ของหมุดทั้งหมดไปยัง Clipboard เพื่อสำรองข้อมูล"
          >
            <Copy size={11} /> 📋 ส่งออก JSON
          </button>
          <button
            type="button"
            onClick={handleImportJson}
            className="px-2 py-1 bg-gray-800 hover:bg-gray-700 text-gray-300 rounded border border-gray-700 text-[11px] flex items-center gap-1 transition-colors"
            title="นำเข้าหมุดจาก JSON"
          >
            <Download size={11} /> 📥 นำเข้า
          </button>
          {tiePoints.length > 0 && (
            <button
              type="button"
              onClick={handleClearAll}
              className="px-2 py-1 bg-red-950/40 hover:bg-red-900/60 text-red-300 rounded border border-red-800/40 text-[11px] flex items-center gap-1 transition-colors"
              title="ลบหมุดทั้งหมดของสถานีนี้"
            >
              <Trash2 size={11} /> ล้าง
            </button>
          )}
        </div>
      </div>

      {showHelp && (
        <div className="bg-gray-800/80 rounded-lg p-3 text-xs text-gray-300 border border-gray-700 space-y-1">
          <p className="font-semibold text-cyan-300">💡 วิธีการปักหมุด Ground Control Points (GCP):</p>
          <ol className="list-decimal list-inside space-y-0.5 text-gray-400">
            <li>เลือกหมุดที่ต้องการ หรือกด <b>&quot;4 มุม + Pivot&quot;</b></li>
            <li>กด <b>🎯 เล็งบนรูป</b> แล้วคลิกตำแหน่งบน Canvas ภาพเรดาร์เพื่อมาร์กพิกัดพิกเซล (X, Y)</li>
            <li>กด <b>🗺️ เล็งบนแผนที่</b> แล้วคลิกจุดจริงบนแผนที่ Leaflet เพื่อมาร์กพิกัด Lat, Lng</li>
            <li>ระบบจะคำนวณ OLS Regression หักล้างค่า Drift และคำนวณสเกลที่ต้องปรับให้อัตโนมัติ</li>
          </ol>
        </div>
      )}

      {/* Pinning Mode Bar */}
      <div className="flex items-center justify-between bg-gray-800/60 rounded-lg p-2 border border-gray-700/60">
        <span className="text-xs text-gray-400">โหมดการคลิก:</span>
        <div className="flex rounded overflow-hidden border border-gray-700 text-xs">
          <button
            onClick={() => onChangePinningMode("none")}
            className={`px-2.5 py-1 transition-colors ${
              pinningMode === "none" ? "bg-gray-700 text-white" : "text-gray-400 hover:text-gray-200"
            }`}
          >
            ปกติ
          </button>
          <button
            onClick={() => onChangePinningMode("image")}
            className={`flex items-center gap-1 px-2.5 py-1 transition-colors border-l border-gray-700 ${
              pinningMode === "image" ? "bg-cyan-600 text-white font-medium" : "text-gray-400 hover:text-cyan-300"
            }`}
            title="คลิกบนรูปเรดาร์เพื่อบันทึกพิกัดพิกเซล X, Y ของหมุดที่เลือก"
          >
            <Crosshair size={12} /> 🎯 เล็งบนรูป
          </button>
          <button
            onClick={() => onChangePinningMode("map")}
            className={`flex items-center gap-1 px-2.5 py-1 transition-colors border-l border-gray-700 ${
              pinningMode === "map" ? "bg-emerald-600 text-white font-medium" : "text-gray-400 hover:text-emerald-300"
            }`}
            title="คลิกบนแผนที่ Leaflet เพื่อบันทึกพิกัด Lat, Lng ของหมุดที่เลือก"
          >
            <MapPin size={12} /> 🗺️ เล็งบนแผนที่
          </button>
        </div>
      </div>

      {/* Points Table */}
      <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
        {tiePoints.length === 0 ? (
          <div className="text-center py-4 text-xs text-gray-500">
            ยังไม่มีหมุด GCP — กด &quot;4 มุม + Pivot&quot; เพื่อเริ่มต้น
          </div>
        ) : (
          tiePoints.map((pt, idx) => {
            const isSelected = activePointId === pt.id;
            const errInfo = solveResult?.pointErrorsKm.find((e) => e.id === pt.id);

            return (
              <div
                key={pt.id}
                onClick={() => onSelectActivePoint(pt.id)}
                className={`p-2.5 rounded-lg border text-xs cursor-pointer transition-all ${
                  isSelected
                    ? "bg-gray-800 border-cyan-500 shadow-sm"
                    : "bg-gray-800/40 border-gray-700/60 hover:border-gray-600"
                }`}
              >
                <div className="flex items-center justify-between mb-1.5">
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={pt.enabled}
                      onChange={(e) => {
                        e.stopPropagation();
                        handleToggleEnabled(pt.id);
                      }}
                      className="accent-cyan-400 cursor-pointer"
                    />
                    <span
                      className="w-2.5 h-2.5 rounded-full inline-block shrink-0"
                      style={{ backgroundColor: pt.color || "#00dcff" }}
                    />
                    <input
                      type="text"
                      value={pt.name}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => handleUpdateField(pt.id, "name", e.target.value)}
                      className="bg-transparent text-gray-200 font-medium focus:outline-none focus:border-b border-cyan-400 text-xs w-28"
                    />
                  </div>

                  <div className="flex items-center gap-2">
                    {errInfo !== undefined && (
                      <span
                        className={`font-mono text-[10px] px-1.5 py-0.5 rounded ${
                          errInfo.errorKm <= 0.5
                            ? "bg-emerald-950/80 text-emerald-300 border border-emerald-800"
                            : errInfo.errorKm <= 1.5
                            ? "bg-yellow-950/80 text-yellow-300 border border-yellow-800"
                            : "bg-red-950/80 text-red-300 border border-red-800"
                        }`}
                        title="ค่า Drift Residual ของจุดนี้"
                      >
                        {errInfo.errorKm.toFixed(2)} km
                      </span>
                    )}
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeletePoint(pt.id);
                      }}
                      className="text-gray-500 hover:text-red-400 p-0.5"
                      title="ลบจุดนี้"
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>

                {/* Editable Coordinate Blocks */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2 pt-2 border-t border-gray-700/50">
                  {/* Left: Pixel (X, Y) Coordinates */}
                  <div className="bg-gray-900/90 p-2 rounded border border-gray-700/60 flex flex-col gap-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-cyan-400 font-semibold flex items-center gap-1">
                        🎯 Pixel (ภาพเรดาร์)
                      </span>
                      <span className="text-[10px] text-gray-500 font-mono">0-{canvasWidth} px</span>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5">
                      <div className="flex items-center bg-gray-950 px-2 py-1 rounded border border-gray-700 focus-within:border-cyan-500">
                        <span className="text-[10px] text-gray-500 font-mono mr-1">X:</span>
                        <input
                          type="number"
                          value={pt.imageX}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            const val = parseInt(e.target.value, 10);
                            handleUpdateField(pt.id, "imageX", isNaN(val) ? 0 : val);
                          }}
                          className="w-full bg-transparent font-mono text-cyan-200 text-xs focus:outline-none"
                          min={0}
                          max={canvasWidth}
                        />
                      </div>
                      <div className="flex items-center bg-gray-950 px-2 py-1 rounded border border-gray-700 focus-within:border-cyan-500">
                        <span className="text-[10px] text-gray-500 font-mono mr-1">Y:</span>
                        <input
                          type="number"
                          value={pt.imageY}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            const val = parseInt(e.target.value, 10);
                            handleUpdateField(pt.id, "imageY", isNaN(val) ? 0 : val);
                          }}
                          className="w-full bg-transparent font-mono text-cyan-200 text-xs focus:outline-none"
                          min={0}
                          max={canvasHeight}
                        />
                      </div>
                    </div>

                    {/* Nudge & Sync Pixel Buttons */}
                    <div className="flex items-center justify-between text-[10px] pt-1" onClick={(e) => e.stopPropagation()}>
                      <div className="flex items-center gap-0.5">
                        <span className="text-gray-500 text-[10px] mr-1">ขยับ:</span>
                        <button
                          type="button"
                          onClick={() => handleUpdateField(pt.id, "imageX", pt.imageX - 1)}
                          className="px-1.5 py-0.5 bg-gray-800 hover:bg-gray-700 text-gray-300 rounded text-[10px] font-mono border border-gray-700"
                          title="เลื่อนซ้าย 1px (X - 1)"
                        >
                          ←
                        </button>
                        <button
                          type="button"
                          onClick={() => handleUpdateField(pt.id, "imageX", pt.imageX + 1)}
                          className="px-1.5 py-0.5 bg-gray-800 hover:bg-gray-700 text-gray-300 rounded text-[10px] font-mono border border-gray-700"
                          title="เลื่อนขวา 1px (X + 1)"
                        >
                          →
                        </button>
                        <button
                          type="button"
                          onClick={() => handleUpdateField(pt.id, "imageY", pt.imageY - 1)}
                          className="px-1.5 py-0.5 bg-gray-800 hover:bg-gray-700 text-gray-300 rounded text-[10px] font-mono border border-gray-700"
                          title="เลื่อนขึ้น 1px (Y - 1)"
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          onClick={() => handleUpdateField(pt.id, "imageY", pt.imageY + 1)}
                          className="px-1.5 py-0.5 bg-gray-800 hover:bg-gray-700 text-gray-300 rounded text-[10px] font-mono border border-gray-700"
                          title="เลื่อนลง 1px (Y + 1)"
                        >
                          ↓
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          const px = projectGeoJsonToCanvas(
                            pt.mapLat,
                            pt.mapLng,
                            bbox,
                            centerLat,
                            centerLng,
                            crop,
                            calibration,
                            overlayMode,
                            radiusKm
                          );
                          handleUpdateField(pt.id, "imageX", Math.round(px.x));
                          handleUpdateField(pt.id, "imageY", Math.round(px.y));
                        }}
                        className="text-[10px] text-cyan-400 hover:text-cyan-300 underline underline-offset-2 flex items-center gap-0.5"
                        title="คำนวณตำแหน่ง Pixel บนภาพเรดาร์จากพิกัด Lat, Lng บนแผนที่"
                      >
                        ⚡ ซิงค์จาก Map
                      </button>
                    </div>
                  </div>

                  {/* Right: Map (Lat, Lng) Coordinates */}
                  <div className="bg-gray-900/90 p-2 rounded border border-gray-700/60 flex flex-col gap-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-emerald-400 font-semibold flex items-center gap-1">
                        🗺️ Map (พิกัดโลก)
                      </span>
                      <span className="text-[10px] text-gray-500 font-mono">องศา (°)</span>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5">
                      <div className="flex items-center bg-gray-950 px-2 py-1 rounded border border-gray-700 focus-within:border-emerald-500">
                        <span className="text-[10px] text-gray-500 font-mono mr-1">Lat:</span>
                        <input
                          type="number"
                          step="0.001"
                          value={pt.mapLat}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            const val = parseFloat(e.target.value);
                            handleUpdateField(pt.id, "mapLat", isNaN(val) ? 0 : val);
                          }}
                          className="w-full bg-transparent font-mono text-emerald-200 text-xs focus:outline-none"
                        />
                      </div>
                      <div className="flex items-center bg-gray-950 px-2 py-1 rounded border border-gray-700 focus-within:border-emerald-500">
                        <span className="text-[10px] text-gray-500 font-mono mr-1">Lng:</span>
                        <input
                          type="number"
                          step="0.001"
                          value={pt.mapLng}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => {
                            const val = parseFloat(e.target.value);
                            handleUpdateField(pt.id, "mapLng", isNaN(val) ? 0 : val);
                          }}
                          className="w-full bg-transparent font-mono text-emerald-200 text-xs focus:outline-none"
                        />
                      </div>
                    </div>

                    {/* Sync Map from Pixel Button */}
                    <div className="flex items-center justify-end text-[10px] pt-1" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        onClick={() => {
                          const geo = projectCanvasToGeo(
                            pt.imageX,
                            pt.imageY,
                            bbox,
                            centerLat,
                            centerLng,
                            crop,
                            calibration
                          );
                          handleUpdateField(pt.id, "mapLat", parseFloat(geo.lat.toFixed(4)));
                          handleUpdateField(pt.id, "mapLng", parseFloat(geo.lng.toFixed(4)));
                        }}
                        className="text-[10px] text-emerald-400 hover:text-emerald-300 underline underline-offset-2 flex items-center gap-0.5"
                        title="คำนวณตำแหน่ง Lat, Lng บนแผนที่จากจุดพิกเซล X, Y บนภาพเรดาร์"
                      >
                        ⚡ ซิงค์ Map จาก Pixel
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Solver Summary & Quick Actions */}
      {solveResult && solveResult.pointCount > 0 && (
        <div className="bg-gray-800/80 rounded-lg p-3 border border-gray-700/80 space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="text-gray-400">ผลการแก้สมการ (OLS Solver):</span>
            <span
              className={`font-semibold px-2 py-0.5 rounded text-[11px] ${
                solveResult.rmsErrorKm <= 0.5
                  ? "bg-emerald-900/60 text-emerald-300 border border-emerald-600/60"
                  : "bg-yellow-900/60 text-yellow-300 border border-yellow-600/60"
              }`}
            >
              RMS Error: {solveResult.rmsErrorKm.toFixed(3)} km{" "}
              {solveResult.rmsErrorKm <= 0.5 ? "✓ ALIGNED" : "⚠️ MISALIGNED"}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs font-mono">
            <div className="bg-gray-900/90 p-2 rounded border border-gray-700/50">
              <span className="text-gray-500 block text-[10px]">Solved Offsets</span>
              <span className="text-cyan-300">Lat: {solveResult.offsetLat >= 0 ? "+" : ""}{solveResult.offsetLat.toFixed(4)}°</span>
              <br />
              <span className="text-cyan-300">Lng: {solveResult.offsetLng >= 0 ? "+" : ""}{solveResult.offsetLng.toFixed(4)}°</span>
            </div>
            <div className="bg-gray-900/90 p-2 rounded border border-gray-700/50">
              <span className="text-gray-500 block text-[10px]">Solved Scales</span>
              <span className="text-amber-300">Scale Lat: {solveResult.scaleLat.toFixed(4)}×</span>
              <br />
              <span className="text-amber-300">Scale Lng: {solveResult.scaleLng.toFixed(4)}×</span>
            </div>
          </div>

          {/* Action buttons */}
          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              onClick={() =>
                onApplyCalibration({
                  offsetLat: solveResult.offsetLat,
                  offsetLng: solveResult.offsetLng,
                  scaleLat: solveResult.scaleLat,
                  scaleLng: solveResult.scaleLng,
                })
              }
              className="w-full bg-cyan-600 hover:bg-cyan-500 text-white font-semibold py-1.5 px-2 rounded text-xs flex items-center justify-center gap-1.5 shadow-sm transition-colors"
            >
              <Zap size={13} /> ใช้ค่า Offset & Scale
            </button>
            <button
              onClick={() => onApplyCrop(solveResult.suggestedCrop)}
              className="w-full bg-amber-600/80 hover:bg-amber-600 text-white font-semibold py-1.5 px-2 rounded text-xs flex items-center justify-center gap-1.5 shadow-sm transition-colors"
              title={`ปรับ Crop เป็น: X=${solveResult.suggestedCrop.x}, Y=${solveResult.suggestedCrop.y}, W=${solveResult.suggestedCrop.width}, H=${solveResult.suggestedCrop.height}`}
            >
              <CropIcon size={13} /> ใช้ค่า Crop ที่คำนวณได้
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
