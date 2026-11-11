// frontend/src/app/admin/radar/fine-tune-v2/calibrate/AzimuthalOverlay.tsx
//
// Client-side Azimuthal Equidistant → WGS84 reprojection overlay for Leaflet.
//
// TMD radar images are rendered in Azimuthal Equidistant projection (centered on
// the antenna). A simple ImageOverlay rectangle stretches the image as if it were
// equirectangular — causing edge distortion up to ~30km at 240km range. This component
// correctly maps each map pixel to its true source pixel in the radar image.
//
// Algorithm (inverse mapping, per-pixel):
//   for each screen pixel (sx, sy):
//     1. latLng = map.containerPointToLatLng(sx, sy)
//     2. (dist_km, bearing) = haversine_inverse(antennaCenterLatLng, latLng)
//     3. if dist_km > radiusKm → transparent
//     4. srcX = centerPx + (dist_km / kmPerPx) * sin(bearing)
//        srcY = centerPy - (dist_km / kmPerPx) * cos(bearing)   ← Y flipped
//     5. sample radarImageData at (srcX, srcY) with bilinear interpolation
//
// Usage:
//   <AzimuthalOverlay
//     mapRef={mapRef}
//     imageUrl="/api/v1/admin/radar/proxy-image/kkn240"
//     centerLat={16.43} centerLng={102.83}
//     radiusKm={240}
//     centerPixelX={433} centerPixelY={391}   ← full-image antenna pixel
//     opacity={0.65}
//   />

"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import type L from "leaflet";

export interface CalibrationParams {
  offset_lat: number;  // shift effective antenna center N/S (degrees)
  offset_lng: number;  // shift effective antenna center E/W (degrees)
  scale_lat:  number;  // stretch radar image N/S (1.0 = no change)
  scale_lng:  number;  // stretch radar image E/W (1.0 = no change)
}

export interface AzimuthalOverlayProps {
  mapRef: React.MutableRefObject<L.Map | null>;
  imageUrl: string;          // CORS-proxied URL — must allow canvas pixel access
  centerLat: number;         // antenna latitude (base, before calibration offset)
  centerLng: number;         // antenna longitude (base, before calibration offset)
  radiusKm: number;          // radar range in km
  centerPixelX: number;      // antenna center X in the FULL source image (px)
  centerPixelY: number;      // antenna center Y in the FULL source image (px)
  pixelRadius?: number;      // radar range in source pixels (defaults to crop.width/2 or image boundary)
  calibration?: CalibrationParams; // optional — if provided, applies offset+scale to reprojection
  opacity?: number;
  visible?: boolean;
  isXorBlend?: boolean;
  clipPath?: string;
}

const EARTH_R = 6371; // km

/** Bilinear interpolation of RGBA from ImageData */
function sampleBilinear(
  data: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  sx: number,
  sy: number,
): [number, number, number, number] {
  const x0 = Math.floor(sx);
  const y0 = Math.floor(sy);
  const x1 = Math.min(x0 + 1, imgW - 1);
  const y1 = Math.min(y0 + 1, imgH - 1);
  if (x0 < 0 || y0 < 0 || x0 >= imgW || y0 >= imgH) return [0, 0, 0, 0];
  const fx = sx - x0;
  const fy = sy - y0;

  const i00 = (y0 * imgW + x0) * 4;
  const i10 = (y0 * imgW + x1) * 4;
  const i01 = (y1 * imgW + x0) * 4;
  const i11 = (y1 * imgW + x1) * 4;

  const r = data[i00] * (1 - fx) * (1 - fy) + data[i10] * fx * (1 - fy) + data[i01] * (1 - fx) * fy + data[i11] * fx * fy;
  const g = data[i00 + 1] * (1 - fx) * (1 - fy) + data[i10 + 1] * fx * (1 - fy) + data[i01 + 1] * (1 - fx) * fy + data[i11 + 1] * fx * fy;
  const b = data[i00 + 2] * (1 - fx) * (1 - fy) + data[i10 + 2] * fx * (1 - fy) + data[i01 + 2] * (1 - fx) * fy + data[i11 + 2] * fx * fy;
  const a = data[i00 + 3] * (1 - fx) * (1 - fy) + data[i10 + 3] * fx * (1 - fy) + data[i01 + 3] * (1 - fx) * fy + data[i11 + 3] * fx * fy;
  return [r, g, b, a];
}

