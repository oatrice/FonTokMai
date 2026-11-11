/**
 * radarUtils.test.ts
 * Unit tests for @/lib/radarUtils — shared colour utilities (M5 fix).
 * These guard against regressions in getDbzColor and getStatusColor.
 */
import { getDbzColor, getStatusColor } from "@/lib/radarUtils";

// ── getDbzColor ────────────────────────────────────────────────────────────────

describe("getDbzColor", () => {
  it("returns cyan (#06b6d4) for dBZ below 20", () => {
    expect(getDbzColor(0)).toBe("#06b6d4");
    expect(getDbzColor(19)).toBe("#06b6d4");
    expect(getDbzColor(-5)).toBe("#06b6d4");
  });

  it("returns green (#22c55e) for dBZ 20-29 (Light rain boundary)", () => {
    expect(getDbzColor(20)).toBe("#22c55e");
    expect(getDbzColor(25)).toBe("#22c55e");
    expect(getDbzColor(29)).toBe("#22c55e");
  });

  it("returns yellow (#eab308) for dBZ 30-39 (Moderate rain boundary)", () => {
    expect(getDbzColor(30)).toBe("#eab308");
    expect(getDbzColor(35)).toBe("#eab308");
    expect(getDbzColor(39)).toBe("#eab308");
  });

  it("returns orange (#f97316) for dBZ 40-49 (Heavy rain boundary)", () => {
    expect(getDbzColor(40)).toBe("#f97316");
    expect(getDbzColor(45)).toBe("#f97316");
    expect(getDbzColor(49)).toBe("#f97316");
  });

  it("returns red (#ef4444) for dBZ >= 50 (Severe rain boundary)", () => {
    expect(getDbzColor(50)).toBe("#ef4444");
    expect(getDbzColor(65)).toBe("#ef4444");
    expect(getDbzColor(999)).toBe("#ef4444");
  });

  it("handles exact boundary values correctly (no off-by-one)", () => {
    // Boundary crossings — these are the most common regression sites
    expect(getDbzColor(19)).toBe("#06b6d4"); // just below light
    expect(getDbzColor(20)).toBe("#22c55e"); // exactly light
    expect(getDbzColor(29)).toBe("#22c55e"); // just below moderate
    expect(getDbzColor(30)).toBe("#eab308"); // exactly moderate
    expect(getDbzColor(39)).toBe("#eab308"); // just below heavy
    expect(getDbzColor(40)).toBe("#f97316"); // exactly heavy
    expect(getDbzColor(49)).toBe("#f97316"); // just below severe
    expect(getDbzColor(50)).toBe("#ef4444"); // exactly severe
  });
});

// ── getStatusColor ─────────────────────────────────────────────────────────────

describe("getStatusColor", () => {
  it("returns emerald colours for 'online' status", () => {
    const c = getStatusColor("online");
    expect(c.stroke).toBe("#10b981");
    expect(c.fill).toBe("#059669");
    expect(c.bg).toContain("emerald");
  });

  it("returns amber colours for 'delayed' status", () => {
    const c = getStatusColor("delayed");
    expect(c.stroke).toBe("#f59e0b");
    expect(c.fill).toBe("#d97706");
    expect(c.bg).toContain("amber");
  });

  it("returns red colours for 'offline' status", () => {
    const c = getStatusColor("offline");
    expect(c.stroke).toBe("#ef4444");
    expect(c.fill).toBe("#dc2626");
    expect(c.bg).toContain("red");
  });

  it("returns red colours for unknown/empty status (safe default)", () => {
    expect(getStatusColor("").stroke).toBe("#ef4444");
    expect(getStatusColor("unknown").stroke).toBe("#ef4444");
    expect(getStatusColor("maintenance").stroke).toBe("#ef4444");
  });

  it("returns all three required keys: stroke, fill, bg", () => {
    for (const status of ["online", "delayed", "offline", ""]) {
      const c = getStatusColor(status);
      expect(c).toHaveProperty("stroke");
      expect(c).toHaveProperty("fill");
      expect(c).toHaveProperty("bg");
    }
  });

  it("bg string is valid Tailwind utility classes (non-empty string)", () => {
    for (const status of ["online", "delayed", "offline"]) {
      const c = getStatusColor(status);
      expect(typeof c.bg).toBe("string");
      expect(c.bg.length).toBeGreaterThan(0);
    }
  });
});

