/**
 * RadarCalibrationMap.tsx
 * Leaflet map panel for radar calibration — shows radar ImageOverlay positioned
 * at the calibrated bbox bounds over OpenStreetMap tiles.
 *
 * Mirrors Android getCalibratedMapQuadBounds() exactly so what you see here
 * is what Android renders.
 *
 * Layers (matches Image mode 1:1):
 *   - Gray dashed rect  = original bbox       (↔ gray dashed crop rect in Image mode)
 *   - Cyan solid rect   = calibrated bbox      (↔ cyan solid rect in Image mode)
 *   - Magenta circle    = radar range circle   (radius_km from station)
 *   - Red dot           = pivot center         (↔ red crosshair in Image mode)
 *   - Radar ImageOverlay= the actual TMD image positioned at calibrated bounds
 *   - Azimuthal canvas  = reprojected using true azimuthal equidistant math
 *
 * FonMaYang #344
 */
"use client";

import React, { useEffect, useRef, useState, useCallback } from "react";
import AzimuthalOverlay from "./AzimuthalOverlay";
import { GcpTiePoint, getStationRangeRings } from "./gcpSolver";

// ─── Types ───────────────────────────────────────────────────────────────────

interface Bbox {
  lat_max: number;
  lng_min: number;
  lat_min: number;
  lng_max: number;
}

interface Calibration {
  offset_lat: number;
  offset_lng: number;
  scale_lat: number;
  scale_lng: number;
}