/** Load an image and return its ImageData from an offscreen canvas */
async function loadImageData(url: string): Promise<{ data: Uint8ClampedArray; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      const offscreen = document.createElement("canvas");
      offscreen.width = img.naturalWidth;
      offscreen.height = img.naturalHeight;
      const ctx = offscreen.getContext("2d");
      if (!ctx) return reject(new Error("no 2d context"));
      ctx.drawImage(img, 0, 0);
      const imageData = ctx.getImageData(0, 0, img.naturalWidth, img.naturalHeight);
      resolve({ data: imageData.data, width: img.naturalWidth, height: img.naturalHeight });
    };
    img.onerror = () => reject(new Error(`Failed to load ${url}`));
    img.src = url;
  });
}

/**
 * Perform the per-pixel azimuthal reprojection.
 * Returns an ImageData ready to be put onto the output canvas.
 */
function reprojectPixels(
  srcData: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  centerPxX: number,
  centerPxY: number,
  kmPerPx: number,
  centerLat: number,   // effective antenna lat (radians, already includes offset)
  centerLng: number,   // effective antenna lng (radians, already includes offset)
  radiusKm: number,
  destW: number,
  destH: number,
  latLngs: Float64Array,
  opacity: number,
  scaleLat: number,    // N-S stretch (1.0 = no change)
  scaleLng: number,    // E-W stretch (1.0 = no change)
): ImageData {
  const output = new ImageData(destW, destH);
  const out = output.data;
  const sinLat1 = Math.sin(centerLat);
  const cosLat1 = Math.cos(centerLat);

  for (let i = 0; i < destW * destH; i++) {
    const lat2 = latLngs[i * 2];
    const lng2 = latLngs[i * 2 + 1];

    const dlat = lat2 - centerLat;
    const dlng = lng2 - centerLng;
    const sinHalfDlat = Math.sin(dlat / 2);
    const sinHalfDlng = Math.sin(dlng / 2);
    const cosLat2 = Math.cos(lat2);
    const hav = sinHalfDlat * sinHalfDlat + cosLat1 * cosLat2 * sinHalfDlng * sinHalfDlng;
    const dist = 2 * EARTH_R * Math.asin(Math.sqrt(Math.min(1, hav)));

    if (dist > radiusKm) continue;

    const bearing = Math.atan2(
      Math.sin(dlng) * cosLat2,
      cosLat1 * Math.sin(lat2) - sinLat1 * cosLat2 * Math.cos(dlng),
    );

    // Decompose into N-S / E-W km, scale each axis independently.
    // scale > 1 → image appears stretched in that direction (lookup compressed).
    const distLat = dist * Math.cos(bearing); // north-positive km
    const distLng = dist * Math.sin(bearing); // east-positive km
    const srcDy = (distLat / kmPerPx) / scaleLat;
    const srcDx = (distLng / kmPerPx) / scaleLng;

    const srcX = centerPxX + srcDx;
    const srcY = centerPxY - srcDy; // Y flipped (north = up in image)

    if (srcX < 0 || srcX >= srcW - 1 || srcY < 0 || srcY >= srcH - 1) continue;

    const [r, g, b, a] = sampleBilinear(srcData, srcW, srcH, srcX, srcY);
    if (a < 10) continue;

    const idx = i * 4;
    out[idx]     = r;
    out[idx + 1] = g;
    out[idx + 2] = b;
    out[idx + 3] = Math.round(a * opacity);
  }
  return output;
}

export type AzimuthalStatus = "idle" | "loading" | "rendering" | "done" | "error";