// ── calcCalibratedBounds & calcFullFrameBounds ─────────────────────────────────

import {
  calcCalibratedBounds,
  calcFullFrameBounds,
  clampCropBounds,
  getCropSliderLimits,
  calcNormalizedCrop,
  generateKotlinSnippet,
} from "@/app/admin/radar/fine-tune-v2/calibrate/RadarCalibrationMap";

describe("calcFullFrameBounds", () => {
  const mockBbox = {
    lat_max: 18.59,
    lng_min: 100.67,
    lat_min: 14.27,
    lng_max: 104.99,
  };
  const mockCal = {
    offset_lat: 0.0,
    offset_lng: 0.0,
    scale_lat: 1.0,
    scale_lng: 1.0,
  };
  const mockCrop = {
    x: 71,
    y: 29,
    width: 724,
    height: 724,
  };

  it("calculates calibrated bounds correctly for identity calibration", () => {
    const cb = calcCalibratedBounds(mockBbox, 16.43, 102.83, mockCal);
    expect(cb.latMax).toBeCloseTo(18.59, 2);
    expect(cb.latMin).toBeCloseTo(14.27, 2);
    expect(cb.lngMax).toBeCloseTo(104.99, 2);
    expect(cb.lngMin).toBeCloseTo(100.67, 2);
  });

  it("expands full frame bounds beyond crop bounds when crop is defined", () => {
    const cb = calcCalibratedBounds(mockBbox, 16.43, 102.83, mockCal);
    const fb = calcFullFrameBounds(cb, mockCrop);

    // Full frame extends west (smaller lngMin) because x=71 px is cropped on the left
    expect(fb.lngMin).toBeLessThan(cb.lngMin);
    // Full frame extends north (larger latMax) because y=29 px is cropped at the top
    expect(fb.latMax).toBeGreaterThan(cb.latMax);
    // Full frame total span is 800/724 times the crop span
    const cropSpanLng = cb.lngMax - cb.lngMin;
    const fullSpanLng = fb.lngMax - fb.lngMin;
    expect(fullSpanLng).toBeCloseTo(cropSpanLng * (800 / 724), 3);
  });

  it("returns identical bounds if crop width/height are 0", () => {
    const cb = calcCalibratedBounds(mockBbox, 16.43, 102.83, mockCal);
    const fb = calcFullFrameBounds(cb, { x: 0, y: 0, width: 0, height: 0 });
    expect(fb.latMin).toBe(cb.latMin);
    expect(fb.latMax).toBe(cb.latMax);
    expect(fb.lngMin).toBe(cb.lngMin);
    expect(fb.lngMax).toBe(cb.lngMax);
  });
});

// ── clampCropBounds & getCropSliderLimits ────────────────────────────────────

describe("clampCropBounds & getCropSliderLimits", () => {
  it("keeps valid crop boundaries within 800x800", () => {
    const valid = { x: 72, y: 28, width: 728, height: 728 };
    const clamped = clampCropBounds(valid);
    expect(clamped).toEqual({ x: 72, y: 28, width: 728, height: 728 });
  });

  it("clamps negative x and y to 0", () => {
    const negative = { x: -50, y: -20, width: 700, height: 700 };
    const clamped = clampCropBounds(negative);
    expect(clamped.x).toBe(0);
    expect(clamped.y).toBe(0);
    expect(clamped.width).toBe(700);
    expect(clamped.height).toBe(700);
  });

  it("prevents crop rectangle from exceeding image boundaries (x + width <= 800)", () => {
    const overflow = { x: 200, y: 150, width: 700, height: 750 };
    const clamped = clampCropBounds(overflow, 800, 800);
    expect(clamped.x).toBe(200);
    expect(clamped.width).toBe(600); // 800 - 200
    expect(clamped.y).toBe(150);
    expect(clamped.height).toBe(650); // 800 - 150
  });

  it("enforces minimum dimension of 50px", () => {
    const tooSmall = { x: 795, y: 795, width: 0, height: -5 };
    const clamped = clampCropBounds(tooSmall, 800, 800);
    expect(clamped.width).toBeGreaterThanOrEqual(50);
    expect(clamped.height).toBeGreaterThanOrEqual(50);
    expect(clamped.x + clamped.width).toBeLessThanOrEqual(800);
    expect(clamped.y + clamped.height).toBeLessThanOrEqual(800);
  });

  it("calculates dynamic slider limits that stop exactly at image borders", () => {
    // When width is 724, cropX can only move from 0 to (800 - 724 = 76)
    const limits1 = getCropSliderLimits({ x: 71, y: 29, width: 724, height: 724 }, 800, 800);
    expect(limits1.maxX).toBe(76);
    expect(limits1.maxY).toBe(76);
    expect(limits1.maxWidth).toBe(729); // 800 - 71
    expect(limits1.maxHeight).toBe(771); // 800 - 29

    // When cropX is 100, cropWidth can only expand up to 700
    const limits2 = getCropSliderLimits({ x: 100, y: 50, width: 500, height: 500 }, 800, 800);
    expect(limits2.maxX).toBe(300); // 800 - 500
    expect(limits2.maxY).toBe(300); // 800 - 500
    expect(limits2.maxWidth).toBe(700); // 800 - 100
    expect(limits2.maxHeight).toBe(750); // 800 - 50
  });
});

