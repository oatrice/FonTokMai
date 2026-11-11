"use client";

/**
 * Radar Calibration Fine-Tune Admin Page
 * FonMaYang #344 — Web tool to adjust QuadCalibrationOffset per TMD radar station
 *
 * Architecture:
 * - Station select  → load <img> from static_image_url (1 fetch, browser-cached)
 *                   → Canvas overlay draws shifted/scaled rect (pure JS, 0ms no backend)
 * - Slider move     → Canvas redraws instantly (no network call)
 * - Code snippet    → Pure derived value, updates on every slider change
 * - Save button     → POST /api/v1/admin/radar/stations (persist to DB)
 *
 * Calibration pre-population priority (B→A→C):
 *   B: GET /api/v1/admin/radar/stations/{code} — saved DB value
 *   A: KNOWN_CALIBRATION_SEEDS — hardcoded verified values for known stations
 *   C: Default (0, 0, 1, 1) — identity (no calibration)
 */

import React, {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from "react";
import { GlassNavbar } from "@/components/GlassNavbar";
import dynamic from "next/dynamic";
import {
  Sliders,
  Copy,
  Save,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  ChevronDown,
  Map,
  Image as ImageIcon,
  Crop as CropIcon,
  Sparkles,
  MapPin,
  Crosshair,
  Layers,
  Zap,
} from "lucide-react";
import {
  clampCropBounds,
  getCropSliderLimits,
  calcNormalizedCrop,
  generateKotlinSnippet,
} from "./RadarCalibrationMap";
import {
  GcpTiePoint,
  projectGeoJsonToCanvas,
  runCvAutoAlignment,
  getStationRangeRings,
} from "./gcpSolver";
import { GcpTiePointsPanel } from "./GcpTiePointsPanel";
import thailandProvinces from "@/data/thailand_provinces.json";

// Dynamic import — Leaflet uses window, must not run on SSR
const RadarCalibrationMap = dynamic(
  () => import("./RadarCalibrationMap").then((m) => ({ default: m.RadarCalibrationMap })),
  { ssr: false, loading: () => (
    <div className="flex items-center justify-center h-80 text-gray-500 text-sm">
      <RefreshCw suppressHydrationWarning size={14} className="animate-spin mr-2" /> Loading map...
    </div>
  )}
);

// Add leaflet CSS globally (safe to import in client component)
import "leaflet/dist/leaflet.css";


// ─── Types ──────────────────────────────────────────────────────────────────

interface Calibration {
  offset_lat: number;
  offset_lng: number;
  scale_lat: number;
  scale_lng: number;
}

interface StationBbox {
  lat_max: number;
  lng_min: number;
  lat_min: number;
  lng_max: number;
}

interface StationCrop {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Station {
  code: string;
  name: string;
  static_image_url: string;
  loop_page_url?: string;
  loop_gif_url?: string;
  center_lat: number;
  center_lng: number;
  radius_km: number;
  bbox: StationBbox;
  static_crop: StationCrop;
  projection_type: string;
  is_active: boolean;
  calibration: Calibration;
}

// ─── Backend code → Android code mapping (FonMaYang #344 / §4a) ─────────────
// Backend catalog uses short codes; Android uses 240-suffix.
// Source of truth: radar_station_imaging.md §4a

const BACKEND_TO_ANDROID_CODE: Record<string, string> = {
  hyi: "hyi240",
  cri: "cri240",
  tak: "tak240",
  chn: "chn240",
  ryg: "ryg240",
  phs: "phs240",
  srt: "srt240",
  cmp: "cmp240",
};

function toAndroidCode(backendCode: string): string {
  const mapped = BACKEND_TO_ANDROID_CODE[backendCode] ?? backendCode;
  return mapped.replace(/^tmd_/, "").replace(/_radar$/, "").replace(/_/g, "").toLowerCase();
}

// ─── Hardcoded seed calibration for known stations (Priority A) ─────────────
// Source of truth: RadarStationRepository.kt lines 50–55
// Used when DB has no saved calibration yet.

const KNOWN_CALIBRATION_SEEDS: Record<string, Calibration> = {
  kkn240: {
    offset_lat: -0.054,
    offset_lng: -0.226,
    scale_lat: 1.102,
    scale_lng: 1.14,
  },
  hyi: {
    offset_lat: 0.0,
    offset_lng: 0.0,
    scale_lat: 1.097,
    scale_lng: 1.114,
  },
  hyi240: {
    offset_lat: 0.0,
    offset_lng: 0.0,
    scale_lat: 1.097,
    scale_lng: 1.114,
  },
  cmp: {
    offset_lat: 0.0,
    offset_lng: 0.0,
    scale_lat: 1.0,
    scale_lng: 1.031,
  },
  cmp240: {
    offset_lat: 0.0,
    offset_lng: 0.0,
    scale_lat: 1.0,
    scale_lng: 1.031,
  },
  srt: {
    offset_lat: 0.0,
    offset_lng: 0.0,
    scale_lat: 1.078,
    scale_lng: 1.0,
  },
  srt240: {
    offset_lat: 0.0,
    offset_lng: 0.0,
    scale_lat: 1.078,
    scale_lng: 1.0,
  },
  tak: {
    offset_lat: 0.0,
    offset_lng: 0.002,
    scale_lat: 1.0,
    scale_lng: 1.04,
  },
  tak240: {
    offset_lat: 0.0,
    offset_lng: 0.002,
    scale_lat: 1.0,
    scale_lng: 1.04,
  },
};

const KNOWN_CROP_SEEDS: Record<string, StationCrop> = {
  ryg: { x: 72, y: 28, width: 728, height: 728 },
  ryg240: { x: 72, y: 28, width: 728, height: 728 },
  hyi: { x: 36, y: 0, width: 761, height: 787 },
  hyi240: { x: 36, y: 0, width: 761, height: 787 },
  cmp: { x: 31, y: 0, width: 769, height: 787 },
  cmp240: { x: 31, y: 0, width: 769, height: 787 },
  srt: { x: 73, y: 0, width: 727, height: 786 },
  srt240: { x: 73, y: 0, width: 727, height: 786 },
  tak: { x: 68, y: 0, width: 803, height: 797 },
  tak240: { x: 68, y: 0, width: 803, height: 797 },
  ubn: { x: 71, y: 0, width: 795, height: 797 },
  ubn240: { x: 71, y: 0, width: 795, height: 797 },
};

const IDENTITY_CALIBRATION: Calibration = {
  offset_lat: 0.0,
  offset_lng: 0.0,
  scale_lat: 1.0,
  scale_lng: 1.0,
};

// ─── Canvas overlay geometry (Strategy A — pixel-space approximation) ────────

function drawCalibrationOverlay(
  canvas: HTMLCanvasElement,
  imgEl: HTMLImageElement,
  crop: StationCrop,
  origCrop: StationCrop | null,
  bbox: StationBbox,
  cal: Calibration,
  radiusKm: number = 240,
  showNeonProvinces: boolean = true,
  gcpPoints: GcpTiePoint[] = [],
  centerLat: number = 0,
  centerLng: number = 0,
  overlayMode: "rectangle" | "azimuthal" = "rectangle",
  showRangeRings: boolean = true,
  activePointId: string | null = null,
  stationCode?: string
) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  canvas.width = imgEl.naturalWidth || imgEl.width || 800;
  canvas.height = imgEl.naturalHeight || imgEl.height || 800;

  ctx.clearRect(0, 0, canvas.width, canvas.height);

  // 1. Full image frame — amber dashed (matches Tab Map fullFrameBounds)
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = "rgba(245, 158, 11, 0.8)";
  ctx.lineWidth = 1.5;
  ctx.strokeRect(1, 1, canvas.width - 2, canvas.height - 2);

  // "full image" label — top-left corner of canvas
  ctx.setLineDash([]);
  ctx.font = "bold 11px monospace";
  ctx.fillStyle = "rgba(245, 158, 11, 0.9)";
  ctx.fillText(`full image (${canvas.width}x${canvas.height})`, 6, 16);

  // 2. Preset crop rect — gray dashed (if different from active crop)
  if (
    origCrop &&
    (origCrop.x !== crop.x ||
      origCrop.y !== crop.y ||
      origCrop.width !== crop.width ||
      origCrop.height !== crop.height)
  ) {
    ctx.setLineDash([6, 4]);
    ctx.strokeStyle = "rgba(160, 160, 160, 0.6)";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(origCrop.x, origCrop.y, origCrop.width, origCrop.height);

    ctx.setLineDash([]);
    ctx.font = "bold 11px monospace";
    ctx.fillStyle = "rgba(180, 180, 180, 0.75)";
    ctx.fillText("preset crop", origCrop.x + 4, origCrop.y + 13);
  }

  // 3. Active Crop Frame — cyan solid (matches Tab Map crop frame / calBounds 1:1)
  ctx.setLineDash([]);
  ctx.strokeStyle = "rgba(0, 220, 255, 0.9)";
  ctx.lineWidth = 2.5;
  ctx.strokeRect(crop.x, crop.y, crop.width, crop.height);

  // "crop frame" label — top-left corner of crop rect
  ctx.font = "bold 11px monospace";
  ctx.fillStyle = "rgba(0, 220, 255, 0.95)";
  ctx.fillText(`crop frame (${crop.width}×${crop.height})`, crop.x + 4, crop.y + 14);

  // 4. Concentric Radar Range Rings + Center Crosshair
  // Antenna pivot is at the center of the crop frame
  const pivotX = crop.x + crop.width / 2;
  const pivotY = crop.y + crop.height / 2;
  const radiusPx = Math.min(crop.width, crop.height) / 2;

  if (showRangeRings) {
    const rKm = radiusKm || 240;
    const rings = getStationRangeRings(stationCode, rKm);

    rings.forEach(({ dist, ratio, isOuter }) => {
      const r = radiusPx * ratio;
      ctx.setLineDash(isOuter ? [5, 5] : [3, 4]);
      ctx.strokeStyle = isOuter ? "rgba(245, 158, 11, 0.9)" : "rgba(245, 158, 11, 0.65)";
      ctx.lineWidth = isOuter ? 1.6 : 1.1;
      ctx.beginPath();
      ctx.arc(pivotX, pivotY, r, 0, Math.PI * 2);
      ctx.stroke();

      // Distance label at North edge of ring
      ctx.setLineDash([]);
      ctx.font = "bold 9px monospace";
      ctx.fillStyle = "rgba(245, 158, 11, 0.95)";
      ctx.textAlign = "center";
      ctx.fillText(`${dist}km`, pivotX, pivotY - r + 11);
    });

    // 5. Center crosshair (20km arms, matching Android armLengthKm = 20.0)
    const armPx = (radiusPx / rKm) * 20.0;
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = "rgba(245, 158, 11, 0.95)";
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    // N-S
    ctx.moveTo(pivotX, pivotY - armPx);
    ctx.lineTo(pivotX, pivotY + armPx);
    // E-W
    ctx.moveTo(pivotX - armPx, pivotY);
    ctx.lineTo(pivotX + armPx, pivotY);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Center pivot red dot
  ctx.fillStyle = "rgba(239, 68, 68, 0.95)";
  ctx.beginPath();
  ctx.arc(pivotX, pivotY, 3, 0, Math.PI * 2);
  ctx.fill();

  // 6. Optional: Quad Center Shift Indicator (if calibration offset is present)
  const isShifted = cal.offset_lat !== 0 || cal.offset_lng !== 0;
  if (isShifted) {
    const bboxSpanDeg = bbox.lat_max - bbox.lat_min;
    const pxPerDeg = bboxSpanDeg > 0 ? crop.width / bboxSpanDeg : crop.width / 4.32;
    const qCenterX = pivotX + cal.offset_lng * pxPerDeg;
    const qCenterY = pivotY - cal.offset_lat * pxPerDeg;

    // Draw small gold indicator matching Tab Map Quad Center marker
    ctx.strokeStyle = "rgba(234, 179, 8, 0.9)"; // yellow-500
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(qCenterX - 6, qCenterY);
    ctx.lineTo(qCenterX + 6, qCenterY);
    ctx.moveTo(qCenterX, qCenterY - 6);
    ctx.lineTo(qCenterX, qCenterY + 6);
    ctx.stroke();

    ctx.font = "bold 9px monospace";
    ctx.fillStyle = "rgba(234, 179, 8, 0.9)";
    ctx.fillText("cal center", qCenterX + 8, qCenterY + 3);
  }

  // 7. Feature ก: Neon Provincial Boundaries Overlay (GeoJSON)
  if (showNeonProvinces && thailandProvinces?.features) {
    const latPad = 0.5;
    const lngPad = 0.5;

    ctx.save();
    ctx.setLineDash([]);
    ctx.strokeStyle = "rgba(57, 255, 20, 0.85)"; // neon lime green
    ctx.lineWidth = 1.4;
    ctx.shadowColor = "rgba(57, 255, 20, 0.7)";
    ctx.shadowBlur = 3;

    thailandProvinces.features.forEach((feature: any) => {
      const geom = feature.geometry;
      if (!geom) return;

      const renderRing = (ring: number[][]) => {
        let started = false;
        ctx.beginPath();
        ring.forEach(([lng, lat]) => {
          if (
            lat < bbox.lat_min - latPad ||
            lat > bbox.lat_max + latPad ||
            lng < bbox.lng_min - lngPad ||
            lng > bbox.lng_max + lngPad
          ) {
            started = false;
            return;
          }
          const pt = projectGeoJsonToCanvas(
            lat,
            lng,
            bbox,
            centerLat,
            centerLng,
            crop,
            cal,
            overlayMode,
            radiusKm
          );
          if (!started) {
            ctx.moveTo(pt.x, pt.y);
            started = true;
          } else {
            ctx.lineTo(pt.x, pt.y);
          }
        });
        ctx.stroke();
      };

      if (geom.type === "Polygon") {
        geom.coordinates.forEach(renderRing);
      } else if (geom.type === "MultiPolygon") {
        geom.coordinates.forEach((poly: any) => poly.forEach(renderRing));
      }
    });

    ctx.restore();
  }

  // 8. Ground Control Points (GCP) Tie-Points Markers on Image
  if (gcpPoints && gcpPoints.length > 0) {
    gcpPoints.forEach((pt, idx) => {
      if (!pt.enabled) return;
      const color = pt.color || "#00dcff";
      const isActive = pt.id === activePointId;
      ctx.save();
      ctx.setLineDash([]);

      // Active pin highlight halo rings
      if (isActive) {
        ctx.beginPath();
        ctx.arc(pt.imageX, pt.imageY, 14, 0, Math.PI * 2);
        ctx.strokeStyle = "#facc15"; // yellow-400
        ctx.lineWidth = 2.5;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(pt.imageX, pt.imageY, 18, 0, Math.PI * 2);
        ctx.strokeStyle = "rgba(250, 204, 21, 0.4)";
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }

      ctx.strokeStyle = isActive ? "#facc15" : color;
      ctx.fillStyle = isActive ? "#facc15" : color;
      ctx.lineWidth = isActive ? 2.5 : 2;

      // Target reticle
      ctx.beginPath();
      ctx.arc(pt.imageX, pt.imageY, 7, 0, Math.PI * 2);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(pt.imageX - 11, pt.imageY);
      ctx.lineTo(pt.imageX + 11, pt.imageY);
      ctx.moveTo(pt.imageX, pt.imageY - 11);
      ctx.lineTo(pt.imageX, pt.imageY + 11);
      ctx.stroke();

      // Label badge
      ctx.font = "bold 10px monospace";
      const tagText = `#${idx + 1} ${pt.name}${isActive ? " ★" : ""}`;
      const tagW = ctx.measureText(tagText).width;
      ctx.fillStyle = isActive ? "rgba(24, 24, 27, 0.95)" : "rgba(0, 0, 0, 0.75)";
      ctx.fillRect(pt.imageX + 9, pt.imageY - 15, tagW + 8, 15);
      if (isActive) {
        ctx.strokeStyle = "#facc15";
        ctx.lineWidth = 1;
        ctx.strokeRect(pt.imageX + 9, pt.imageY - 15, tagW + 8, 15);
      }
      ctx.fillStyle = isActive ? "#facc15" : color;
      ctx.fillText(tagText, pt.imageX + 13, pt.imageY - 4);

      ctx.restore();
    });
  }
}



// ─── Slider control component ────────────────────────────────────────────────

function SliderControl({
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (v: number) => void;
}) {
  return (
    <div className="space-y-1">
      <div className="flex justify-between text-xs text-gray-400">
        <span>{label}</span>
        <input
          type="number"
          value={value}
          step={step}
          min={min}
          max={max}
          onChange={(e) => onChange(parseFloat(e.target.value) || 0)}
          className="w-20 bg-gray-800 border border-gray-600 rounded px-1 py-0.5 text-right text-white text-xs focus:outline-none focus:border-cyan-500"
        />
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value))}
        className="w-full accent-cyan-400"
      />
    </div>
  );
}