export default function AzimuthalOverlay({
  mapRef,
  imageUrl,
  centerLat,
  centerLng,
  radiusKm,
  centerPixelX,
  centerPixelY,
  pixelRadius: propPixelRadius,
  calibration,
  opacity = 0.65,
  visible = true,
  isXorBlend = false,
  clipPath,
}: AzimuthalOverlayProps) {

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const srcCacheRef = useRef<{ url: string; data: Uint8ClampedArray; width: number; height: number } | null>(null);
  const [status, setStatus] = useState<AzimuthalStatus>("idle");

  const render = useCallback(async () => {
    const map = mapRef.current;
    if (!map || !visible) return;

    const container = map.getContainer();
    // Use Leaflet's own size — more reliable than clientWidth before map has fully laid out
    const size = map.getSize();
    const W = size.x;
    const H = size.y;

    // Guard: container not yet laid out (e.g. called before first paint)
    if (W <= 0 || H <= 0) return;

    // Create or resize canvas and inject into Leaflet's overlay pane (z-index above tiles)
    if (!canvasRef.current) {
      const canvas = document.createElement("canvas");
      canvas.style.cssText = "position:absolute;top:0;left:0;pointer-events:none;z-index:400";
      container.appendChild(canvas);
      canvasRef.current = canvas;
    }
    const canvas = canvasRef.current;
    canvas.width = W;
    canvas.height = H;
    canvas.style.display = visible ? "" : "none";


    // Load source image (cached by URL)
    let src = srcCacheRef.current;
    if (!src || src.url !== imageUrl) {
      setStatus("loading");
      try {
        src = { url: imageUrl, ...(await loadImageData(imageUrl)) };
        srcCacheRef.current = src;
      } catch (e) {
        console.error("[AzimuthalOverlay] image load failed", e);
        setStatus("error");
        return;
      }
    }

    setStatus("rendering");

    // Apply calibration offset to effective antenna center
    const DEG_TO_RAD = Math.PI / 180;
    const offsetLat = calibration?.offset_lat ?? 0;
    const offsetLng = calibration?.offset_lng ?? 0;
    const scaleLat  = calibration?.scale_lat  ?? 1;
    const scaleLng  = calibration?.scale_lng  ?? 1;

    const effectiveCenterLatRad = (centerLat + offsetLat) * DEG_TO_RAD;
    const effectiveCenterLngRad = (centerLng + offsetLng) * DEG_TO_RAD;

    // km per source pixel (computed from how many pixels cover the radar radius)
    const pixelRadius = propPixelRadius && propPixelRadius > 0
      ? propPixelRadius
      : Math.min(
          centerPixelX,
          src.width  - centerPixelX,
          centerPixelY,
          src.height - centerPixelY,
        );
    const kmPerPx = radiusKm / pixelRadius;

    // Precompute lat/lng for every destination pixel
    const latLngs = new Float64Array(W * H * 2);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const ll = map.containerPointToLatLng([x, y]);
        const idx = (y * W + x) * 2;
        latLngs[idx]     = ll.lat * DEG_TO_RAD;
        latLngs[idx + 1] = ll.lng * DEG_TO_RAD;
      }
    }

    // Yield so the browser can repaint the "Reprojecting…" badge before we block
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    const imageData = reprojectPixels(
      src.data, src.width, src.height,
      centerPixelX, centerPixelY,
      kmPerPx,
      effectiveCenterLatRad, effectiveCenterLngRad,
      radiusKm,
      W, H,
      latLngs,
      opacity,
      scaleLat,
      scaleLng,
    );

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.putImageData(imageData, 0, 0);
    setStatus("done");
  }, [mapRef, imageUrl, centerLat, centerLng, radiusKm, centerPixelX, centerPixelY, propPixelRadius, calibration, opacity, visible]);


  // Trigger re-render on map move/zoom
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    render();
    map.on("moveend zoomend", render);
    return () => {
      map.off("moveend zoomend", render);
    };
  }, [mapRef, render]);

  // Show/hide
  useEffect(() => {
    if (canvasRef.current) {
      canvasRef.current.style.display = visible ? "" : "none";
    }
    if (visible) render();
  }, [visible, render]);

  // Update canvas blend mode and clip path
  useEffect(() => {
    if (canvasRef.current) {
      canvasRef.current.style.mixBlendMode = isXorBlend ? "difference" : "normal";
      canvasRef.current.style.clipPath = clipPath || "none";
    }
  }, [isXorBlend, clipPath]);

  // Cleanup canvas on unmount
  useEffect(() => {
    return () => {
      canvasRef.current?.remove();
      canvasRef.current = null;
    };
  }, []);

  if (!visible) return null;

  // Status badge
  return (
    <div
      style={{
        position: "absolute",
        top: 8,
        right: 8,
        zIndex: 500,
        pointerEvents: "none",
      }}
    >
      {status === "loading" && (
        <span className="bg-gray-900/80 text-yellow-400 text-xs font-mono px-2 py-1 rounded border border-yellow-700">
          ⟳ Loading image…
        </span>
      )}
      {status === "rendering" && (
        <span className="bg-gray-900/80 text-cyan-400 text-xs font-mono px-2 py-1 rounded border border-cyan-700">
          ⟳ Reprojecting…
        </span>
      )}
      {status === "error" && (
        <span className="bg-gray-900/80 text-red-400 text-xs font-mono px-2 py-1 rounded border border-red-700">
          ✕ Proxy error
        </span>
      )}
      {status === "done" && (
        <span className="bg-gray-900/70 text-green-400 text-xs font-mono px-2 py-1 rounded border border-green-800">
          ✓ Azimuthal
        </span>
      )}
    </div>
  );
}