describe("generateKotlinSnippet", () => {
  const mockStation = {
    code: "kkn240",
    name: "Khon Kaen / ขอนแก่น",
    static_image_url: "https://weather.tmd.go.th/kkn/kkn240.png",
    center_lat: 16.43,
    center_lng: 102.83,
    radius_km: 240,
    bbox: {
      lat_max: 18.59,
      lng_min: 100.67,
      lat_min: 14.27,
      lng_max: 104.99,
    },
    static_crop: {
      x: 71,
      y: 29,
      width: 724,
      height: 724,
    },
    projection_type: "azimuthal",
    is_active: true,
    calibration: { offset_lat: 0, offset_lng: 0, scale_lat: 1, scale_lng: 1 },
  };

  it("generates snippet using custom crop override if provided", () => {
    const customCrop = { x: 80, y: 35, width: 710, height: 705 };
    const snippet = generateKotlinSnippet(
      mockStation,
      { offset_lat: 0.005, offset_lng: -0.002, scale_lat: 1.01, scale_lng: 0.99 },
      undefined,
      customCrop
    );

    expect(snippet).toContain('code = "kkn240",');
    expect(snippet).toContain("cropX = 80,");
    expect(snippet).toContain("cropY = 35,");
    expect(snippet).toContain("cropWidth = 710,");
    expect(snippet).toContain("cropHeight = 705,");
    expect(snippet).toContain("offsetLat = 0.0050,");
    expect(snippet).toContain("imageCrop = RadarImageCropSpec(");
    expect(snippet).toContain("staticCrop = NormalizedRect(0.1000, 0.0438, 0.9875, 0.9250)");
  });
});

describe("calcNormalizedCrop", () => {
  it("calculates exact normalized 0.0..1.0 bounds for standard 800x800 radar images", () => {
    // kkn240 standard crop: x=71, y=29, w=724, h=724
    // x0 = 71/800 = 0.08875 -> 0.0888
    // y0 = 29/800 = 0.03625 -> 0.0363
    // x1 = (71+724)/800 = 795/800 = 0.99375 -> 0.9938
    // y1 = (29+724)/800 = 753/800 = 0.94125 -> 0.9413
    const norm = calcNormalizedCrop({ x: 71, y: 29, width: 724, height: 724 }, 800, 800, "kkn240");
    expect(norm.x0).toBe(0.0888);
    expect(norm.y0).toBe(0.0363);
    expect(norm.x1).toBe(0.9938);
    expect(norm.y1).toBe(0.9413);
    expect(norm.formatted).toBe("NormalizedRect(0.0888, 0.0363, 0.9938, 0.9413)");
    expect(norm.catalogEntry).toContain('"kkn240" to RadarImageCropSpec(');
    expect(norm.catalogEntry).toContain("staticCrop = NormalizedRect(0.0888, 0.0363, 0.9938, 0.9413)");
  });

  it("handles full-frame 0,0,800,800 without distortion", () => {
    const norm = calcNormalizedCrop({ x: 0, y: 0, width: 800, height: 800 }, 800, 800, "full");
    expect(norm.x0).toBe(0.0);
    expect(norm.y0).toBe(0.0);
    expect(norm.x1).toBe(1.0);
    expect(norm.y1).toBe(1.0);
    expect(norm.formatted).toBe("NormalizedRect(0.0000, 0.0000, 1.0000, 1.0000)");
  });
});