// ─── Main page ───────────────────────────────────────────────────────────────

export default function RadarCalibratePage() {
  const [stations, setStations] = useState<Station[]>([]);
  // Use uniform initial state to prevent Next.js SSR / client hydration mismatch
  const [selectedCode, setSelectedCode] = useState<string>("");
  const [station, setStation] = useState<Station | null>(null);
  const [loadingStations, setLoadingStations] = useState(true);
  const [imageLoaded, setImageLoaded] = useState(false);
  const [imageSrc, setImageSrc] = useState<string>("");
  const [previewMode, setPreviewMode] = useState<"image" | "map">("image");
  // Lifted from RadarCalibrationMap so page.tsx can show mode-specific sliders
  const [overlayMode, setOverlayMode] = useState<"rectangle" | "azimuthal">("rectangle");

  // ── Pixel crop settings (cropX, cropY, cropWidth, cropHeight) ───────────────
  const [imageDimensions, setImageDimensions] = useState<{ width: number; height: number }>({ width: 800, height: 800 });
  const [cropX, setCropX]           = useState<number>(0);
  const [cropY, setCropY]           = useState<number>(0);
  const [cropWidth, setCropWidth]   = useState<number>(800);
  const [cropHeight, setCropHeight] = useState<number>(800);

  const currentCrop = useMemo(() => {
    return clampCropBounds({
      x: cropX,
      y: cropY,
      width: cropWidth,
      height: cropHeight,
    }, imageDimensions.width, imageDimensions.height, 50);
  }, [cropX, cropY, cropWidth, cropHeight, imageDimensions.width, imageDimensions.height]);

  const cropLimits = useMemo(() => {
    return getCropSliderLimits(currentCrop, imageDimensions.width, imageDimensions.height, 50);
  }, [currentCrop, imageDimensions]);

  const handleCropXChange = useCallback((v: number) => {
    const val = Math.round(v);
    const clampedX = Math.max(0, Math.min(imageDimensions.width - currentCrop.width, val));
    setCropX(clampedX);
  }, [currentCrop.width, imageDimensions.width]);

  const handleCropYChange = useCallback((v: number) => {
    const val = Math.round(v);
    const clampedY = Math.max(0, Math.min(imageDimensions.height - currentCrop.height, val));
    setCropY(clampedY);
  }, [currentCrop.height, imageDimensions.height]);

  const handleCropWidthChange = useCallback((v: number) => {
    const val = Math.round(v);
    const clampedW = Math.max(50, Math.min(imageDimensions.width - currentCrop.x, val));
    setCropWidth(clampedW);
  }, [currentCrop.x, imageDimensions.width]);

  const handleCropHeightChange = useCallback((v: number) => {
    const val = Math.round(v);
    const clampedH = Math.max(50, Math.min(imageDimensions.height - currentCrop.y, val));
    setCropHeight(clampedH);
  }, [currentCrop.y, imageDimensions.height]);

  // ── Rectangle overlay calibration (quad_*) ──────────────────────────────────
  const [offsetLat, setOffsetLat] = useState(0.0);
  const [offsetLng, setOffsetLng] = useState(0.0);
  const [scaleLat,  setScaleLat]  = useState(1.0);
  const [scaleLng,  setScaleLng]  = useState(1.0);

  // ── Azimuthal reprojection calibration (az_*) ───────────────────────────────
  // Separate because azimuthal only corrects true antenna position; rect also
  // compensates for rectangular-stretch distortion → values differ.
  const [azOffsetLat, setAzOffsetLat] = useState(0.0);
  const [azOffsetLng, setAzOffsetLng] = useState(0.0);
  const [azScaleLat,  setAzScaleLat]  = useState(1.0);
  const [azScaleLng,  setAzScaleLng]  = useState(1.0);

  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState<"idle" | "ok" | "error">("idle");
  const [copyStatus, setCopyStatus] = useState<"idle" | "ok" | "error">("idle");
  const [copyQuadStatus, setCopyQuadStatus] = useState<"idle" | "ok" | "error">("idle");
  const [copyVisualDiagnosisStatus, setCopyVisualDiagnosisStatus] = useState<"idle" | "ok" | "error">("idle");
  const [copyNormStatus, setCopyNormStatus] = useState<"idle" | "ok" | "error">("idle");
  const [copyCatalogStatus, setCopyCatalogStatus] = useState<"idle" | "ok" | "error">("idle");

  // ── A/B Zero-Drift Simulation State ───────────────────────────────────────
  const [isZeroDriftSimulation, setIsZeroDriftSimulation] = useState(false);
  const savedCalRef = useRef<{
    offsetLat: number;
    offsetLng: number;
    azOffsetLat: number;
    azOffsetLng: number;
  } | null>(null);

  const imgRef = useRef<HTMLImageElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const loupeCanvasRef = useRef<HTMLCanvasElement>(null);
  const [showLoupe, setShowLoupe] = useState(true);

  // ── Feature ก: Neon Province Borders Overlay (GeoJSON) ────────────────────
  const [showNeonProvinces, setShowNeonProvinces] = useState(true);
  const [showRangeRings, setShowRangeRings] = useState(true);

  // ── Feature 1: GCP Tie-Points Pinning & Solver ───────────────────────────
  const [tiePoints, setTiePoints] = useState<GcpTiePoint[]>([]);
  const [activePointId, setActivePointId] = useState<string | null>(null);
  const [pinningMode, setPinningMode] = useState<"none" | "image" | "map">("none");
  const [draggingPinId, setDraggingPinId] = useState<string | null>(null);
  const [isHoveringPin, setIsHoveringPin] = useState(false);

  const activeGcpPoint = useMemo(
    () => tiePoints.find((p) => p.id === activePointId) || null,
    [tiePoints, activePointId]
  );

  // ── Feature ข & ค: Curtain Swipe & Difference XOR Blend ──────────────────
  const [curtainSwipe, setCurtainSwipe] = useState(false);
  const [isXorBlend, setIsXorBlend] = useState(false);

  // ── Feature ง: Computer Vision Auto-Alignment ─────────────────────────────
  const [cvDetecting, setCvDetecting] = useState(false);
  const [cvResult, setCvResult] = useState<{ shiftX: number; shiftY: number; scale: number; confidence: number } | null>(null);

  const getCanvasCoords = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!canvasRef.current) return { x: 0, y: 0 };
    const rect = canvasRef.current.getBoundingClientRect();
    const scaleX = canvasRef.current.width / rect.width;
    const scaleY = canvasRef.current.height / rect.height;
    return {
      x: Math.round((e.clientX - rect.left) * scaleX),
      y: Math.round((e.clientY - rect.top) * scaleY),
    };
  }, []);

  const findNearbyPin = useCallback((x: number, y: number, radius = 18) => {
    return tiePoints.find((pt) => {
      if (!pt.enabled) return false;
      const dx = pt.imageX - x;
      const dy = pt.imageY - y;
      return Math.sqrt(dx * dx + dy * dy) <= radius;
    });
  }, [tiePoints]);

  const handleCanvasMouseDown = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    const { x, y } = getCanvasCoords(e);
    const hitPin = findNearbyPin(x, y, 18);
    if (hitPin) {
      setActivePointId(hitPin.id);
      setDraggingPinId(hitPin.id);
      e.stopPropagation();
      return;
    }
    if (pinningMode === "image" && activePointId) {
      setTiePoints((prev) =>
        prev.map((pt) =>
          pt.id === activePointId ? { ...pt, imageX: x, imageY: y } : pt
        )
      );
    }
  }, [getCanvasCoords, findNearbyPin, pinningMode, activePointId]);

  const handleCanvasMouseMove = useCallback((e: React.MouseEvent<HTMLCanvasElement>) => {
    const { x, y } = getCanvasCoords(e);
    if (draggingPinId) {
      setTiePoints((prev) =>
        prev.map((pt) =>
          pt.id === draggingPinId ? { ...pt, imageX: x, imageY: y } : pt
        )
      );
      return;
    }
    const hitPin = findNearbyPin(x, y, 18);
    setIsHoveringPin(!!hitPin);
  }, [getCanvasCoords, draggingPinId, findNearbyPin]);

  const handleCanvasMouseUp = useCallback(() => {
    if (draggingPinId) {
      setDraggingPinId(null);
    }
  }, [draggingPinId]);

  const handleRunCvAutoAlign = useCallback(async () => {
    setCvDetecting(true);
    setCvResult(null);
    try {
      // 600ms scan delay to yield to browser paint and display scanning visual feedback
      await new Promise((resolve) => setTimeout(resolve, 600));
      const res = runCvAutoAlignment(canvasRef.current, currentCrop);
      setCvResult(res);
    } finally {
      setCvDetecting(false);
    }
  }, [currentCrop]);

  const handleApplyCvAlignment = useCallback(() => {
    if (!cvResult) return;
    const newX = Math.max(0, Math.min(imageDimensions.width - currentCrop.width, currentCrop.x + cvResult.shiftX));
    const newY = Math.max(0, Math.min(imageDimensions.height - currentCrop.height, currentCrop.y + cvResult.shiftY));
    setCropX(newX);
    setCropY(newY);
    setCvResult(null);
  }, [cvResult, currentCrop, imageDimensions.width, imageDimensions.height]);


  // ── Load station list (try DB, fallback presets) ──────────────────────────
  useEffect(() => {
    async function loadStations() {
      setLoadingStations(true);
      try {
        let loaded = false;

        // Priority B: try /stations (DB-backed)
        try {
          const res = await fetch("/api/v1/admin/radar/stations");
          if (res.ok) {
            const data: Station[] = await res.json();
            if (data.length > 0) {
              setStations(data);
              const savedCode = typeof window !== "undefined" ? localStorage.getItem("radar_calibrate_last_station") : null;
              const preferred = (savedCode ? data.find((s) => s.code === savedCode) : null) ?? data.find((s) => s.code === "kkn240") ?? data[0];
              setSelectedCode(preferred.code);
              loaded = true;
            }
          }
        } catch (_) { /* fall through to presets */ }

        if (!loaded) {
          // Fallback: /presets (always-static, no DB dependency)
          const res = await fetch("/api/v1/admin/radar/presets");
          if (res.ok) {
            const data = await res.json();
            const normalized: Station[] = (data as Array<{
              code: string; name: string; static_image_url?: string;
              center_lat?: number; center_lng?: number; radius_km?: number;
              lat_max?: number; lng_min?: number; lat_min?: number; lng_max?: number;
              static_crop_x?: number; static_crop_y?: number;
              static_crop_width?: number; static_crop_height?: number;
              projection_type?: string; is_active?: boolean;
            }>).map((p) => ({
              code: p.code,
              name: p.name,
              static_image_url: p.static_image_url ?? "",
              center_lat: p.center_lat ?? 0,
              center_lng: p.center_lng ?? 0,
              radius_km: p.radius_km ?? 240,
              bbox: {
                lat_max: p.lat_max ?? 0, lng_min: p.lng_min ?? 0,
                lat_min: p.lat_min ?? 0, lng_max: p.lng_max ?? 0,
              },
              static_crop: {
                x: p.static_crop_x ?? 0, y: p.static_crop_y ?? 0,
                width: p.static_crop_width ?? 800, height: p.static_crop_height ?? 800,
              },
              projection_type: p.projection_type ?? "azimuthal",
              is_active: p.is_active ?? true,
              calibration: IDENTITY_CALIBRATION,
            }));
            setStations(normalized);
            const savedCode = typeof window !== "undefined" ? localStorage.getItem("radar_calibrate_last_station") : null;
            const preferred = (savedCode ? normalized.find((s) => s.code === savedCode) : null) ?? normalized.find((s) => s.code === "kkn240") ?? normalized[0];
            if (preferred) setSelectedCode(preferred.code);

          }
        }
      } catch (err) {
        console.error("[Calibrate] Failed to load any station list", err);
      } finally {
        // Bug fix: was missing when /stations returned 200 with data (early return)
        setLoadingStations(false);
      }
    }
    loadStations();
  }, []);

  // Persist selectedCode to localStorage so page refresh preserves selection
  useEffect(() => {
    if (selectedCode && typeof window !== "undefined") {
      try {
        localStorage.setItem("radar_calibrate_last_station", selectedCode);
      } catch (_) {}
    }
  }, [selectedCode]);

  // ── Load single station + calibration (B→A→C priority) ───────────────────
  useEffect(() => {
    if (!selectedCode) return;
    setImageLoaded(false);

    async function loadStation() {
      // Priority B: try DB
      try {
        const res = await fetch(`/api/v1/admin/radar/stations/${selectedCode}`);
        if (res.ok) {
          const s = await res.json() as Station & { az_calibration?: Calibration };
          setStation(s as Station);
          if (s.static_crop) {
            const isZeroCrop = s.static_crop.x === 0 && s.static_crop.y === 0 && s.static_crop.width === 800 && s.static_crop.height === 800;
            const cropSeed = KNOWN_CROP_SEEDS[selectedCode];
            const effCrop = isZeroCrop && cropSeed ? cropSeed : s.static_crop;
            setCropX(effCrop.x ?? 0);
            setCropY(effCrop.y ?? 0);
            setCropWidth(effCrop.width ?? 800);
            setCropHeight(effCrop.height ?? 800);
          }
          // Rect calibration — seed if DB is identity
          const cal = s.calibration;
          const isIdentity = cal.offset_lat === 0 && cal.offset_lng === 0 && cal.scale_lat === 1 && cal.scale_lng === 1;
          const seed = KNOWN_CALIBRATION_SEEDS[selectedCode];
          const effective = isIdentity && seed ? seed : cal;
          setOffsetLat(effective.offset_lat);
          setOffsetLng(effective.offset_lng);
          setScaleLat(effective.scale_lat);
          setScaleLng(effective.scale_lng);
          // Az calibration — load from DB (no seed; starts at identity)
          const azCal = s.az_calibration;
          if (azCal) {
            setAzOffsetLat(azCal.offset_lat);
            setAzOffsetLng(azCal.offset_lng);
            setAzScaleLat(azCal.scale_lat);
            setAzScaleLng(azCal.scale_lng);
          }
          return;
        }
      } catch (_) { /* fall through */ }

      // Priority A: seed from known constants
      const fromList = stations.find((st) => st.code === selectedCode) ?? null;
      setStation(fromList);
      if (fromList?.static_crop) {
        const isZeroCrop = fromList.static_crop.x === 0 && fromList.static_crop.y === 0 && fromList.static_crop.width === 800 && fromList.static_crop.height === 800;
        const cropSeed = KNOWN_CROP_SEEDS[selectedCode];
        const effCrop = isZeroCrop && cropSeed ? cropSeed : fromList.static_crop;
        setCropX(effCrop.x ?? 0);
        setCropY(effCrop.y ?? 0);
        setCropWidth(effCrop.width ?? 800);
        setCropHeight(effCrop.height ?? 800);
      } else {
        const cropSeed = KNOWN_CROP_SEEDS[selectedCode];
        if (cropSeed) {
          setCropX(cropSeed.x);
          setCropY(cropSeed.y);
          setCropWidth(cropSeed.width);
          setCropHeight(cropSeed.height);
        }
      }
      const seed = KNOWN_CALIBRATION_SEEDS[selectedCode];
      if (seed) {
        setOffsetLat(seed.offset_lat);
        setOffsetLng(seed.offset_lng);
        setScaleLat(seed.scale_lat);
        setScaleLng(seed.scale_lng);
      } else {
        // Priority C: identity defaults
        setOffsetLat(0); setOffsetLng(0); setScaleLat(1); setScaleLng(1);
      }
      // Az always starts at identity when loaded from seed/fallback
      setAzOffsetLat(0); setAzOffsetLng(0); setAzScaleLat(1); setAzScaleLng(1);
    }

    loadStation();
  }, [selectedCode, stations]);

  // ── Auto-load & Auto-save GCP Tie-Points to LocalStorage per Station ──────────
  const loadedTiePointsStationRef = useRef<string | null>(null);

  useEffect(() => {
    if (!selectedCode) return;
    try {
      const raw = typeof window !== "undefined" ? localStorage.getItem(`gcp_tie_points_${selectedCode}`) : null;
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setTiePoints(parsed);
          setActivePointId(parsed[0]?.id ?? null);
          loadedTiePointsStationRef.current = selectedCode;
          return;
        }
      }
      setTiePoints([]);
      setActivePointId(null);
    } catch (e) {
      console.warn("Failed to load tiePoints from localStorage", e);
      setTiePoints([]);
      setActivePointId(null);
    }
    loadedTiePointsStationRef.current = selectedCode;
  }, [selectedCode]);

  useEffect(() => {
    if (!selectedCode || loadedTiePointsStationRef.current !== selectedCode) return;
    try {
      if (typeof window !== "undefined") {
        if (tiePoints.length > 0) {
          localStorage.setItem(`gcp_tie_points_${selectedCode}`, JSON.stringify(tiePoints));
        } else {
          localStorage.removeItem(`gcp_tie_points_${selectedCode}`);
        }
      }
    } catch (e) {
      console.warn("Failed to auto-save tiePoints to localStorage", e);
    }
  }, [tiePoints, selectedCode]);

  useEffect(() => {
    if (!station) return;
    setImageSrc(`/api/v1/admin/radar/proxy-image/${station.code}`);
  }, [station?.code]);

  useEffect(() => {
    if (imgRef.current && imgRef.current.complete && imgRef.current.naturalWidth > 0) {
      const nw = imgRef.current.naturalWidth;
      const nh = imgRef.current.naturalHeight;
      setImageDimensions((prev) => {
        if (prev.width === nw && prev.height === nh) return prev;
        return { width: nw, height: nh };
      });
      setImageLoaded(true);
    }
  }, [imageSrc]);


  // ── Canvas redraw on calibration or crop change ───────────────────────────
  const redrawCanvas = useCallback(() => {
    if (!station || !canvasRef.current || !imgRef.current || !imageLoaded) return;
    drawCalibrationOverlay(
      canvasRef.current,
      imgRef.current,
      currentCrop,
      station.static_crop ?? null,
      station.bbox,
      overlayMode === "azimuthal"
        ? { offset_lat: azOffsetLat, offset_lng: azOffsetLng, scale_lat: azScaleLat, scale_lng: azScaleLng }
        : { offset_lat: offsetLat, offset_lng: offsetLng, scale_lat: scaleLat, scale_lng: scaleLng },
      station.radius_km ?? 240,
      showNeonProvinces,
      tiePoints,
      station.center_lat,
      station.center_lng,
      overlayMode,
      showRangeRings,
      activePointId,
      station.code
    );
  }, [
    station,
    currentCrop,
    offsetLat,
    offsetLng,
    scaleLat,
    scaleLng,
    azOffsetLat,
    azOffsetLng,
    azScaleLat,
    azScaleLng,
    imageLoaded,
    showNeonProvinces,
    tiePoints,
    overlayMode,
    showRangeRings,
    activePointId,
  ]);


  useEffect(() => { redrawCanvas(); }, [redrawCanvas]);

  // ── Loupe Canvas redraw for active GCP point (4x Pixel Zoom) ──────────────
  useEffect(() => {
    if (!loupeCanvasRef.current || !imgRef.current || !activeGcpPoint || !imageLoaded) return;
    const canvas = loupeCanvasRef.current;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    const srcSize = 32; // 32x32 window
    const srcX = Math.round(activeGcpPoint.imageX - srcSize / 2);
    const srcY = Math.round(activeGcpPoint.imageY - srcSize / 2);

    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    try {
      ctx.drawImage(imgRef.current, srcX, srcY, srcSize, srcSize, 0, 0, canvas.width, canvas.height);
    } catch (_) {}

    const mid = canvas.width / 2;
    const step = canvas.width / srcSize; // 4px per pixel

    // Pixel grid lines
    ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
    ctx.lineWidth = 1;
    for (let i = 0; i <= canvas.width; i += step) {
      ctx.beginPath();
      ctx.moveTo(i, 0); ctx.lineTo(i, canvas.height);
      ctx.moveTo(0, i); ctx.lineTo(canvas.width, i);
      ctx.stroke();
    }

    // Yellow Crosshair with center gap
    ctx.strokeStyle = "#facc15";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(mid, 0); ctx.lineTo(mid, mid - 7);
    ctx.moveTo(mid, mid + 7); ctx.lineTo(mid, canvas.height);
    ctx.moveTo(0, mid); ctx.lineTo(mid - 7, mid);
    ctx.moveTo(mid + 7, mid); ctx.lineTo(canvas.width, mid);
    ctx.stroke();

    // Red Center Target Box (represents the 1x1 pixel)
    const halfStep = step / 2;
    ctx.strokeStyle = "#ef4444";
    ctx.lineWidth = 1.5;
    ctx.strokeRect(mid - halfStep, mid - halfStep, step, step);
  }, [activeGcpPoint?.imageX, activeGcpPoint?.imageY, imageLoaded, previewMode, showLoupe]);

  // ── Derived: Normalized Crop (0.0..1.0) ──────────────────────────────────
  const normalizedCrop = useMemo(() => {
    const cW = imageDimensions.width || 800;
    const cH = imageDimensions.height || 800;
    return calcNormalizedCrop(currentCrop, cW, cH, station?.code || "");
  }, [currentCrop, imageDimensions.width, imageDimensions.height, station?.code]);

  // ── Derived: Kotlin snippet ───────────────────────────────────────────────
  const kotlinSnippet = station
    ? generateKotlinSnippet(
        station,
        { offset_lat: offsetLat, offset_lng: offsetLng, scale_lat: scaleLat, scale_lng: scaleLng },
        { offset_lat: azOffsetLat, offset_lng: azOffsetLng, scale_lat: azScaleLat, scale_lng: azScaleLng },
        currentCrop,
        imageDimensions.width,
        imageDimensions.height
      )
    : "";

  // ── Derived: MapLibre Quad & Android Logcat String ─────────────────────────
  const quadComparison = useMemo(() => {
    if (!station) return null;
    const bbox = station.bbox;
    const bboxCenterLat = (bbox.lat_max + bbox.lat_min) / 2;
    const bboxCenterLng = (bbox.lng_max + bbox.lng_min) / 2;
    const hasSiteCenter = station.center_lat !== 0 || station.center_lng !== 0;
    const pivotLat = hasSiteCenter ? station.center_lat : bboxCenterLat;
    const pivotLng = hasSiteCenter ? station.center_lng : bboxCenterLng;

    const height = (bbox.lat_max - bbox.lat_min) * scaleLat;
    const width = (bbox.lng_max - bbox.lng_min) * scaleLng;

    const latMax = pivotLat + height / 2 + offsetLat;
    const latMin = pivotLat - height / 2 + offsetLat;
    const lngMax = pivotLng + width / 2 + offsetLng;
    const lngMin = pivotLng - width / 2 + offsetLng;

    const tl = { lat: latMax, lng: lngMin };
    const tr = { lat: latMax, lng: lngMax };
    const br = { lat: latMin, lng: lngMax };
    const bl = { lat: latMin, lng: lngMin };

    // Full Frame Bounds (infer from currentCrop in raw image dimensions)
    const crop = currentCrop;
    const fullW = imageDimensions.width || 800;
    const fullH = imageDimensions.height || 800;
    let fullLatMin = latMin;
    let fullLatMax = latMax;
    let fullLngMin = lngMin;
    let fullLngMax = lngMax;

    if (crop && crop.width > 0 && crop.height > 0) {
      const degPerPxLat = (latMax - latMin) / crop.height;
      const degPerPxLng = (lngMax - lngMin) / crop.width;
      fullLatMax = latMax + crop.y * degPerPxLat;
      fullLatMin = fullLatMax - fullH * degPerPxLat;
      fullLngMin = lngMin - crop.x * degPerPxLng;
      fullLngMax = fullLngMin + fullW * degPerPxLng;
    }

    const fullTl = { lat: fullLatMax, lng: fullLngMin };
    const fullTr = { lat: fullLatMax, lng: fullLngMax };
    const fullBr = { lat: fullLatMin, lng: fullLngMax };
    const fullBl = { lat: fullLatMin, lng: fullLngMin };

    const fmt = (n: number) => n.toFixed(4);
    const androidCode = toAndroidCode(station.code);
    const logString = `[RADAR_QUAD_APPLIED] Station: ${station.name} (${androidCode}) | TL=(${fmt(tl.lat)}, ${fmt(tl.lng)}) TR=(${fmt(tr.lat)}, ${fmt(tr.lng)}) BR=(${fmt(br.lat)}, ${fmt(br.lng)}) BL=(${fmt(bl.lat)}, ${fmt(bl.lng)}) | Bounds: [latMin=${fmt(latMin)}, lngMin=${fmt(lngMin)}, latMax=${fmt(latMax)}, lngMax=${fmt(lngMax)}] | Full Bounds: [latMin=${fmt(fullLatMin)}, lngMin=${fmt(fullLngMin)}, latMax=${fmt(fullLatMax)}, lngMax=${fmt(fullLngMax)}] | Cal: offset=(${fmt(offsetLat)}, ${fmt(offsetLng)}), scale=(${fmt(scaleLat)}, ${fmt(scaleLng)})`;

    // Haversine calculation for drift and dimensions
    const haversineDistanceKm = (lat1: number, lon1: number, lat2: number, lon2: number) => {
      const R = 6371.0;
      const dLat = ((lat2 - lat1) * Math.PI) / 180;
      const dLon = ((lon2 - lon1) * Math.PI) / 180;
      const a =
        Math.sin(dLat / 2) * Math.sin(dLat / 2) +
        Math.cos((lat1 * Math.PI) / 180) *
          Math.cos((lat2 * Math.PI) / 180) *
          Math.sin(dLon / 2) *
          Math.sin(dLon / 2);
      const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
      return R * c;
    };

    const siteLat = station.center_lat;
    const siteLng = station.center_lng;
    const quadCenterLat = (latMax + latMin) / 2;
    const quadCenterLng = (lngMax + lngMin) / 2;
    const driftLat = quadCenterLat - siteLat;
    const driftLng = quadCenterLng - siteLng;
    const driftDistKm = haversineDistanceKm(siteLat, siteLng, quadCenterLat, quadCenterLng);

    const heightDeg = latMax - latMin;
    const widthDeg = lngMax - lngMin;
    const heightKm = haversineDistanceKm(latMin, quadCenterLng, latMax, quadCenterLng);
    const widthKm = haversineDistanceKm(quadCenterLat, lngMin, quadCenterLat, lngMax);

    const fullHeightKm = haversineDistanceKm(fullLatMin, quadCenterLng, fullLatMax, quadCenterLng);
    const fullWidthKm = haversineDistanceKm(quadCenterLat, fullLngMin, quadCenterLat, fullLngMax);

    const isAligned = driftDistKm <= 0.5;
    const statusStr = isAligned
      ? `ALIGNED (Drift: ${driftDistKm.toFixed(3)} km <= 0.5 km)`
      : `⚠️ MISALIGNED (Drift: ${driftDistKm.toFixed(3)} km > 0.5 km)`;

    const sign = (n: number) => (n >= 0 ? `+${n.toFixed(4)}` : n.toFixed(4));

    const visualDiagnosisLog = [
      `[RADAR_VISUAL_DIAGNOSIS] Station: ${station.name} (${androidCode})`,
      `  TL: (${fmt(tl.lat)}, ${fmt(tl.lng)}) ──────────────── TR: (${fmt(tr.lat)}, ${fmt(tr.lng)})`,
      `  │                                                  │  Crop Height: ${fmt(heightDeg)}° (${heightKm.toFixed(1)} km)`,
      `  │           ● Station Site : (${fmt(siteLat)}, ${fmt(siteLng)})   │  Crop Width : ${fmt(widthDeg)}° (${widthKm.toFixed(1)} km)`,
      `  │           + Quad Center  : (${fmt(quadCenterLat)}, ${fmt(quadCenterLng)})   │`,
      `  │           Δ Drift Offset : lat=${sign(driftLat)}°, lng=${sign(driftLng)}° (${driftDistKm.toFixed(3)} km)`,
      `  BL: (${fmt(bl.lat)}, ${fmt(bl.lng)}) ──────────────── BR: (${fmt(br.lat)}, ${fmt(br.lng)})`,
      `  Crop Bounds: [latMin=${fmt(latMin)}, lngMin=${fmt(lngMin)}, latMax=${fmt(latMax)}, lngMax=${fmt(lngMax)}] | Cal: offset=(${fmt(offsetLat)}, ${fmt(offsetLng)}), scale=(${fmt(scaleLat)}, ${fmt(scaleLng)})`,
      `  Full Bounds: [latMin=${fmt(fullLatMin)}, lngMin=${fmt(fullLngMin)}, latMax=${fmt(fullLatMax)}, lngMax=${fmt(fullLngMax)}] (${fullWidthKm.toFixed(1)} x ${fullHeightKm.toFixed(1)} km)`,
      `  Status: ${statusStr}`,
    ].join("\n");

    return {
      latMin,
      latMax,
      lngMin,
      lngMax,
      tl,
      tr,
      br,
      bl,
      fullLatMin,
      fullLatMax,
      fullLngMin,
      fullLngMax,
      fullTl,
      fullTr,
      fullBr,
      fullBl,
      logString,
      visualDiagnosisLog,
      driftDistKm,
      isAligned,
    };
  }, [station, scaleLat, scaleLng, offsetLat, offsetLng]);

  useEffect(() => {
    if (quadComparison?.visualDiagnosisLog) {
      console.log(quadComparison.visualDiagnosisLog);
    }
  }, [quadComparison?.visualDiagnosisLog]);

  async function handleCopyQuad() {
    if (!quadComparison) return;
    try {
      await navigator.clipboard.writeText(quadComparison.logString);
      setCopyQuadStatus("ok");
    } catch (_) {
      setCopyQuadStatus("error");
    } finally {
      setTimeout(() => setCopyQuadStatus("idle"), 2500);
    }
  }

  async function handleCopyVisualDiagnosis() {
    if (!quadComparison) return;
    try {
      await navigator.clipboard.writeText(quadComparison.visualDiagnosisLog);
      setCopyVisualDiagnosisStatus("ok");
    } catch (_) {
      setCopyVisualDiagnosisStatus("error");
    } finally {
      setTimeout(() => setCopyVisualDiagnosisStatus("idle"), 2500);
    }
  }

  // ── Save calibration to DB ────────────────────────────────────────────────
  async function handleSave() {
    if (!station) return;
    setSaving(true);
    setSaveStatus("idle");
    try {
      const body = {
        code: station.code,
        name: station.name,
        static_image_url: station.static_image_url,
        loop_page_url: station.loop_page_url ?? "",
        loop_gif_url: station.loop_gif_url ?? "",
        center_lat: station.center_lat,
        center_lng: station.center_lng,
        radius_km: station.radius_km,
        lat_max: station.bbox.lat_max,
        lng_min: station.bbox.lng_min,
        lat_min: station.bbox.lat_min,
        lng_max: station.bbox.lng_max,
        static_crop_x: currentCrop.x,
        static_crop_y: currentCrop.y,
        static_crop_width: currentCrop.width,
        static_crop_height: currentCrop.height,
        projection_type: station.projection_type,
        // Rectangle overlay calibration
        quad_offset_lat: offsetLat,
        quad_offset_lng: offsetLng,
        quad_scale_lat:  scaleLat,
        quad_scale_lng:  scaleLng,
        // Azimuthal reprojection calibration
        az_offset_lat: azOffsetLat,
        az_offset_lng: azOffsetLng,
        az_scale_lat:  azScaleLat,
        az_scale_lng:  azScaleLng,

      };
      const res = await fetch("/api/v1/admin/radar/stations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      setSaveStatus(res.ok ? "ok" : "error");
      if (res.ok) {
        setStation((prev) => (prev ? { ...prev, static_crop: currentCrop } : null));
        if (typeof window !== "undefined" && station?.code && tiePoints.length > 0) {
          try {
            localStorage.setItem(`gcp_tie_points_${station.code}`, JSON.stringify(tiePoints));
          } catch (_) {}
        }
      }
    } catch (_) {
      setSaveStatus("error");
    } finally {
      setSaving(false);
      setTimeout(() => setSaveStatus("idle"), 3000);
    }
  }

  // ── Copy snippet to clipboard ─────────────────────────────────────────────
  async function handleCopy() {
    if (!kotlinSnippet) return;
    try {
      await navigator.clipboard.writeText(kotlinSnippet);
      setCopyStatus("ok");
    } catch (_) {
      setCopyStatus("error");
    } finally {
      setTimeout(() => setCopyStatus("idle"), 2500);
    }
  }

  // ── Copy Normalized Rect to clipboard ──────────────────────────────────────
  async function handleCopyNorm() {
    if (!normalizedCrop) return;
    try {
      await navigator.clipboard.writeText(normalizedCrop.formatted);
      setCopyNormStatus("ok");
    } catch (_) {
      setCopyNormStatus("error");
    } finally {
      setTimeout(() => setCopyNormStatus("idle"), 2500);
    }
  }

  // ── Copy Catalog Entry to clipboard ───────────────────────────────────────
  async function handleCopyCatalog() {
    if (!normalizedCrop) return;
    try {
      await navigator.clipboard.writeText(normalizedCrop.catalogEntry);
      setCopyCatalogStatus("ok");
    } catch (_) {
      setCopyCatalogStatus("error");
    } finally {
      setTimeout(() => setCopyCatalogStatus("idle"), 2500);
    }
  }

  // ── A/B Zero-Drift Simulation Toggle ──────────────────────────────────────
  function handleToggleZeroDriftSimulation() {
    if (isZeroDriftSimulation) {
      if (savedCalRef.current) {
        setOffsetLat(savedCalRef.current.offsetLat);
        setOffsetLng(savedCalRef.current.offsetLng);
        setAzOffsetLat(savedCalRef.current.azOffsetLat);
        setAzOffsetLng(savedCalRef.current.azOffsetLng);
      }
      setIsZeroDriftSimulation(false);
    } else {
      savedCalRef.current = { offsetLat, offsetLng, azOffsetLat, azOffsetLng };
      if (overlayMode === "azimuthal") {
        setAzOffsetLat(0.0);
        setAzOffsetLng(0.0);
      } else {
        setOffsetLat(0.0);
        setOffsetLng(0.0);
      }
      setIsZeroDriftSimulation(true);
    }
  }

  // ── Reset to seed / identity ──────────────────────────────────────────────
  function handleReset() {
    if (isZeroDriftSimulation) {
      setIsZeroDriftSimulation(false);
      savedCalRef.current = null;
    }
    const seed = KNOWN_CALIBRATION_SEEDS[selectedCode] ?? IDENTITY_CALIBRATION;
    setOffsetLat(seed.offset_lat);
    setOffsetLng(seed.offset_lng);
    setScaleLat(seed.scale_lat);
    setScaleLng(seed.scale_lng);
  }

  // ── Reset crop settings to preset or initial ──────────────────────────────
  function handleResetCrop() {
    const seed = KNOWN_CROP_SEEDS[selectedCode];
    if (seed) {
      setCropX(seed.x);
      setCropY(seed.y);
      setCropWidth(seed.width);
      setCropHeight(seed.height);
      return;
    }
    const preset = stations.find((st) => st.code === selectedCode);
    const orig = preset?.static_crop ?? station?.static_crop;
    if (orig) {
      setCropX(orig.x);
      setCropY(orig.y);
      setCropWidth(orig.width);
      setCropHeight(orig.height);
    } else {
      setCropX(0);
      setCropY(0);
      setCropWidth(imageDimensions.width || 800);
      setCropHeight(imageDimensions.height || 800);
    }
  }

  // ─── Render ───────────────────────────────────────────────────────────────

  const androidCode = station ? toAndroidCode(station.code) : "";
  const isIdentity = offsetLat === 0 && offsetLng === 0 && scaleLat === 1 && scaleLng === 1;

  return (
    <div className="min-h-screen bg-gray-950 text-white">
      <GlassNavbar />
      <div className="max-w-7xl mx-auto px-4 py-8 space-y-6">

        {/* Header */}
        <div className="flex items-center gap-3">
          <Sliders suppressHydrationWarning className="text-cyan-400" size={24} />
          <div>
            <h1 className="text-2xl font-bold">Radar Calibration Fine-Tune</h1>
            <p className="text-gray-400 text-sm">
              Adjust <code className="text-cyan-300">QuadCalibrationOffset</code> per station → export Kotlin snippet for Android
            </p>
          </div>
        </div>

        {/* Station selector */}
        <div className="bg-gray-900 rounded-xl border border-gray-700 p-4">
          <label className="block text-sm text-gray-400 mb-2">Radar Station</label>
          {loadingStations ? (
            <div className="flex items-center gap-2 text-gray-500 text-sm">
              <RefreshCw suppressHydrationWarning size={14} className="animate-spin" /> Loading stations...
            </div>
          ) : (
            <div className="relative">
              <select
                value={selectedCode}
                onChange={(e) => setSelectedCode(e.target.value)}
                className="w-full bg-gray-800 border border-gray-600 rounded-lg px-3 py-2 text-white appearance-none focus:outline-none focus:border-cyan-500 pr-8"
              >
                {stations.map((s) => (
                  <option key={s.code} value={s.code}>
                    {toAndroidCode(s.code)} — {s.name}
                  </option>
                ))}
              </select>
              <ChevronDown suppressHydrationWarning className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" size={16} />
            </div>
          )}
          {station && (
            <p className="mt-1 text-xs text-gray-500">
              Android code: <code className="text-cyan-400">{androidCode}</code>
              {" · "}{station.center_lat.toFixed(4)}, {station.center_lng.toFixed(4)}
              {" · "}{station.radius_km} km
            </p>
          )}
        </div>

        {/* Main layout: preview + controls */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">

          {/* Preview panel */}
          <div className="bg-gray-900 rounded-xl border border-gray-700 p-4 space-y-3">
            {/* Tab header */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-800 pb-2.5">
              {/* Left: Tab Switcher (Image / Map) — Guaranteed never squished or blocked */}
              <div className="flex rounded-lg border border-gray-700 bg-gray-950 p-0.5 text-xs shrink-0 z-10 shadow-sm">
                <button
                  type="button"
                  onClick={() => setPreviewMode("image")}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium transition-all ${
                    previewMode === "image"
                      ? "bg-cyan-600 text-white shadow"
                      : "text-gray-400 hover:text-gray-200"
                  }`}
                >
                  <ImageIcon suppressHydrationWarning size={13} /> Image
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewMode("map")}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md font-medium transition-all ${
                    previewMode === "map"
                      ? "bg-cyan-600 text-white shadow"
                      : "text-gray-400 hover:text-gray-200"
                  }`}
                >
                  <Map suppressHydrationWarning size={13} /> Map
                </button>
              </div>

              {/* Right: Mode-Specific Tools (with flex-wrap so they never collide) */}
              <div className="flex flex-wrap items-center justify-end gap-1.5 text-xs">
                {previewMode === "image" ? (
                  <>
                    {/* Feature ก: Neon Borders Toggle */}
                    <button
                      type="button"
                      onClick={() => setShowNeonProvinces(!showNeonProvinces)}
                      className={`flex items-center gap-1.5 px-2.5 py-1 rounded border text-xs transition-colors ${
                        showNeonProvinces
                          ? "bg-emerald-950/80 text-emerald-300 border-emerald-600/80 shadow-sm"
                          : "bg-gray-800 text-gray-500 border-gray-700 hover:text-gray-300"
                      }`}
                      title="เปิด/ปิด เส้นขอบจังหวัดสีเขียวนีออน (GeoJSON) บนภาพเรดาร์"
                    >
                      <span className={`w-2 h-2 rounded-full inline-block ${showNeonProvinces ? "bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.8)]" : "bg-gray-600"}`} />
                      <span>Neon Borders</span>
                    </button>

                    {/* Concentric Range Rings Toggle */}
                    <button
                      type="button"
                      onClick={() => setShowRangeRings(!showRangeRings)}
                      className={`flex items-center gap-1.5 px-2.5 py-1 rounded border text-xs transition-colors ${
                        showRangeRings
                          ? "bg-amber-950/80 text-amber-300 border-amber-600/80 shadow-sm"
                          : "bg-gray-800 text-gray-500 border-gray-700 hover:text-gray-300"
                      }`}
                      title="เปิด/ปิด วงกลมระยะเรดาร์ 4 ระดับ (60, 120, 180, 240 km) และ Center Crosshair"
                    >
                      <span className={`w-2 h-2 rounded-full inline-block ${showRangeRings ? "bg-amber-400 shadow-[0_0_6px_rgba(245,158,11,0.8)]" : "bg-gray-600"}`} />
                      <span>🎯 Rings</span>
                    </button>

                    {/* Pixel Magnifier Loupe Toggle */}
                    <button
                      type="button"
                      onClick={() => setShowLoupe(!showLoupe)}
                      className={`flex items-center gap-1.5 px-2.5 py-1 rounded border text-xs transition-colors ${
                        showLoupe
                          ? "bg-cyan-950/80 text-cyan-300 border-cyan-600/80 shadow-sm"
                          : "bg-gray-800 text-gray-500 border-gray-700 hover:text-gray-300"
                      }`}
                      title="เปิด/ปิด แว่นขยายระดับพิกเซล (4x Loupe) เพื่อดูพิกัด X, Y ละเอียดระดับเม็ดสี"
                    >
                      <span className={`w-2 h-2 rounded-full inline-block ${showLoupe ? "bg-cyan-400 shadow-[0_0_6px_rgba(34,211,238,0.8)]" : "bg-gray-600"}`} />
                      <span>🔍 Loupe (4×)</span>
                    </button>

                    {/* Feature ง: CV Auto-Alignment */}
                    <button
                      type="button"
                      onClick={handleRunCvAutoAlign}
                      disabled={cvDetecting || !imageLoaded}
                      className="flex items-center gap-1.5 px-2.5 py-1 rounded border border-cyan-700/60 bg-cyan-950/60 hover:bg-cyan-900/80 text-cyan-300 text-xs transition-colors disabled:opacity-50"
                      title="คำนวณการจัดตำแหน่งอัตโนมัติด้วย Computer Vision"
                    >
                      {cvDetecting ? (
                        <RefreshCw size={12} className="animate-spin text-cyan-400" />
                      ) : (
                        <Sparkles size={12} className="text-cyan-400" />
                      )}
                      <span>{cvDetecting ? "Scanning..." : "CV Auto-Align"}</span>
                    </button>
                  </>
                ) : (
                  <div className="flex items-center gap-2 text-xs text-gray-400">
                    <span className="text-gray-500 text-[11px] font-mono">Leaflet View</span>
                    {/* Concentric Range Rings Toggle on Map */}
                    <button
                      type="button"
                      onClick={() => setShowRangeRings(!showRangeRings)}
                      className={`flex items-center gap-1.5 px-2.5 py-1 rounded border text-xs transition-colors ${
                        showRangeRings
                          ? "bg-amber-950/80 text-amber-300 border-amber-600/80 shadow-sm"
                          : "bg-gray-800 text-gray-500 border-gray-700 hover:text-gray-300"
                      }`}
                      title="เปิด/ปิด วงกลมระยะเรดาร์ 4 ระดับ (60, 120, 180, 240 km)"
                    >
                      <span className={`w-2 h-2 rounded-full inline-block ${showRangeRings ? "bg-amber-400 shadow-[0_0_6px_rgba(245,158,11,0.8)]" : "bg-gray-600"}`} />
                      <span>🎯 Rings</span>
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* Feature ง: CV Auto-Alignment Recommendation Banner */}
            {cvResult && (
              <div
                className={`rounded-lg p-2.5 flex items-center justify-between text-xs shadow-md border ${
                  cvResult.shiftX === 0 && cvResult.shiftY === 0
                    ? "bg-emerald-950/90 border-emerald-500 text-emerald-200"
                    : "bg-cyan-950/90 border-cyan-500 text-cyan-200"
                }`}
              >
                <div className="flex items-center gap-2">
                  <Sparkles
                    size={14}
                    className={
                      cvResult.shiftX === 0 && cvResult.shiftY === 0
                        ? "text-emerald-400"
                        : "text-cyan-400 animate-pulse shrink-0"
                    }
                  />
                  {cvResult.shiftX === 0 && cvResult.shiftY === 0 ? (
                    <span>
                      <b>CV Result:</b> จุดศูนย์กลางของ Crop ตรงกับ Radar Dial สมบูรณ์แบบแล้ว (Aligned 100% | Offset 0px, 0px)
                    </span>
                  ) : (
                    <span>
                      <b>CV Alignment:</b> แนะนำปรับ Crop X: {cvResult.shiftX >= 0 ? "+" : ""}{cvResult.shiftX}px, Y: {cvResult.shiftY >= 0 ? "+" : ""}{cvResult.shiftY}px (ความมั่นใจ {cvResult.confidence}%)
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {cvResult.shiftX !== 0 || cvResult.shiftY !== 0 ? (
                    <button
                      onClick={handleApplyCvAlignment}
                      className="bg-cyan-600 hover:bg-cyan-500 text-white font-semibold px-2.5 py-1 rounded text-xs shadow transition-colors"
                    >
                      ใช้ค่านี้
                    </button>
                  ) : null}
                  <button
                    onClick={() => setCvResult(null)}
                    className="text-gray-400 hover:text-gray-200 text-xs px-1.5 py-1"
                  >
                    ปิด
                  </button>
                </div>
              </div>
            )}

            {/* Image mode */}
            {previewMode === "image" && (
              <div className="relative bg-black rounded-lg overflow-hidden" style={{ minHeight: 320 }}>
                {station ? (
                  <>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      ref={imgRef}
                      src={imageSrc || `/api/v1/admin/radar/proxy-image/${station.code}`}
                      alt={station.name}
                      onLoad={(e) => {
                        const img = e.currentTarget;
                        if (img.naturalWidth > 0) {
                          setImageDimensions((prev) => {
                            if (prev.width === img.naturalWidth && prev.height === img.naturalHeight) return prev;
                            return { width: img.naturalWidth, height: img.naturalHeight };
                          });
                        }
                        setImageLoaded(true);
                      }}
                      onError={() => {
                        if (station.static_image_url && imageSrc !== station.static_image_url) {
                          setImageSrc(station.static_image_url);
                        } else {
                          setImageLoaded(true);
                        }
                      }}
                      className="block w-full h-auto"
                    />
                    <canvas
                      ref={canvasRef}
                      onMouseDown={handleCanvasMouseDown}
                      onMouseMove={handleCanvasMouseMove}
                      onMouseUp={handleCanvasMouseUp}
                      onMouseLeave={handleCanvasMouseUp}
                      className={`absolute top-0 left-0 w-full h-full pointer-events-auto ${
                        draggingPinId
                          ? "cursor-grabbing"
                          : isHoveringPin
                          ? "cursor-grab"
                          : pinningMode === "image"
                          ? "cursor-crosshair ring-2 ring-cyan-500/50"
                          : "cursor-default"
                      }`}
                    />
                    {!imageLoaded && (
                      <div className="absolute inset-0 flex items-center justify-center text-gray-500 text-sm">
                        <RefreshCw suppressHydrationWarning size={16} className="animate-spin mr-2" /> Loading image...
                      </div>
                    )}

                    {/* CV Scanning Laser Animation */}
                    {cvDetecting && (
                      <div className="absolute inset-0 pointer-events-none z-20 flex flex-col justify-center items-center bg-cyan-950/20 backdrop-blur-[1px]">
                        <div className="w-full h-1 bg-gradient-to-r from-transparent via-cyan-400 to-transparent shadow-[0_0_15px_#22d3ee] animate-pulse" />
                        <div className="mt-4 bg-gray-900/90 text-cyan-300 border border-cyan-500/60 rounded px-3 py-1.5 text-xs font-mono flex items-center gap-2 shadow-lg">
                          <RefreshCw size={13} className="animate-spin text-cyan-400" />
                          <span>Scanning Dial & Concentric Rings...</span>
                        </div>
                      </div>
                    )}

                    {/* Pixel Magnifier Loupe (4x Zoom) for Active Pin */}
                    {activeGcpPoint && showLoupe && (
                      <div className="absolute bottom-3 right-3 bg-gray-950/95 border border-cyan-500/80 rounded-lg p-2 shadow-2xl backdrop-blur-md z-30 flex flex-col items-center gap-1.5 pointer-events-auto select-none">
                        <div className="flex items-center justify-between w-full text-[10px] text-cyan-300 font-mono gap-2">
                          <span className="font-semibold flex items-center gap-1">
                            <span
                              className="w-2 h-2 rounded-full inline-block"
                              style={{ backgroundColor: activeGcpPoint.color || "#00dcff" }}
                            />
                            🔍 Loupe (4×)
                          </span>
                          <span className="text-gray-300">
                            ({activeGcpPoint.imageX}, {activeGcpPoint.imageY}) px
                          </span>
                          <button
                            onClick={() => setShowLoupe(false)}
                            className="text-gray-500 hover:text-gray-300 text-xs px-1"
                            title="ซ่อนแว่นขยาย"
                          >
                            ✕
                          </button>
                        </div>
                        <canvas
                          ref={loupeCanvasRef}
                          width={128}
                          height={128}
                          className="rounded border border-gray-700 bg-black block"
                          style={{ imageRendering: "pixelated" }}
                        />
                        <div className="flex items-center justify-between w-full text-[9px] text-gray-400 font-mono">
                          <span className="text-red-400 font-bold">■ แดง = พิกเซลเป้าหมาย</span>
                          <span className="text-cyan-300 truncate max-w-[65px]">{activeGcpPoint.name}</span>
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <div className="flex items-center justify-center h-64 text-gray-600 text-sm">
                    Select a station to preview
                  </div>
                )}
              </div>
            )}

            {/* Map mode — Leaflet with radar ImageOverlay */}
            {previewMode === "map" && (
              <div style={{ minHeight: 380 }}>
                {station ? (
                  <RadarCalibrationMap
                    key={station.code}
                    imageUrl={imageSrc || `/api/v1/admin/radar/proxy-image/${station.code}`}
                    bbox={station.bbox}
                    centerLat={station.center_lat}
                    centerLng={station.center_lng}
                    radiusKm={station.radius_km ?? 240}
                    calibration={{
                      offset_lat: offsetLat,
                      offset_lng: offsetLng,
                      scale_lat: scaleLat,
                      scale_lng: scaleLng,
                    }}
                    azCalibration={{
                      offset_lat: azOffsetLat,
                      offset_lng: azOffsetLng,
                      scale_lat: azScaleLat,
                      scale_lng: azScaleLng,
                    }}
                    overlayMode={overlayMode}
                    onOverlayModeChange={setOverlayMode}
                    stationName={station.name}
                    stationCode={station.code}
                    crop={currentCrop}
                    imageDimensions={imageDimensions}
                    onImageDimensionsLoaded={setImageDimensions}
                    gcpPoints={tiePoints}
                    activePointId={activePointId}
                    onSelectGcpPoint={(id) => setActivePointId(id)}
                    onUpdateGcpPointLocation={(id, lat, lng) => {
                      setTiePoints((prev) =>
                        prev.map((pt) =>
                          pt.id === id
                            ? { ...pt, mapLat: lat, mapLng: lng }
                            : pt
                        )
                      );
                    }}
                    onMapClick={(lat, lng) => {
                      if (activePointId) {
                        setTiePoints((prev) =>
                          prev.map((pt) =>
                            pt.id === activePointId
                              ? { ...pt, mapLat: parseFloat(lat.toFixed(4)), mapLng: parseFloat(lng.toFixed(4)) }
                              : pt
                          )
                        );
                      }
                    }}
                    pinningMode={pinningMode}
                    curtainSwipe={curtainSwipe}
                    onCurtainSwipeChange={setCurtainSwipe}
                    isXorBlend={isXorBlend}
                    onXorBlendChange={setIsXorBlend}
                    showRangeRings={showRangeRings}
                    onShowRangeRingsChange={setShowRangeRings}
                  />

                ) : (
                  <div className="flex items-center justify-center h-64 text-gray-600 text-sm rounded-lg border border-gray-700">
                    Select a station to preview
                  </div>
                )}
              </div>
            )}
          </div>


          {/* Controls panel */}
          <div className="space-y-4">
            {/* 0. GCP Tie-Points Pinning & OLS Solver */}
            <GcpTiePointsPanel
              bbox={station?.bbox || { lat_max: 0, lng_min: 0, lat_min: 0, lng_max: 0 }}
              centerLat={station?.center_lat || 0}
              centerLng={station?.center_lng || 0}
              crop={currentCrop}
              calibration={{
                offset_lat: offsetLat,
                offset_lng: offsetLng,
                scale_lat: scaleLat,
                scale_lng: scaleLng,
              }}
              tiePoints={tiePoints}
              onChangeTiePoints={setTiePoints}
              onApplyCalibration={(cal) => {
                setOffsetLat(cal.offsetLat);
                setOffsetLng(cal.offsetLng);
                setScaleLat(cal.scaleLat);
                setScaleLng(cal.scaleLng);
                if (overlayMode === "azimuthal") {
                  setAzOffsetLat(cal.offsetLat);
                  setAzOffsetLng(cal.offsetLng);
                  setAzScaleLat(cal.scaleLat);
                  setAzScaleLng(cal.scaleLng);
                }
              }}
              onApplyCrop={(c) => {
                setCropX(c.x);
                setCropY(c.y);
                setCropWidth(c.width);
                setCropHeight(c.height);
              }}
              pinningMode={pinningMode}
              onChangePinningMode={setPinningMode}
              activePointId={activePointId}
              onSelectActivePoint={setActivePointId}
              overlayMode={overlayMode}
              radiusKm={station?.radius_km ?? 240}
              stationCode={station?.code || selectedCode}
              canvasWidth={imageDimensions.width}
              canvasHeight={imageDimensions.height}
            />

            {/* 1. Crop Settings (Pixel Crop) */}
            <div className="bg-gray-900 rounded-xl border border-gray-700 p-4 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <CropIcon suppressHydrationWarning className="text-amber-400" size={16} />
                  <h2 className="text-sm font-semibold text-gray-300">Crop Settings (Pixel Bounds)</h2>
                </div>
                <button
                  onClick={handleResetCrop}
                  className="text-xs text-gray-500 hover:text-gray-300 flex items-center gap-1"
                >
                  <RefreshCw suppressHydrationWarning size={12} /> Reset Crop
                </button>
              </div>

              <p className="text-xs text-gray-400">
                ตัดขอบภาพเรดาร์ดิบ (800×800 px) เพื่อตัด Title, แถบเวลา และ Color Bar ออก ให้เหลือเฉพาะหน้าปัดจานเรดาร์
              </p>

              <div className="grid grid-cols-2 gap-3">
                <SliderControl
                  label="Crop X (ซ้าย)"
                  value={currentCrop.x}
                  min={0}
                  max={cropLimits.maxX}
                  step={1}
                  onChange={handleCropXChange}
                />
                <SliderControl
                  label="Crop Y (บน)"
                  value={currentCrop.y}
                  min={0}
                  max={cropLimits.maxY}
                  step={1}
                  onChange={handleCropYChange}
                />
                <SliderControl
                  label="Crop Width (กว้าง)"
                  value={currentCrop.width}
                  min={50}
                  max={cropLimits.maxWidth}
                  step={1}
                  onChange={handleCropWidthChange}
                />
                <SliderControl
                  label="Crop Height (สูง)"
                  value={currentCrop.height}
                  min={50}
                  max={cropLimits.maxHeight}
                  step={1}
                  onChange={handleCropHeightChange}
                />
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs text-gray-400 bg-gray-950/70 rounded px-2.5 py-1.5 border border-gray-800">
                  <span className="text-gray-500">Effective Rect:</span>
                  <span className="font-mono text-cyan-400">
                    [{currentCrop.x}, {currentCrop.y}] → [{currentCrop.x + currentCrop.width}, {currentCrop.y + currentCrop.height}] ({currentCrop.width}×{currentCrop.height}px)
                  </span>
                  <span className="text-gray-500 text-[11px]">
                    Border: {currentCrop.x + currentCrop.width}/{imageDimensions.width}, {currentCrop.y + currentCrop.height}/{imageDimensions.height}
                  </span>
                </div>

                <div className="flex items-center justify-between text-xs bg-gray-950/70 rounded px-2.5 py-1.5 border border-amber-900/40">
                  <div className="flex items-center gap-2 overflow-hidden">
                    <span className="text-amber-400/90 font-medium whitespace-nowrap">NormalizedRect:</span>
                    <span className="font-mono text-amber-300 text-[11px] truncate">
                      {normalizedCrop.formatted}
                    </span>
                  </div>
                  <button
                    onClick={handleCopyNorm}
                    className="flex items-center gap-1 text-[11px] bg-gray-800 hover:bg-gray-700 text-gray-300 px-2 py-0.5 rounded transition-colors ml-2 shrink-0"
                    title="Copy NormalizedRect(...)"
                  >
                    {copyNormStatus === "ok" ? (
                      <><CheckCircle2 suppressHydrationWarning size={11} className="text-green-400" /> Copied!</>
                    ) : copyNormStatus === "error" ? (
                      <><AlertTriangle suppressHydrationWarning size={11} className="text-red-400" /> Failed</>
                    ) : (
                      <><Copy suppressHydrationWarning size={11} /> Copy</>
                    )}
                  </button>
                </div>
              </div>
            </div>

            {/* 2. Calibration Controls */}
            <div className="bg-gray-900 rounded-xl border border-gray-700 p-4 space-y-5">
              <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-gray-300">Calibration Controls</h2>
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleToggleZeroDriftSimulation}
                    className={`text-xs px-2.5 py-1 rounded border transition-colors flex items-center gap-1.5 ${
                      isZeroDriftSimulation
                        ? "bg-amber-500/25 text-amber-300 border-amber-500/60 font-medium"
                        : "bg-gray-800 text-gray-300 border-gray-700 hover:bg-gray-700 hover:text-white"
                    }`}
                    title="Toggle between Zero-Drift (Offset = 0) and Calibrated Offset"
                  >
                    <Sliders suppressHydrationWarning size={12} className={isZeroDriftSimulation ? "text-amber-400 animate-pulse" : "text-gray-400"} />
                    {isZeroDriftSimulation ? "Restore Calibrated" : "Simulate Zero Drift"}
                  </button>
                  <button
                    onClick={handleReset}
                    className="text-xs text-gray-500 hover:text-gray-300 flex items-center gap-1"
                  >
                    <RefreshCw suppressHydrationWarning size={12} /> Reset
                  </button>
                </div>
              </div>

              {isZeroDriftSimulation && (
                <div className="text-xs bg-amber-950/60 border border-amber-500/50 text-amber-200 rounded-lg p-2.5 space-y-1">
                  <div className="flex items-center justify-between font-semibold text-amber-300">
                    <span className="flex items-center gap-1.5">
                      <AlertTriangle suppressHydrationWarning size={13} className="text-amber-400" />
                      A/B Drift Simulation: Zero-Drift Mode Active ({overlayMode === "rectangle" ? "Rectangle / MapLibre" : "Azimuthal"})
                    </span>
                    <button
                      onClick={handleToggleZeroDriftSimulation}
                      className="text-[11px] bg-amber-600 hover:bg-amber-500 text-white font-medium px-2 py-0.5 rounded transition-colors"
                    >
                      Restore Calibrated
                    </button>
                  </div>
                  <p className="text-[11px] text-amber-200/80 leading-relaxed">
                    {overlayMode === "rectangle" ? (
                      <>
                        <strong>Rectangle Mode:</strong> Offsets ถูกเซ็ตชั่วคราวเป็น (0.0000, 0.0000) (Drift: 0.000 km, ALIGNED) สังเกตว่าจุดกึ่งกลางภาพจะเลื่อนไปทับเสาอากาศ แต่กลุ่มฝนบนแผนที่ Map จะเลื่อนหลุดออกจากแนวภูมิประเทศจริง (~7.3 km)!
                      </>
                    ) : (
                      <>
                        <strong>Azimuthal Mode:</strong> azOffset ถูกเซ็ตเป็น (0.0000, 0.0000) (หากเดิมเป็น 0 อยู่แล้ว ภาพจะไม่ขยับเพราะไม่มี drift ในการกวาดเรดิอัล ให้สลับไปแท็บ <strong>Rectangle</strong> เพื่อดูผลกระทบของ Drift 7.3 km บนแผนที่ MapLibre)
                      </>
                    )}
                  </p>
                </div>
              )}

              <div className="space-y-4">
                {overlayMode === "rectangle" ? (
                  <>
                    <p className="text-xs text-cyan-600/80 bg-cyan-950/40 rounded px-2 py-1">
                      ▭ <strong>Rectangle</strong> — ปรับตำแหน่งภาพแบบ overlay สี่เหลี่ยม (ใช้กับ Android KMP ด้วย)
                    </p>
                    <div className="space-y-3">
                      <p className="text-xs text-gray-500 uppercase tracking-wide">Offset (shift)</p>
                      <SliderControl
                        label="offsetLat (↕ vertical)"
                        value={offsetLat}
                        min={-0.30}
                        max={0.30}
                        step={0.001}
                        onChange={setOffsetLat}
                      />
                      <SliderControl
                        label="offsetLng (↔ horizontal)"
                        value={offsetLng}
                        min={-0.30}
                        max={0.30}
                        step={0.001}
                        onChange={setOffsetLng}
                      />
                    </div>
                    <div className="border-t border-gray-800" />
                    <div className="space-y-3">
                      <p className="text-xs text-gray-500 uppercase tracking-wide">Scale (stretch)</p>
                      <SliderControl
                        label="scaleLat (↕ vertical)"
                        value={scaleLat}
                        min={0.50}
                        max={1.50}
                        step={0.001}
                        onChange={setScaleLat}
                      />
                      <SliderControl
                        label="scaleLng (↔ horizontal)"
                        value={scaleLng}
                        min={0.50}
                        max={1.50}
                        step={0.001}
                        onChange={setScaleLng}
                      />
                    </div>
                    {isIdentity && (
                      <p className="text-xs text-yellow-600 bg-yellow-900/20 rounded px-2 py-1">
                        ⚠️ Identity calibration — offset 0, scale 1. No adjustment applied.
                      </p>
                    )}
                  </>
                ) : (
                  <>
                    <p className="text-xs text-fuchsia-600/80 bg-fuchsia-950/40 rounded px-2 py-1">
                      ◉ <strong>Azimuthal</strong> — ปรับตำแหน่ง antenna จริงๆ (แยกจาก Rectangle)
                    </p>
                    <div className="space-y-3">
                      <p className="text-xs text-gray-500 uppercase tracking-wide">Offset antenna center</p>
                      <SliderControl
                        label="az offsetLat (↕ N/S)"
                        value={azOffsetLat}
                        min={-0.30}
                        max={0.30}
                        step={0.001}
                        onChange={setAzOffsetLat}
                      />
                      <SliderControl
                        label="az offsetLng (↔ E/W)"
                        value={azOffsetLng}
                        min={-0.30}
                        max={0.30}
                        step={0.001}
                        onChange={setAzOffsetLng}
                      />
                    </div>
                    <div className="border-t border-gray-800" />
                    <div className="space-y-3">
                      <p className="text-xs text-gray-500 uppercase tracking-wide">Scale (ควรใกล้ 1.0)</p>
                      <SliderControl
                        label="az scaleLat (↕ vertical)"
                        value={azScaleLat}
                        min={0.50}
                        max={1.50}
                        step={0.001}
                        onChange={setAzScaleLat}
                      />
                      <SliderControl
                        label="az scaleLng (↔ horizontal)"
                        value={azScaleLng}
                        min={0.50}
                        max={1.50}
                        step={0.001}
                        onChange={setAzScaleLng}
                      />
                    </div>
                    {azOffsetLat === 0 && azOffsetLng === 0 && azScaleLat === 1 && azScaleLng === 1 && (
                      <p className="text-xs text-yellow-600 bg-yellow-900/20 rounded px-2 py-1">
                        ⚠️ Identity — ยังไม่ได้ปรับ azimuthal calibration
                      </p>
                    )}
                  </>
                )}
              </div>


              {/* Save button */}
              <button
                onClick={handleSave}
                disabled={saving || !station}
                className="w-full flex items-center justify-center gap-2 bg-cyan-600 hover:bg-cyan-500 disabled:bg-gray-700 disabled:text-gray-500 text-white font-semibold py-2.5 rounded-lg transition-colors"
              >
                {saving ? (
                  <><RefreshCw suppressHydrationWarning size={16} className="animate-spin" /> Saving...</>
                ) : saveStatus === "ok" ? (
                  <><CheckCircle2 suppressHydrationWarning size={16} className="text-green-400" /> Saved!</>
                ) : saveStatus === "error" ? (
                  <><AlertTriangle suppressHydrationWarning size={16} className="text-red-400" /> Save failed</>
                ) : (
                  <><Save suppressHydrationWarning size={16} /> Save Calibration & Crop to DB</>
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Kotlin snippet */}
        {station && (
          <div className="bg-gray-900 rounded-xl border border-gray-700 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-gray-300">
                Kotlin Snippet — paste into{" "}
                <code className="text-cyan-300 text-xs">RadarStationRepository.kt</code>
              </h2>
              <button
                onClick={handleCopy}
                className="flex items-center gap-1.5 text-xs bg-gray-700 hover:bg-gray-600 px-3 py-1.5 rounded-lg transition-colors"
              >
                {copyStatus === "ok" ? (
                  <><CheckCircle2 suppressHydrationWarning size={13} className="text-green-400" /> Copied!</>
                ) : copyStatus === "error" ? (
                  <><AlertTriangle suppressHydrationWarning size={13} className="text-red-400" /> Failed</>
                ) : (
                  <><Copy suppressHydrationWarning size={13} /> Copy</>
                )}
              </button>
            </div>
            <pre className="bg-gray-950 rounded-lg p-4 text-xs text-green-300 font-mono overflow-x-auto whitespace-pre">
              {kotlinSnippet}
            </pre>
          </div>
        )}

        {/* RadarImageCropCatalog.kt entry snippet */}
        {station && (
          <div className="bg-gray-900 rounded-xl border border-gray-700 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-gray-300">
                  Catalog Entry — paste into{" "}
                  <code className="text-amber-300 text-xs">RadarImageCropCatalog.kt</code>
                </h2>
                <p className="text-xs text-gray-400">
                  Map entry used by <code className="text-amber-300">RadarFramePipeline.prepareForDisplay</code> to crop the visual raster on MapLibre.
                </p>
              </div>
              <button
                onClick={handleCopyCatalog}
                className="flex items-center gap-1.5 text-xs bg-gray-700 hover:bg-gray-600 px-3 py-1.5 rounded-lg transition-colors shrink-0"
              >
                {copyCatalogStatus === "ok" ? (
                  <><CheckCircle2 suppressHydrationWarning size={13} className="text-green-400" /> Copied!</>
                ) : copyCatalogStatus === "error" ? (
                  <><AlertTriangle suppressHydrationWarning size={13} className="text-red-400" /> Failed</>
                ) : (
                  <><Copy suppressHydrationWarning size={13} /> Copy Entry</>
                )}
              </button>
            </div>
            <pre className="bg-gray-950 rounded-lg p-4 text-xs text-amber-300 font-mono overflow-x-auto whitespace-pre">
              {normalizedCrop.catalogEntry}
            </pre>
          </div>
        )}

        {/* MapLibre Quad Verification & Android Logcat Matcher */}
        {station && quadComparison && (
          <div className="bg-gray-900 rounded-xl border border-gray-700 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-sm font-semibold text-gray-300">
                  MapLibre Quad Verification & Android Logcat Matcher
                </h2>
                <p className="text-xs text-gray-400">
                  Compare directly with Android Logcat: <code className="text-cyan-300">fontokmai-radar</code> (tag: <code className="text-cyan-300">[RADAR_QUAD_APPLIED]</code>)
                </p>
              </div>
              <button
                onClick={handleCopyQuad}
                className="flex items-center gap-1.5 text-xs bg-gray-700 hover:bg-gray-600 px-3 py-1.5 rounded-lg transition-colors"
              >
                {copyQuadStatus === "ok" ? (
                  <><CheckCircle2 suppressHydrationWarning size={13} className="text-green-400" /> Copied Log String!</>
                ) : copyQuadStatus === "error" ? (
                  <><AlertTriangle suppressHydrationWarning size={13} className="text-red-400" /> Failed</>
                ) : (
                  <><Copy suppressHydrationWarning size={13} /> Copy Log String</>
                )}
              </button>
            </div>

            {/* 4 Corners Grid: Crop Frame */}
            <div className="space-y-1">
              <span className="text-[11px] font-semibold text-cyan-400">Crop Frame (Active Cropped Raster)</span>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div className="bg-gray-950/80 p-2.5 rounded-lg border border-cyan-900/40">
                  <span className="text-gray-500 font-semibold block mb-1">Crop TL</span>
                  <span className="font-mono text-cyan-300">{quadComparison.tl.lat.toFixed(4)}, {quadComparison.tl.lng.toFixed(4)}</span>
                </div>
                <div className="bg-gray-950/80 p-2.5 rounded-lg border border-cyan-900/40">
                  <span className="text-gray-500 font-semibold block mb-1">Crop TR</span>
                  <span className="font-mono text-cyan-300">{quadComparison.tr.lat.toFixed(4)}, {quadComparison.tr.lng.toFixed(4)}</span>
                </div>
                <div className="bg-gray-950/80 p-2.5 rounded-lg border border-cyan-900/40">
                  <span className="text-gray-500 font-semibold block mb-1">Crop BR</span>
                  <span className="font-mono text-cyan-300">{quadComparison.br.lat.toFixed(4)}, {quadComparison.br.lng.toFixed(4)}</span>
                </div>
                <div className="bg-gray-950/80 p-2.5 rounded-lg border border-cyan-900/40">
                  <span className="text-gray-500 font-semibold block mb-1">Crop BL</span>
                  <span className="font-mono text-cyan-300">{quadComparison.bl.lat.toFixed(4)}, {quadComparison.bl.lng.toFixed(4)}</span>
                </div>
              </div>
            </div>

            {/* 4 Corners Grid: Full Frame */}
            <div className="space-y-1">
              <span className="text-[11px] font-semibold text-amber-400">Full Frame (Uncropped Image Boundary)</span>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div className="bg-gray-950/80 p-2.5 rounded-lg border border-amber-900/40">
                  <span className="text-gray-500 font-semibold block mb-1">Full TL</span>
                  <span className="font-mono text-amber-300">{quadComparison.fullTl.lat.toFixed(4)}, {quadComparison.fullTl.lng.toFixed(4)}</span>
                </div>
                <div className="bg-gray-950/80 p-2.5 rounded-lg border border-amber-900/40">
                  <span className="text-gray-500 font-semibold block mb-1">Full TR</span>
                  <span className="font-mono text-amber-300">{quadComparison.fullTr.lat.toFixed(4)}, {quadComparison.fullTr.lng.toFixed(4)}</span>
                </div>
                <div className="bg-gray-950/80 p-2.5 rounded-lg border border-amber-900/40">
                  <span className="text-gray-500 font-semibold block mb-1">Full BR</span>
                  <span className="font-mono text-amber-300">{quadComparison.fullBr.lat.toFixed(4)}, {quadComparison.fullBr.lng.toFixed(4)}</span>
                </div>
                <div className="bg-gray-950/80 p-2.5 rounded-lg border border-amber-900/40">
                  <span className="text-gray-500 font-semibold block mb-1">Full BL</span>
                  <span className="font-mono text-amber-300">{quadComparison.fullBl.lat.toFixed(4)}, {quadComparison.fullBl.lng.toFixed(4)}</span>
                </div>
              </div>
            </div>

            {/* Logcat Expected String */}
            <div className="bg-gray-950 rounded-lg p-3 text-xs font-mono text-amber-300 overflow-x-auto whitespace-pre border border-gray-800">
              {quadComparison.logString}
            </div>

            {/* Visual Diagnosis ASCII Box */}
            <div className="space-y-1.5 pt-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-gray-400">
                  Visual Diagnosis (Spatial Geometry & Center Drift)
                </span>
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleToggleZeroDriftSimulation}
                    className={`text-xs px-2.5 py-1 rounded border transition-colors flex items-center gap-1 ${
                      isZeroDriftSimulation
                        ? "bg-amber-500/25 text-amber-300 border-amber-500/60 font-medium"
                        : "bg-gray-800 text-gray-400 border-gray-700 hover:text-gray-200"
                    }`}
                  >
                    <Sliders suppressHydrationWarning size={11} className={isZeroDriftSimulation ? "text-amber-400 animate-pulse" : "text-gray-500"} />
                    {isZeroDriftSimulation ? "Exit Simulation" : "A/B Compare Drift"}
                  </button>
                  <button
                    onClick={handleCopyVisualDiagnosis}
                    className="flex items-center gap-1.5 text-xs bg-gray-800 hover:bg-gray-700 text-gray-300 px-2.5 py-1 rounded transition-colors"
                  >
                    {copyVisualDiagnosisStatus === "ok" ? (
                      <><CheckCircle2 suppressHydrationWarning size={12} className="text-green-400" /> Copied Diagnosis!</>
                    ) : copyVisualDiagnosisStatus === "error" ? (
                      <><AlertTriangle suppressHydrationWarning size={12} className="text-red-400" /> Failed</>
                    ) : (
                      <><Copy suppressHydrationWarning size={12} /> Copy Diagnosis</>
                    )}
                  </button>
                </div>
              </div>
              <pre className="bg-gray-950 rounded-lg p-3 text-xs font-mono text-cyan-300 overflow-x-auto whitespace-pre border border-gray-800">
                {quadComparison.visualDiagnosisLog}
              </pre>
            </div>
          </div>
        )}

      </div>
    </div>
  );
}