interface Crop {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Props {
  imageUrl: string;
  bbox: Bbox;
  centerLat: number;
  centerLng: number;
  radiusKm: number;
  calibration: Calibration;       // Rectangle overlay calibration (quad_*)
  azCalibration: Calibration;     // Azimuthal reprojection calibration (az_*)
  overlayMode: "rectangle" | "azimuthal";
  onOverlayModeChange: (mode: "rectangle" | "azimuthal") => void;
  stationName: string;
  stationCode: string;
  crop: Crop;
  imageDimensions?: { width: number; height: number };
  onImageDimensionsLoaded?: (dims: { width: number; height: number }) => void;
  // Feature GCP & Alignment additions:
  gcpPoints?: GcpTiePoint[];
  onMapClick?: (lat: number, lng: number) => void;
  onUpdateGcpPointLocation?: (id: string, lat: number, lng: number) => void;
  onSelectGcpPoint?: (id: string) => void;
  activePointId?: string | null;
  pinningMode?: "none" | "image" | "map";
  curtainSwipe?: boolean;
  onCurtainSwipeChange?: (val: boolean) => void;
  isXorBlend?: boolean;
  onXorBlendChange?: (val: boolean) => void;
  // Feature Range Rings additions:
  showRangeRings?: boolean;
  onShowRangeRingsChange?: (val: boolean) => void;
}


// ─── Calibrated bounds (exact mirror of Android getCalibratedMapQuadBounds) ──

export function calcCalibratedBounds(
  bbox: Bbox,
  centerLat: number,
  centerLng: number,
  cal: Calibration
): { latMin: number; latMax: number; lngMin: number; lngMax: number } {
  const bboxCenterLat = (bbox.lat_max + bbox.lat_min) / 2;
  const bboxCenterLng = (bbox.lng_max + bbox.lng_min) / 2;
  const hasSiteCenter = centerLat !== 0 || centerLng !== 0;
  const pivotLat = hasSiteCenter ? centerLat : bboxCenterLat;
  const pivotLng = hasSiteCenter ? centerLng : bboxCenterLng;

  const height = (bbox.lat_max - bbox.lat_min) * cal.scale_lat;
  const width  = (bbox.lng_max - bbox.lng_min) * cal.scale_lng;

  return {
    latMax: pivotLat + height / 2 + cal.offset_lat,
    latMin: pivotLat - height / 2 + cal.offset_lat,
    lngMax: pivotLng + width  / 2 + cal.offset_lng,
    lngMin: pivotLng - width  / 2 + cal.offset_lng,
  };
}

// ─── Full Frame bounds (exact mirror of Android getFullImageMapQuadBounds) ───

export function calcFullFrameBounds(
  cb: { latMin: number; latMax: number; lngMin: number; lngMax: number },
  crop: Crop,
  fullW = 800,
  fullH = 800
): { latMin: number; latMax: number; lngMin: number; lngMax: number } {
  const fW = fullW > 0 ? fullW : 800;
  const fH = fullH > 0 ? fullH : 800;
  if (!crop || crop.width <= 0 || crop.height <= 0) {
    return {
      latMin: cb.latMin,
      latMax: cb.latMax,
      lngMin: cb.lngMin,
      lngMax: cb.lngMax,
    };
  }
  const degPerPxLat = (cb.latMax - cb.latMin) / crop.height;
  const degPerPxLng = (cb.lngMax - cb.lngMin) / crop.width;

  const fullLatMax = cb.latMax + crop.y * degPerPxLat;
  const fullLatMin = fullLatMax - fH * degPerPxLat;
  const fullLngMin = cb.lngMin - crop.x * degPerPxLng;
  const fullLngMax = fullLngMin + fW * degPerPxLng;

  return {
    latMin: fullLatMin,
    latMax: fullLatMax,
    lngMin: fullLngMin,
    lngMax: fullLngMax,
  };
}

// ─── Crop Bounds Clamping & Dynamic Slider Limits ───────────────────────────

export function clampCropBounds(
  crop: Crop,
  maxWidth = 800,
  maxHeight = 800,
  minDimension = 50
): Crop {
  const minDim = Math.min(minDimension, maxWidth, maxHeight);
  const x = Math.max(0, Math.min(maxWidth - minDim, Math.round(crop.x || 0)));
  const y = Math.max(0, Math.min(maxHeight - minDim, Math.round(crop.y || 0)));
  const width = Math.max(minDim, Math.min(maxWidth - x, Math.round(crop.width || maxWidth)));
  const height = Math.max(minDim, Math.min(maxHeight - y, Math.round(crop.height || maxHeight)));
  return { x, y, width, height };
}

export function getCropSliderLimits(
  crop: Crop,
  maxWidth = 800,
  maxHeight = 800,
  minDimension = 50
): {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minWidth: number;
  maxWidth: number;
  minHeight: number;
  maxHeight: number;
} {
  const clamped = clampCropBounds(crop, maxWidth, maxHeight, minDimension);
  return {
    minX: 0,
    maxX: Math.max(0, maxWidth - clamped.width),
    minY: 0,
    maxY: Math.max(0, maxHeight - clamped.height),
    minWidth: minDimension,
    maxWidth: Math.max(minDimension, maxWidth - clamped.x),
    minHeight: minDimension,
    maxHeight: Math.max(minDimension, maxHeight - clamped.y),
  };
}

// ─── Normalized Crop (0.0..1.0) for RadarImageCropCatalog.kt ───────────────

export interface NormalizedCrop {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  formatted: string;
  catalogEntry: string;
}

export function calcNormalizedCrop(
  crop: Crop,
  canvasWidth = 800,
  canvasHeight = 800,
  stationCode = ""
): NormalizedCrop {
  const cWidth = canvasWidth > 0 ? canvasWidth : 800;
  const cHeight = canvasHeight > 0 ? canvasHeight : 800;
  const clamped = clampCropBounds(crop, cWidth, cHeight);

  // Use round4 with EPSILON to avoid IEEE 754 floating point under-rounding
  const round4 = (v: number) => Math.round((v + Number.EPSILON) * 10000) / 10000;
  const fmt4 = (v: number) => v.toFixed(4);

  const x0 = round4(clamped.x / cWidth);
  const y0 = round4(clamped.y / cHeight);
  const x1 = round4((clamped.x + clamped.width) / cWidth);
  const y1 = round4((clamped.y + clamped.height) / cHeight);

  const formatted = `NormalizedRect(${fmt4(x0)}, ${fmt4(y0)}, ${fmt4(x1)}, ${fmt4(y1)})`;

  const rawCode = stationCode || "station";
  const code = toAndroidCode(rawCode);
  const catalogEntry = `"${code}" to RadarImageCropSpec(
    staticCrop = ${formatted}
),`;

  return {
    x0,
    y0,
    x1,
    y1,
    formatted,
    catalogEntry,
  };
}

export function toAndroidCode(code: string, radiusKm?: number): string {
  const cleaned = code.replace(/^tmd_/, "").replace(/_radar$/, "").replace(/_/g, "").toLowerCase();
  // Standardize 3-letter codes to Android's 6-character convention (e.g. ryg -> ryg240, phs -> phs240)
  if (/^[a-z]{3}$/.test(cleaned)) {
    const radius = radiusKm ? Math.round(radiusKm) : 240;
    return `${cleaned}${radius}`;
  }
  return cleaned;
}

// ─── Kotlin Snippet Generator ───────────────────────────────────────────────

export function generateKotlinSnippet(
  station: {
    code: string;
    name: string;
    bbox: Bbox;
    projection_type?: string;
    center_lat: number;
    center_lng: number;
    radius_km: number;
    static_crop: Crop;
  },
  cal: Calibration,
  azCal?: Calibration,
  cropOverride?: Crop,
  canvasWidth?: number,
  canvasHeight?: number
): string {
  const cW = canvasWidth && canvasWidth > 0 ? canvasWidth : 800;
  const cH = canvasHeight && canvasHeight > 0 ? canvasHeight : 800;
  const effectiveCrop = cropOverride ? clampCropBounds(cropOverride, cW, cH) : station.static_crop;
  const norm = calcNormalizedCrop(effectiveCrop, cW, cH, station.code);
  const androidCode = toAndroidCode(station.code, station.radius_km);
  const projectionKt =
    (station.projection_type ?? "azimuthal").toLowerCase() === "mercator"
      ? "ProjectionType.MERCATOR"
      : "ProjectionType.AZIMUTHAL";

  const fmt = (n: number, d = 4) => n.toFixed(d);

  const lines = [
    `RadarStation(`,
    `    code = "${androidCode}",`,
    `    name = "${station.name}",`,
    `    bbox = BoundingBox(`,
    `        latMax = ${fmt(station.bbox.lat_max)}, lngMin = ${fmt(station.bbox.lng_min)},`,
    `        latMin = ${fmt(station.bbox.lat_min)}, lngMax = ${fmt(station.bbox.lng_max)}`,
    `    ),`,
    `    projectionType = ${projectionKt},`,
    `    centerLat = ${fmt(station.center_lat)},`,
    `    centerLng = ${fmt(station.center_lng)},`,
    `    radiusKm = ${station.radius_km.toFixed(1)},`,
    `    cropX = ${effectiveCrop.x},`,
    `    cropY = ${effectiveCrop.y},`,
    `    cropWidth = ${effectiveCrop.width},`,
    `    cropHeight = ${effectiveCrop.height},`,
    `    calibration = QuadCalibrationOffset(`,
    `        offsetLat = ${fmt(cal.offset_lat)},`,
    `        offsetLng = ${fmt(cal.offset_lng)},`,
    `        scaleLat  = ${fmt(cal.scale_lat)},`,
    `        scaleLng  = ${fmt(cal.scale_lng)}`,
    `    ),`,
    `    imageCrop = RadarImageCropSpec(`,
    `        staticCrop = ${norm.formatted}`,
    `    ),`,
  ];

  if (azCal) {
    lines.push(
      `    azimuthalCalibration = AzimuthalCalibrationOffset(`,
      `        offsetLat = ${fmt(azCal.offset_lat)},`,
      `        offsetLng = ${fmt(azCal.offset_lng)},`,
      `        scaleLat  = ${fmt(azCal.scale_lat)},`,
      `        scaleLng  = ${fmt(azCal.scale_lng)}`,
      `    ),`
    );
  }

  lines.push(`)`);
  return lines.join("\n");
}

// ─── Range Rings & Crosshair Populator (Matching Android RadarStationOverlay) ───

function populateRangeRings(
  L: any,
  group: any,
  pivotLat: number,
  pivotLng: number,
  radiusKm: number,
  stationCode?: string
) {
  group.clearLayers();
  const rKm = radiusKm || 240;
  // Adaptive concentric circles (50, 100, 150, 200, 240 for ryg; 60, 120, 180, 240 default)
  const rings = getStationRangeRings(stationCode, rKm);

  rings.forEach(({ dist, isOuter }) => {
    L.circle([pivotLat, pivotLng], {
      radius: dist * 1000,
      color: "#f59e0b", // Amber matching Android
      weight: isOuter ? 1.6 : 1.1,
      dashArray: isOuter ? "5 5" : "3 5",
      fill: false,
      interactive: false,
    }).addTo(group);

    // Distance label badge placed at North edge of each ring
    const labelLat = pivotLat + dist / 111.32;
    L.marker([labelLat, pivotLng], {
      icon: L.divIcon({
        className: "range-ring-label",
        html: `<div style="background:rgba(17,24,39,0.85);border:1px solid #f59e0b;color:#f59e0b;font-size:9px;font-family:monospace;font-weight:bold;padding:0 3px;border-radius:3px;box-shadow:0 1px 3px rgba(0,0,0,0.7);white-space:nowrap;">${dist}km</div>`,
        iconSize: [36, 14],
        iconAnchor: [18, 7],
      }),
      interactive: false,
    }).addTo(group);
  });

  // Crosshair arms: 20 km N-S and E-W (matching Android armLengthKm = 20.0)
  const armKm = 20.0;
  const dLat = armKm / 111.32;
  const dLng = armKm / (111.32 * Math.cos((pivotLat * Math.PI) / 180));
  // N-S line
  L.polyline(
    [
      [pivotLat - dLat, pivotLng],
      [pivotLat + dLat, pivotLng],
    ],
    { color: "#f59e0b", weight: 1.6, dashArray: "3 3", interactive: false }
  ).addTo(group);
  // E-W line
  L.polyline(
    [
      [pivotLat, pivotLng - dLng],
      [pivotLat, pivotLng + dLng],
    ],
    { color: "#f59e0b", weight: 1.6, dashArray: "3 3", interactive: false }
  ).addTo(group);
}

// ─── Component ───────────────────────────────────────────────────────────────

export function RadarCalibrationMap({
  imageUrl,
  bbox,
  centerLat,
  centerLng,
  radiusKm,
  calibration,
  azCalibration,
  overlayMode,
  onOverlayModeChange,
  stationName,
  stationCode,
  crop,
  imageDimensions,
  onImageDimensionsLoaded,
  gcpPoints,
  onMapClick,
  onUpdateGcpPointLocation,
  onSelectGcpPoint,
  activePointId,
  pinningMode = "none",
  curtainSwipe,
  onCurtainSwipeChange,
  isXorBlend,
  onXorBlendChange,
  showRangeRings,
  onShowRangeRingsChange,
}: Props) {
  const mapContainerRef = useRef<HTMLDivElement>(null);
  const mapRef          = useRef<any>(null);
  const overlayRef      = useRef<any>(null);
  const bboxRectRef     = useRef<any>(null);
  const calRectRef      = useRef<any>(null);
  const fullFrameRectRef = useRef<any>(null);
  const rangeRingsGroupRef = useRef<any>(null);
  const tlMarkerRef     = useRef<any>(null);
  const trMarkerRef     = useRef<any>(null);
  const brMarkerRef     = useRef<any>(null);
  const blMarkerRef     = useRef<any>(null);
  const quadCenterMarkerRef = useRef<any>(null);
  const gcpLayerGroupRef = useRef<any>(null);

  const [opacity, setOpacity]           = useState(0.65);
  const [showOrigBbox, setShowOrigBbox] = useState(true);
  const [showCalRect, setShowCalRect]   = useState(true);
  const [showFullFrame, setShowFullFrame] = useState(true);
  const [internalShowRange, setInternalShowRange] = useState(true);
  const showRange = showRangeRings !== undefined ? showRangeRings : internalShowRange;
  const setShowRange = onShowRangeRingsChange ?? setInternalShowRange;
  const [showCornerPins, setShowCornerPins] = useState(true);
  // mapReady: true once L.map() succeeds — gates AzimuthalOverlay render
  const [mapReady, setMapReady]         = useState(false);
  // isCropped: true when image overlay is displaying a client-side cropped bitmap (calBounds).
  // false when image overlay is displaying the raw uncropped image (fullFrameBounds).
  const [isCropped, setIsCropped]       = useState(false);
  const isCroppedRef                    = useRef(false);

  const fullDimRef = useRef({
    width: imageDimensions?.width ?? 800,
    height: imageDimensions?.height ?? 800,
  });
  if (imageDimensions && (fullDimRef.current.width !== imageDimensions.width || fullDimRef.current.height !== imageDimensions.height)) {
    fullDimRef.current = { width: imageDimensions.width, height: imageDimensions.height };
  }

  // Feature ข: Curtain swipe comparator
  const [internalCurtainSwipe, setInternalCurtainSwipe] = useState(false);
  const isCurtain = curtainSwipe !== undefined ? curtainSwipe : internalCurtainSwipe;
  const setCurtain = onCurtainSwipeChange ?? setInternalCurtainSwipe;
  const [swipePercent, setSwipePercent] = useState(50);
  const isDraggingSwipeRef = useRef(false);

  // Feature ค: Difference blend mode
  const [internalXorBlend, setInternalXorBlend] = useState(false);
  const isXor = isXorBlend !== undefined ? isXorBlend : internalXorBlend;
  const setXor = onXorBlendChange ?? setInternalXorBlend;

  // Azimuthal reprojection center pixel (computed from crop calibrated to antenna crosshair)
  const centerPixelX = crop.x + crop.width / 2;
  const centerPixelY = crop.y + crop.height / 2;
  const proxyImageUrl = `/api/v1/admin/radar/proxy-image/${stationCode}`;

  // ── Init Leaflet map (once) ────────────────────────────────────────────────
  useEffect(() => {
    if (!mapContainerRef.current) return;

    // Guard against React 18 Strict Mode double-invocation:
    // import("leaflet").then() is async — cleanup runs BEFORE .then() resolves,
    // so both callbacks fire and both call L.map() on the same container.
    let cancelled = false;

    import("leaflet").then((L) => {
      if (cancelled || !mapContainerRef.current) return;

      // Extra guard: if HMR / double-mount left _leaflet_id on the container, clean up first
      if ((mapContainerRef.current as any)._leaflet_id) {
        mapRef.current?.remove();
        mapRef.current = null;
      }
      if (cancelled || !mapContainerRef.current) return;

      // Fix missing default marker icons in webpack/Next.js
      // @ts-ignore
      delete L.Icon.Default.prototype._getIconUrl;
      L.Icon.Default.mergeOptions({
        iconRetinaUrl: "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon-2x.png",
        iconUrl:        "https://unpkg.com/leaflet@1.9.4/dist/images/marker-icon.png",
        shadowUrl:      "https://unpkg.com/leaflet@1.9.4/dist/images/marker-shadow.png",
      });

      const pivotLat = centerLat || (bbox.lat_max + bbox.lat_min) / 2;
      const pivotLng = centerLng || (bbox.lng_max + bbox.lng_min) / 2;

      const map = L.map(mapContainerRef.current!, {
        center: [pivotLat, pivotLng],
        zoom: 7,
        zoomControl: true,
      });

      // OSM tiles — free, no API key
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
        maxZoom: 18,
      }).addTo(map);

      // ── Layer 1: Original bbox — gray dashed (matches Image mode bbox label) ──
      const origBounds: L.LatLngBoundsExpression = [
        [bbox.lat_min, bbox.lng_min],
        [bbox.lat_max, bbox.lng_max],
      ];
      const bboxRect = L.rectangle(origBounds, {
        color: "#9ca3af",
        weight: 1.5,
        dashArray: "6 4",
        fill: false,
        interactive: true,
      });
      // Position label at the North (top) border to avoid blocking the antenna center
      bboxRect.getCenter = () => L.latLng(bbox.lat_max, (bbox.lng_min + bbox.lng_max) / 2);
      bboxRect
        .bindTooltip("bbox (original)", {
          permanent: true,
          direction: "top",
          offset: [0, -2],
          className: "leaflet-label-bbox",
        })
        .addTo(map);
      bboxRectRef.current = bboxRect;

      // ── Layer 2 & 3: Radar ImageOverlay, Calibrated rect & Full frame rect ──
      const cb = calcCalibratedBounds(bbox, centerLat, centerLng, calibration);
      const fb = calcFullFrameBounds(cb, crop, fullDimRef.current.width, fullDimRef.current.height);
      const calBounds: L.LatLngBoundsExpression = [
        [cb.latMin, cb.lngMin],
        [cb.latMax, cb.lngMax],
      ];
      const fullFrameBounds: L.LatLngBoundsExpression = [
        [fb.latMin, fb.lngMin],
        [fb.latMax, fb.lngMax],
      ];

      // When the image has not been cropped (initial raw imageUrl),
      // anchor the image overlay to fullFrameBounds so its borders match the uncropped image.
      const initialOverlayBounds = isCroppedRef.current ? calBounds : fullFrameBounds;
      const overlay = L.imageOverlay(imageUrl, initialOverlayBounds, {
        opacity: 0.65,
        interactive: false,
      }).addTo(map);
      overlayRef.current = overlay;

      // ── Layer 3: Calibrated bbox rect — cyan (matches Image mode cyan solid rect) ──
      const calRect = L.rectangle(calBounds, {
        color: "#00dcff",
        weight: 2,
        dashArray: undefined,
        fill: false,
        interactive: true,
      });
      // Position label at the South (bottom) border to avoid blocking the antenna center
      calRect.getCenter = () => L.latLng(cb.latMin, (cb.lngMin + cb.lngMax) / 2);
      calRect
        .bindTooltip("crop frame (calibrated)", {
          permanent: true,
          direction: "bottom",
          offset: [0, 2],
          className: "leaflet-label-calibrated",
        })
        .addTo(map);
      calRectRef.current = calRect;

      // ── Layer 3.5: Full frame rect — amber dashed (uncropped image boundary) ──
      const fullFrameRect = L.rectangle(fullFrameBounds, {
        color: "#f59e0b",
        weight: 1.8,
        dashArray: "5 4",
        fill: false,
        interactive: true,
      });
      fullFrameRect.getCenter = () => L.latLng(fb.latMax, (fb.lngMin + fb.lngMax) / 2);
      fullFrameRect
        .bindTooltip("full frame (uncropped)", {
          permanent: true,
          direction: "top",
          offset: [0, -2],
          className: "leaflet-label-full-frame",
        })
        .addTo(map);
      fullFrameRectRef.current = fullFrameRect;


      // ── Layer 4: Concentric Range Rings + Crosshair ───
      const rangeRingsGroup = L.layerGroup();
      populateRangeRings(L, rangeRingsGroup, pivotLat, pivotLng, radiusKm || 240, stationCode);
      if (showRange) {
        rangeRingsGroup.addTo(map);
      }
      rangeRingsGroupRef.current = rangeRingsGroup;

      // ── Layer 5: Pivot center marker — red dot (non-interactive so it does not block pins) ──
      L.circleMarker([pivotLat, pivotLng], {
        radius: 5,
        color: "#ef4444",
        fillColor: "#ef4444",
        fillOpacity: 0.9,
        weight: 1.5,
        interactive: false,
      })
        .bindTooltip(`${stationName} pivot`, { permanent: false, direction: "top", offset: [0, -8] })
        .addTo(map);

      // ── Layer 6: Quad Corner Pins (TL, TR, BR, BL, Center) ─────────────────
      const createBadgeIcon = (text: string, color = "#00dcff", bg = "rgba(0, 220, 255, 0.25)") => {
        return L.divIcon({
          className: "quad-corner-pin",
          html: `<div style="background: ${bg}; border: 1.5px solid ${color}; color: ${color}; font-size: 10px; font-weight: bold; font-family: monospace; padding: 1px 4px; border-radius: 4px; white-space: nowrap; box-shadow: 0 1px 3px rgba(0,0,0,0.6); pointer-events: none;">${text}</div>`,
          iconSize: [26, 18],
          iconAnchor: [13, 9],
        });
      };

      tlMarkerRef.current = L.marker([cb.latMax, cb.lngMin], { icon: createBadgeIcon("TL") })
        .bindTooltip(`TL: (${cb.latMax.toFixed(4)}, ${cb.lngMin.toFixed(4)})`, { direction: "top" })
        .addTo(map);

      trMarkerRef.current = L.marker([cb.latMax, cb.lngMax], { icon: createBadgeIcon("TR") })
        .bindTooltip(`TR: (${cb.latMax.toFixed(4)}, ${cb.lngMax.toFixed(4)})`, { direction: "top" })
        .addTo(map);

      brMarkerRef.current = L.marker([cb.latMin, cb.lngMax], { icon: createBadgeIcon("BR") })
        .bindTooltip(`BR: (${cb.latMin.toFixed(4)}, ${cb.lngMax.toFixed(4)})`, { direction: "bottom" })
        .addTo(map);

      blMarkerRef.current = L.marker([cb.latMin, cb.lngMin], { icon: createBadgeIcon("BL") })
        .bindTooltip(`BL: (${cb.latMin.toFixed(4)}, ${cb.lngMin.toFixed(4)})`, { direction: "bottom" })
        .addTo(map);

      const qCenterLat = (cb.latMax + cb.latMin) / 2;
      const qCenterLng = (cb.lngMax + cb.lngMin) / 2;
      quadCenterMarkerRef.current = L.marker([qCenterLat, qCenterLng], {
        icon: createBadgeIcon("+", "#eab308", "rgba(234, 179, 8, 0.35)"),
        interactive: false,
        zIndexOffset: -500,
      })
        .bindTooltip(`Quad Center: (${qCenterLat.toFixed(4)}, ${qCenterLng.toFixed(4)})`, { direction: "bottom", offset: [0, 8] })
        .addTo(map);

      mapRef.current = map;
      setMapReady(true);

      // Force resize invalidation immediately and shortly after mount to ensure tiles render
      map.invalidateSize();
      setTimeout(() => {
        map.invalidateSize();
      }, 100);
      setTimeout(() => {
        map.invalidateSize();
      }, 300);
    });

    return () => {
      cancelled = true;           // stop any pending .then() from creating a new map
      mapRef.current?.remove();
      mapRef.current         = null;
      overlayRef.current     = null;
      bboxRectRef.current    = null;
      calRectRef.current     = null;
      fullFrameRectRef.current = null;
      rangeRingsGroupRef.current?.remove();
      rangeRingsGroupRef.current = null;
      tlMarkerRef.current    = null;
      trMarkerRef.current    = null;
      brMarkerRef.current    = null;
      blMarkerRef.current    = null;
      quadCenterMarkerRef.current = null;
      gcpLayerGroupRef.current = null;
      setMapReady(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // init once

  // ── Click-to-Pin on Map Listener ───────────────────────────────────────────
  useEffect(() => {
    if (!mapRef.current) return;
    const map = mapRef.current;
    const handleMapClick = (e: any) => {
      if (pinningMode === "map" && onMapClick) {
        onMapClick(e.latlng.lat, e.latlng.lng);
      }
    };
    map.on("click", handleMapClick);
    return () => {
      map.off("click", handleMapClick);
    };
  }, [pinningMode, onMapClick]);

  // ── Render GCP Markers on Map ──────────────────────────────────────────────
  useEffect(() => {
    if (!mapRef.current) return;
    import("leaflet").then((L) => {
      if (!mapRef.current) return;
      if (!gcpLayerGroupRef.current) {
        gcpLayerGroupRef.current = L.layerGroup().addTo(mapRef.current);
      }
      gcpLayerGroupRef.current.clearLayers();
      if (!gcpPoints) return;

      gcpPoints.forEach((pt, idx) => {
        if (!pt.enabled) return;
        const color = pt.color || "#00dcff";
        const isActive = activePointId === pt.id;
        const icon = L.divIcon({
          className: "gcp-tie-point-marker",
          html: `<div style="background:${color};color:#000;font-weight:bold;font-family:monospace;font-size:10px;width:22px;height:22px;border-radius:50%;display:flex;align-items:center;justify-content:center;border:${isActive ? "3px solid #facc15" : "2px solid #ffffff"};box-shadow:0 0 ${isActive ? "10px #facc15" : `6px ${color}`};cursor:grab;user-select:none;">${idx + 1}</div>`,
          iconSize: [22, 22],
          iconAnchor: [11, 11],
        });

        const marker = L.marker([pt.mapLat, pt.mapLng], {
          icon,
          draggable: true,
          zIndexOffset: isActive ? 3000 : 1500 + idx,
        })
          .bindTooltip(`<b>#${idx + 1} ${pt.name}</b><br/>Lat: ${pt.mapLat.toFixed(4)}<br/>Lng: ${pt.mapLng.toFixed(4)}`, { direction: "top", offset: [0, -10] })
          .addTo(gcpLayerGroupRef.current);

        marker.on("click", (e: any) => {
          L.DomEvent.stopPropagation(e);
          onSelectGcpPoint?.(pt.id);
        });

        marker.on("dragstart", () => {
          onSelectGcpPoint?.(pt.id);
        });

        marker.on("dragend", (e: any) => {
          const ll = e.target.getLatLng();
          const newLat = parseFloat(ll.lat.toFixed(4));
          const newLng = parseFloat(ll.lng.toFixed(4));
          onUpdateGcpPointLocation?.(pt.id, newLat, newLng);
        });
      });
    });
  }, [gcpPoints, activePointId, onSelectGcpPoint, onUpdateGcpPointLocation]);

  // ── Apply Difference (XOR) & Curtain Swipe to Overlay ──────────────────────
  useEffect(() => {
    const el = overlayRef.current?.getElement?.();
    if (el) {
      el.style.mixBlendMode = isXor ? "difference" : "normal";
      el.style.clipPath = isCurtain ? `inset(0 ${100 - swipePercent}% 0 0)` : "none";
    }
  }, [isXor, isCurtain, swipePercent]);

  // ── Update calibrated overlay + cyan rect + corner pins when calibration changes ───
  useEffect(() => {
    if (!overlayRef.current || !calRectRef.current) return;
    import("leaflet").then((L) => {
      const cb = calcCalibratedBounds(bbox, centerLat, centerLng, calibration);
      const calBounds = L.latLngBounds(
        [cb.latMin, cb.lngMin],
        [cb.latMax, cb.lngMax]
      );
      calRectRef.current.setBounds(calBounds);
      const calTooltip = calRectRef.current.getTooltip?.();
      if (calTooltip) {
        calTooltip.setLatLng([cb.latMin, (cb.lngMin + cb.lngMax) / 2]);
      }

      const fb = calcFullFrameBounds(cb, crop, fullDimRef.current.width, fullDimRef.current.height);
      const fullBounds = L.latLngBounds(
        [fb.latMin, fb.lngMin],
        [fb.latMax, fb.lngMax]
      );
      fullFrameRectRef.current?.setBounds(fullBounds);
      const ffTooltip = fullFrameRectRef.current?.getTooltip?.();
      if (ffTooltip) {
        ffTooltip.setLatLng([fb.latMax, (fb.lngMin + fb.lngMax) / 2]);
      }

      // If cropped, align overlay to calBounds (cyan); if uncropped raw image, align to fullBounds (amber)
      overlayRef.current.setBounds(isCroppedRef.current ? calBounds : fullBounds);

      if (tlMarkerRef.current) {
        tlMarkerRef.current.setLatLng([cb.latMax, cb.lngMin]);
        tlMarkerRef.current.setTooltipContent(`TL: (${cb.latMax.toFixed(4)}, ${cb.lngMin.toFixed(4)})`);
      }
      if (trMarkerRef.current) {
        trMarkerRef.current.setLatLng([cb.latMax, cb.lngMax]);
        trMarkerRef.current.setTooltipContent(`TR: (${cb.latMax.toFixed(4)}, ${cb.lngMax.toFixed(4)})`);
      }
      if (brMarkerRef.current) {
        brMarkerRef.current.setLatLng([cb.latMin, cb.lngMax]);
        brMarkerRef.current.setTooltipContent(`BR: (${cb.latMin.toFixed(4)}, ${cb.lngMax.toFixed(4)})`);
      }
      if (blMarkerRef.current) {
        blMarkerRef.current.setLatLng([cb.latMin, cb.lngMin]);
        blMarkerRef.current.setTooltipContent(`BL: (${cb.latMin.toFixed(4)}, ${cb.lngMin.toFixed(4)})`);
      }
      if (quadCenterMarkerRef.current) {
        const qLat = (cb.latMax + cb.latMin) / 2;
        const qLng = (cb.lngMax + cb.lngMin) / 2;
        quadCenterMarkerRef.current.setLatLng([qLat, qLng]);
        quadCenterMarkerRef.current.setTooltipContent(`Quad Center: (${qLat.toFixed(4)}, ${qLng.toFixed(4)})`);
      }
    });
  }, [calibration, bbox, centerLat, centerLng, crop, imageDimensions?.width, imageDimensions?.height]);

  // ── Update image URL (auto-crop if crop rect is defined or differs from canvas) ──
  useEffect(() => {
    if (!overlayRef.current) return;

    const applyBounds = (cropped: boolean, fullW = 800, fullH = 800) => {
      isCroppedRef.current = cropped;
      setIsCropped(cropped);
      import("leaflet").then((L) => {
        if (!overlayRef.current) return;
        const cb = calcCalibratedBounds(bbox, centerLat, centerLng, calibration);
        if (cropped) {
          overlayRef.current.setBounds(
            L.latLngBounds([cb.latMin, cb.lngMin], [cb.latMax, cb.lngMax])
          );
        } else {
          const fb = calcFullFrameBounds(cb, crop, fullW, fullH);
          overlayRef.current.setBounds(
            L.latLngBounds([fb.latMin, fb.lngMin], [fb.latMax, fb.lngMax])
          );
        }
      });
    };

    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      const natW = img.naturalWidth || 800;
      const natH = img.naturalHeight || 800;
      fullDimRef.current = { width: natW, height: natH };
      onImageDimensionsLoaded?.({ width: natW, height: natH });
      const hasCrop =
        crop.width > 0 &&
        crop.height > 0 &&
        (crop.width < natW || crop.height < natH || crop.x > 0 || crop.y > 0);

      if (hasCrop) {
        try {
          const canvas = document.createElement("canvas");
          canvas.width = crop.width;
          canvas.height = crop.height;
          const ctx = canvas.getContext("2d");
          if (ctx) {
            ctx.drawImage(img, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
            const croppedDataUrl = canvas.toDataURL();
            overlayRef.current?.setUrl(croppedDataUrl);
            applyBounds(true, natW, natH);
            return;
          }
        } catch (_) {
          // Canvas tainted (CORS) or error -> fallback to uncropped raw image
        }
        overlayRef.current?.setUrl(imageUrl);
        applyBounds(false, natW, natH);
      } else {
        overlayRef.current?.setUrl(imageUrl);
        applyBounds(false, natW, natH);
      }
    };
    img.onerror = () => {
      overlayRef.current?.setUrl(imageUrl);
      applyBounds(false);
    };
    img.src = proxyImageUrl || imageUrl;
  }, [mapReady, imageUrl, proxyImageUrl, crop.x, crop.y, crop.width, crop.height, calibration, bbox, centerLat, centerLng]);

  // ── Opacity ────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!overlayRef.current) return;
    overlayRef.current.setOpacity(opacity);
  }, [opacity]);

  // ── Toggle layers ──────────────────────────────────────────────────────────
  useEffect(() => {
    if (!bboxRectRef.current || !mapRef.current) return;
    if (showOrigBbox) bboxRectRef.current.addTo(mapRef.current);
    else bboxRectRef.current.remove();
  }, [showOrigBbox]);

  useEffect(() => {
    if (!calRectRef.current || !mapRef.current) return;
    if (showCalRect) calRectRef.current.addTo(mapRef.current);
    else calRectRef.current.remove();
  }, [showCalRect]);

  useEffect(() => {
    if (!fullFrameRectRef.current || !mapRef.current) return;
    if (showFullFrame) fullFrameRectRef.current.addTo(mapRef.current);
    else fullFrameRectRef.current.remove();
  }, [showFullFrame]);

  useEffect(() => {
    if (!rangeRingsGroupRef.current || !mapRef.current) return;
    if (showRange) rangeRingsGroupRef.current.addTo(mapRef.current);
    else rangeRingsGroupRef.current.remove();
  }, [showRange]);

  // Update range rings geometry when center, radius, or station changes
  useEffect(() => {
    if (!rangeRingsGroupRef.current || !mapRef.current) return;
    import("leaflet").then((L) => {
      if (!rangeRingsGroupRef.current) return;
      const pivotLat = centerLat || (bbox.lat_max + bbox.lat_min) / 2;
      const pivotLng = centerLng || (bbox.lng_max + bbox.lng_min) / 2;
      populateRangeRings(L, rangeRingsGroupRef.current, pivotLat, pivotLng, radiusKm || 240, stationCode);
    });
  }, [centerLat, centerLng, bbox, radiusKm, stationCode]);

  useEffect(() => {
    if (!mapRef.current) return;
    const pins = [tlMarkerRef.current, trMarkerRef.current, brMarkerRef.current, blMarkerRef.current, quadCenterMarkerRef.current];
    pins.forEach((marker) => {
      if (!marker) return;
      if (showCornerPins) marker.addTo(mapRef.current);
      else marker.remove();
    });
  }, [showCornerPins]);

  // ── Re-center on station change ────────────────────────────────────────────
  useEffect(() => {
    if (!mapRef.current) return;
    const lat = centerLat || (bbox.lat_max + bbox.lat_min) / 2;
    const lng = centerLng || (bbox.lng_max + bbox.lng_min) / 2;
    mapRef.current.setView([lat, lng], 7);
  }, [centerLat, centerLng, bbox]);

  // ── Hide Leaflet imageOverlay in azimuthal mode (canvas overlay replaces it) ─
  useEffect(() => {
    if (!overlayRef.current || !mapRef.current) return;
    if (overlayMode === "azimuthal") {
      overlayRef.current.remove();
    } else {
      overlayRef.current.addTo(mapRef.current);
    }
  }, [overlayMode]);

  // Invalidate map size on mount / tab switch / visibility changes
  useEffect(() => {
    if (!mapRef.current) return;
    const handleResize = () => {
      mapRef.current?.invalidateSize();
    };
    window.addEventListener("resize", handleResize);
    const timer = setTimeout(handleResize, 150);
    return () => {
      window.removeEventListener("resize", handleResize);
      clearTimeout(timer);
    };
  }, [mapReady]);

  return (
    <div className="flex flex-col gap-2">
      {/* Map container with interactive Curtain Swipe divider */}
      <div className="relative rounded-lg overflow-hidden border border-gray-700" style={{ minHeight: 380, height: 380 }}>
        <div
          ref={mapContainerRef}
          className="w-full"
          style={{ width: "100%", height: "380px", minHeight: "380px", zIndex: 0 }}
        />

        {/* Feature ข: Draggable Split-Screen Curtain Divider */}
        {isCurtain && (
          <div
            className="absolute top-0 bottom-0 z-[500] pointer-events-auto flex flex-col items-center cursor-ew-resize select-none"
            style={{ left: `${swipePercent}%`, transform: "translateX(-50%)" }}
            onMouseDown={(e) => {
              e.preventDefault();
              isDraggingSwipeRef.current = true;
              const handleMouseMove = (moveEvent: MouseEvent) => {
                if (!isDraggingSwipeRef.current || !mapContainerRef.current) return;
                const rect = mapContainerRef.current.getBoundingClientRect();
                const x = moveEvent.clientX - rect.left;
                const pct = Math.max(0, Math.min(100, (x / rect.width) * 100));
                setSwipePercent(pct);
              };
              const handleMouseUp = () => {
                isDraggingSwipeRef.current = false;
                window.removeEventListener("mousemove", handleMouseMove);
                window.removeEventListener("mouseup", handleMouseUp);
              };
              window.addEventListener("mousemove", handleMouseMove);
              window.addEventListener("mouseup", handleMouseUp);
            }}
          >
            <div className="w-[3px] h-full bg-cyan-400 shadow-[0_0_10px_rgba(0,220,255,0.9)]" />
            <div className="absolute top-1/2 -translate-y-1/2 bg-gray-900 border-2 border-cyan-400 text-cyan-300 rounded-full w-7 h-7 flex items-center justify-center text-xs font-bold shadow-lg">
              ⇹
            </div>
            <div className="absolute top-2 bg-gray-900/90 text-[10px] text-cyan-200 font-mono px-2 py-0.5 rounded border border-cyan-500 whitespace-nowrap shadow-md">
              Basemap ⇹ Radar ({Math.round(swipePercent)}%)
            </div>
          </div>
        )}
      </div>

      {/* AzimuthalOverlay uses azCalibration (separate from rect calibration) */}
      {overlayMode === "azimuthal" && mapReady && (
        <AzimuthalOverlay
          mapRef={mapRef}
          imageUrl={proxyImageUrl}
          centerLat={centerLat}
          centerLng={centerLng}
          radiusKm={radiusKm}
          centerPixelX={centerPixelX}
          centerPixelY={centerPixelY}
          pixelRadius={crop.width > 0 ? crop.width / 2 : undefined}
          calibration={{
            offset_lat: azCalibration.offset_lat,
            offset_lng: azCalibration.offset_lng,
            scale_lat:  azCalibration.scale_lat,
            scale_lng:  azCalibration.scale_lng,
          }}
          opacity={opacity}
          visible={true}
          isXorBlend={isXor}
          clipPath={isCurtain ? `inset(0 ${100 - swipePercent}% 0 0)` : undefined}
        />
      )}

      {/* ── Controls ──────────────────────────────────────────────────────── */}
      <div className="flex flex-col gap-1.5 text-xs text-gray-400">

        {/* Row 1: Overlay mode toggle + Feature Tools (Curtain Swipe, Difference XOR) + Opacity */}
        <div className="flex items-center gap-3">
          <div className="flex rounded overflow-hidden border border-gray-700 shrink-0">
            <button
              onClick={() => onOverlayModeChange("rectangle")}
              className={`px-2.5 py-1 transition-colors ${
                overlayMode === "rectangle"
                  ? "bg-cyan-900 text-cyan-300"
                  : "text-gray-500 hover:text-gray-300"
              }`}
            >
              ▭ Rect
            </button>
            <button
              onClick={() => onOverlayModeChange("azimuthal")}
              className={`px-2.5 py-1 transition-colors border-l border-gray-700 ${
                overlayMode === "azimuthal"
                  ? "bg-fuchsia-900 text-fuchsia-300"
                  : "text-gray-500 hover:text-gray-300"
              }`}
            >
              ◉ Azimuthal
            </button>
          </div>

          {/* Feature ข: Curtain swipe toggle */}
          <button
            onClick={() => setCurtain(!isCurtain)}
            className={`px-2 py-1 rounded border transition-colors flex items-center gap-1 ${
              isCurtain
                ? "bg-cyan-950 text-cyan-300 border-cyan-500 shadow-sm"
                : "bg-gray-800 text-gray-400 border-gray-700 hover:text-gray-200"
            }`}
            title="เปิด/ปิด แถบรูดเปรียบเทียบซ้าย-ขวา ระหว่างแผนที่กับภาพเรดาร์"
          >
            <span>⇹</span> Curtain Swipe
          </button>

          {/* Feature ค: Difference (XOR) Blend toggle */}
          <button
            onClick={() => setXor(!isXor)}
            className={`px-2 py-1 rounded border transition-colors flex items-center gap-1 ${
              isXor
                ? "bg-amber-950 text-amber-300 border-amber-500 shadow-sm"
                : "bg-gray-800 text-gray-400 border-gray-700 hover:text-gray-200"
            }`}
            title="เปิด/ปิด โหมด Difference (XOR) Blend สำหรับตรวจจับเส้นซ้อน"
          >
            <span>⚡</span> XOR Blend
          </button>

          {/* Opacity slider */}
          <span className="shrink-0 text-gray-500">Opacity</span>
          <input
            type="range"
            min={0.1}
            max={1.0}
            step={0.05}
            value={opacity}
            onChange={(e) => setOpacity(parseFloat(e.target.value))}
            className="flex-1 accent-cyan-400"
          />
          <span className="w-8 text-right tabular-nums">{Math.round(opacity * 100)}%</span>
        </div>

        {/* Row 2: Layer visibility checkboxes */}
        <div className="flex items-center gap-4">
          <span className="shrink-0 text-gray-600">Layers</span>

          <label className="flex items-center gap-1.5 cursor-pointer select-none">
            <input type="checkbox" checked={showOrigBbox}
              onChange={(e) => setShowOrigBbox(e.target.checked)}
              className="accent-gray-400" />
            <span className="inline-block w-4 h-px border-t border-dashed border-gray-400" />
            <span>bbox</span>
          </label>

          <label className="flex items-center gap-1.5 cursor-pointer select-none text-cyan-400">
            <input type="checkbox" checked={showCalRect}
              onChange={(e) => setShowCalRect(e.target.checked)}
              className="accent-cyan-400" />
            <span className="inline-block w-4 h-[2px] bg-cyan-400 rounded" />
            <span>crop frame</span>
          </label>

          <label className="flex items-center gap-1.5 cursor-pointer select-none text-amber-400">
            <input type="checkbox" checked={showFullFrame}
              onChange={(e) => setShowFullFrame(e.target.checked)}
              className="accent-amber-400" />
            <span className="inline-block w-4 h-px border-t border-dashed border-amber-400" />
            <span>full frame</span>
            {!isCropped && (
              <span className="text-[9px] bg-amber-950/80 text-amber-300 border border-amber-800/80 px-1 py-0.2 rounded font-mono">
                image aligned
              </span>
            )}
          </label>

          <label className="flex items-center gap-1.5 cursor-pointer select-none text-amber-400">
            <input type="checkbox" checked={showRange}
              onChange={(e) => setShowRange(e.target.checked)}
              className="accent-amber-400" />
            <span className="inline-block w-4 h-px border-t border-dashed border-amber-400" />
            <span>Rings (60-240km)</span>
          </label>

          <label className="flex items-center gap-1.5 cursor-pointer select-none text-cyan-300">
            <input type="checkbox" checked={showCornerPins}
              onChange={(e) => setShowCornerPins(e.target.checked)}
              className="accent-cyan-400" />
            <span className="inline-block px-1 py-0.2 text-[9px] font-mono border border-cyan-400 rounded">TL</span>
            <span>pins</span>
          </label>
        </div>
      </div>
    </div>
  );
}
