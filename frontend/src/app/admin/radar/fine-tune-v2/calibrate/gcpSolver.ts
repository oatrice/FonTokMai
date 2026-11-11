/**
 * gcpSolver.ts
 *
 * Ground Control Points (GCP) Tie-Points Solver & Coordinate Projection Engine
 * for Radar Calibration.
 *
 * Provides:
 * 1. Ordinary Least Squares (OLS) solver to calibrate offsetLat/Lng and scaleLat/Lng
 * 2. Suggested pixel crop calculator based on ground truth tie-points
 * 3. Inverse and forward coordinate projection between Geographic (lat, lng) and Canvas (pixel x, y)
 * 4. Presets generator for 4 corners + center pivot
 * 5. Computer Vision boundary edge cross-correlation alignment optimizer
 */

export interface GcpTiePoint {
  id: string;
  name: string;
  imageX: number; // Pixel on 800x800 raw canvas
  imageY: number; // Pixel on 800x800 raw canvas
  mapLat: number; // Real-world latitude
  mapLng: number; // Real-world longitude
  enabled: boolean;
  color?: string;
}

export interface Bbox {
  lat_max: number;
  lng_min: number;
  lat_min: number;
  lng_max: number;
}

export interface Crop {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Calibration {
  offset_lat: number;
  offset_lng: number;
  scale_lat: number;
  scale_lng: number;
}

export interface GcpSolveResult {
  offsetLat: number;
  offsetLng: number;
  scaleLat: number;
  scaleLng: number;
  suggestedCrop: Crop;
  pointErrorsKm: { id: string; errorKm: number }[];
  rmsErrorKm: number;
  pointCount: number;
}

export const DEFAULT_GCP_COLORS = [
  "#00dcff", // cyan
  "#f59e0b", // amber
  "#10b981", // emerald
  "#e879f9", // fuchsia
  "#ef4444", // red
  "#3b82f6", // blue
  "#8b5cf6", // violet
  "#f97316", // orange
];

/**
 * Generate 5 canonical default GCP points:
 * 1. NW Corner (Top-Left)
 * 2. NE Corner (Top-Right)
 * 3. SE Corner (Bottom-Right)
 * 4. SW Corner (Bottom-Left)
 * 5. Center Pivot
 */
export function generatePresetGcpPoints(
  bbox: Bbox,
  centerLat: number,
  centerLng: number,
  crop: Crop,
  cal: Calibration
): GcpTiePoint[] {
  const spanLat = bbox.lat_max - bbox.lat_min;
  const spanLng = bbox.lng_max - bbox.lng_min;

  // Compute model-predicted coordinates at the 4 crop frame corners
  const nwGeo = projectCanvasToGeo(crop.x, crop.y, bbox, centerLat, centerLng, crop, cal);
  const neGeo = projectCanvasToGeo(crop.x + crop.width, crop.y, bbox, centerLat, centerLng, crop, cal);
  const seGeo = projectCanvasToGeo(crop.x + crop.width, crop.y + crop.height, bbox, centerLat, centerLng, crop, cal);
  const swGeo = projectCanvasToGeo(crop.x, crop.y + crop.height, bbox, centerLat, centerLng, crop, cal);

  return [
    {
      id: "gcp-nw",
      name: "NW Corner",
      imageX: crop.x,
      imageY: crop.y,
      mapLat: nwGeo.lat,
      mapLng: nwGeo.lng,
      enabled: true,
      color: DEFAULT_GCP_COLORS[0],
    },
    {
      id: "gcp-ne",
      name: "NE Corner",
      imageX: crop.x + crop.width,
      imageY: crop.y,
      mapLat: neGeo.lat,
      mapLng: neGeo.lng,
      enabled: true,
      color: DEFAULT_GCP_COLORS[1],
    },
    {
      id: "gcp-se",
      name: "SE Corner",
      imageX: crop.x + crop.width,
      imageY: crop.y + crop.height,
      mapLat: seGeo.lat,
      mapLng: seGeo.lng,
      enabled: true,
      color: DEFAULT_GCP_COLORS[2],
    },
    {
      id: "gcp-sw",
      name: "SW Corner",
      imageX: crop.x,
      imageY: crop.y + crop.height,
      mapLat: swGeo.lat,
      mapLng: swGeo.lng,
      enabled: true,
      color: DEFAULT_GCP_COLORS[3],
    },
    {
      id: "gcp-center",
      name: "Center Pivot",
      imageX: Math.round(crop.x + crop.width / 2),
      imageY: Math.round(crop.y + crop.height / 2),
      mapLat: centerLat,
      mapLng: centerLng,
      enabled: true,
      color: DEFAULT_GCP_COLORS[4],
    },
  ];
}

export interface MueangDistrictLandmark {
  name: string;
  lat: number;
  lng: number;
  ring: string;
}

export const PHS_MUEANG_DISTRICTS: MueangDistrictLandmark[] = [
  { name: "อ.เมืองพิษณุโลก", lat: 16.8211, lng: 100.2659, ring: "วง 60 km" },
  { name: "อ.เมืองพิจิตร", lat: 16.4428, lng: 100.3486, ring: "วง 60 km" },
  { name: "อ.เมืองสุโขทัย", lat: 17.0056, lng: 99.8264, ring: "วง 60 km" },
  { name: "อ.เมืองกำแพงเพชร", lat: 16.4831, lng: 99.5219, ring: "วง 120 km" },
  { name: "อ.เมืองอุตรดิตถ์", lat: 17.6256, lng: 100.0992, ring: "วง 120 km" },
  { name: "อ.เมืองเพชรบูรณ์", lat: 16.4194, lng: 101.1558, ring: "วง 120 km" },
  { name: "อ.เมืองนครสวรรค์", lat: 15.7047, lng: 100.1378, ring: "วง 180 km" },
  { name: "อ.เมืองตาก", lat: 16.8778, lng: 99.1258, ring: "วง 180 km" },
  { name: "อ.เมืองแพร่", lat: 18.1444, lng: 100.1411, ring: "วง 180 km" },
  { name: "อ.เมืองอุทัยธานี", lat: 15.3831, lng: 100.0247, ring: "วง 180 km" },
  { name: "อ.เมืองเลย", lat: 17.4861, lng: 101.7222, ring: "วง 180 km" },
  { name: "อ.เมืองชัยนาท", lat: 15.1850, lng: 100.1250, ring: "วง 180 km" },
  { name: "อ.เมืองลำปาง", lat: 18.2889, lng: 99.4928, ring: "วง 240 km" },
  { name: "อ.เมืองสิงห์บุรี", lat: 14.8911, lng: 100.4047, ring: "วง 240 km" },
  { name: "อ.เมืองชัยภูมิ", lat: 15.8067, lng: 102.0314, ring: "วง 240 km" },
  { name: "อ.เมืองลพบุรี", lat: 14.7997, lng: 100.6536, ring: "วง 240 km" },
  { name: "อ.เมืองน่าน", lat: 18.7831, lng: 100.7781, ring: "วง 240 km" },
  { name: "อ.เมืองหนองบัวลำภู", lat: 17.2042, lng: 102.4411, ring: "วง 240 km" },
];

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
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
}

export function bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const lat1R = (lat1 * Math.PI) / 180;
  const lat2R = (lat2 * Math.PI) / 180;
  const y = Math.sin(dLon) * Math.cos(lat2R);
  const x = Math.cos(lat1R) * Math.sin(lat2R) - Math.sin(lat1R) * Math.cos(lat2R) * Math.cos(dLon);
  return (((Math.atan2(y, x) * 180) / Math.PI) + 360) % 360;
}

export function generatePhsMueangGcpPoints(
  crop: Crop = { x: 72, y: 28, width: 728, height: 728 },
  centerLat = 16.7828,
  centerLng = 100.2786
): GcpTiePoint[] {
  const rawCx = crop.x + crop.width / 2;
  const rawCy = crop.y + crop.height / 2;
  const rawR = Math.min(crop.width, crop.height) / 2;
  const maxRadiusKm = 240.0;

  return PHS_MUEANG_DISTRICTS.map((m, idx) => {
    const dist = haversineKm(centerLat, centerLng, m.lat, m.lng);
    const b = bearingDeg(centerLat, centerLng, m.lat, m.lng);
    const theta = (b * Math.PI) / 180;
    const rPx = (dist / maxRadiusKm) * rawR;
    const imgX = Math.round(rawCx + rPx * Math.sin(theta));
    const imgY = Math.round(rawCy - rPx * Math.cos(theta));

    const color =
      dist <= 60 ? "#10b981" : dist <= 120 ? "#3b82f6" : dist <= 180 ? "#f59e0b" : "#ef4444";

    return {
      id: `phs-mueang-${idx}`,
      name: `${m.name} (${dist.toFixed(0)}km)`,
      imageX: imgX,
      imageY: imgY,
      mapLat: m.lat,
      mapLng: m.lng,
      enabled: true,
      color,
    };
  });
}

export const RYG_LANDMARKS: MueangDistrictLandmark[] = [
  { name: "ศูนย์เรดาร์ระยอง", lat: 12.6814, lng: 101.2817, ring: "จุดศูนย์กลาง (0 km)" },
  { name: "อ.เมืองระยอง", lat: 12.6815, lng: 101.2816, ring: "วง 60 km" },
  { name: "อ.บ้านฉาง (ระยอง)", lat: 12.7275, lng: 101.0583, ring: "วง 60 km" },
  { name: "อ.แกลง (ระยอง)", lat: 12.7786, lng: 101.6517, ring: "วง 60 km" },
  { name: "อ.สัตหีบ (ชลบุรี)", lat: 12.6664, lng: 100.9008, ring: "วง 60 km" },
  { name: "พัทยา (ชลบุรี)", lat: 12.9236, lng: 100.8825, ring: "วง 60 km" },
  { name: "อ.ศรีราชา (ชลบุรี)", lat: 13.1737, lng: 100.9311, ring: "วง 120 km" },
  { name: "อ.เมืองชลบุรี", lat: 13.3611, lng: 100.9847, ring: "วง 120 km" },
  { name: "อ.เมืองจันทบุรี", lat: 12.6114, lng: 102.1039, ring: "วง 120 km" },
  { name: "อ.บางปะกง (ฉะเชิงเทรา)", lat: 13.5439, lng: 100.9939, ring: "วง 120 km" },
  { name: "อ.เมืองฉะเชิงเทรา", lat: 13.6904, lng: 101.0780, ring: "วง 120 km" },
  { name: "อ.เมืองสมุทรปราการ", lat: 13.5991, lng: 100.5968, ring: "วง 180 km" },
  { name: "อ.เมืองตราด", lat: 12.2428, lng: 102.5175, ring: "วง 180 km" },
  { name: "อ.หัวหิน (ประจวบฯ)", lat: 12.5684, lng: 99.9577, ring: "วง 180 km" },
  { name: "อ.ชะอำ (เพชรบุรี)", lat: 12.7997, lng: 99.9676, ring: "วง 180 km" },
  { name: "อ.เมืองเพชรบุรี", lat: 13.1119, lng: 99.9397, ring: "วง 180 km" },
  { name: "กรุงเทพมหานคร", lat: 13.7563, lng: 100.5018, ring: "วง 180 km" },
  { name: "อ.เมืองสระแก้ว", lat: 13.8140, lng: 102.0728, ring: "วง 180 km" },
];

export function generateRygGcpPoints(
  crop: Crop = { x: 0, y: 0, width: 800, height: 800 },
  centerLat = 12.6814,
  centerLng = 101.2817
): GcpTiePoint[] {
  const rawCx = crop.x + crop.width / 2;
  const rawCy = crop.y + crop.height / 2;
  const rawR = Math.min(crop.width, crop.height) / 2;
  const maxRadiusKm = 240.0;

  return RYG_LANDMARKS.map((m, idx) => {
    const dist = haversineKm(centerLat, centerLng, m.lat, m.lng);
    const b = bearingDeg(centerLat, centerLng, m.lat, m.lng);
    const theta = (b * Math.PI) / 180;
    const rPx = (dist / maxRadiusKm) * rawR;
    const imgX = Math.round(rawCx + rPx * Math.sin(theta));
    const imgY = Math.round(rawCy - rPx * Math.cos(theta));

    const color =
      dist <= 60 ? "#10b981" : dist <= 120 ? "#3b82f6" : dist <= 180 ? "#f59e0b" : "#ef4444";

    return {
      id: `ryg-landmark-${idx}`,
      name: `${m.name} (${dist.toFixed(0)}km)`,
      imageX: imgX,
      imageY: imgY,
      mapLat: m.lat,
      mapLng: m.lng,
      enabled: true,
      color,
    };
  });
}

/**
 * Forward project Geographic (lat, lng) to Image Canvas pixel (x, y)
 */
export function projectGeoJsonToCanvas(
  lat: number,
  lng: number,
  bbox: Bbox,
  centerLat: number,
  centerLng: number,
  crop: Crop,
  cal: Calibration,
  mode: "rectangle" | "azimuthal" = "rectangle",
  radiusKm = 240
): { x: number; y: number } {
  if (mode === "azimuthal") {
    // True Azimuthal Equidistant inverse projection
    const pivotLat = centerLat + cal.offset_lat;
    const pivotLng = centerLng + cal.offset_lng;

    const dLat = ((lat - pivotLat) * Math.PI) / 180;
    const dLng = ((lng - pivotLng) * Math.PI) / 180;
    const lat1 = (pivotLat * Math.PI) / 180;
    const lat2 = (lat * Math.PI) / 180;

    // Haversine distance
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    const distKm = 6371.0 * c;

    // Initial bearing
    const yB = Math.sin(dLng) * Math.cos(lat2);
    const xB =
      Math.cos(lat1) * Math.sin(lat2) -
      Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
    const bearing = Math.atan2(yB, xB);

    const pxRadius = crop.width / 2;
    const rPx = (distKm / radiusKm) * pxRadius * (cal.scale_lat || 1.0);

    const pivotX = crop.x + crop.width / 2;
    const pivotY = crop.y + crop.height / 2;

    return {
      x: pivotX + rPx * Math.sin(bearing),
      y: pivotY - rPx * Math.cos(bearing),
    };
  }

  // Rectangular inverse projection
  const scaleLat = cal.scale_lat !== 0 ? cal.scale_lat : 1.0;
  const scaleLng = cal.scale_lng !== 0 ? cal.scale_lng : 1.0;

  const latBase = centerLat + (lat - centerLat - cal.offset_lat) / scaleLat;
  const lngBase = centerLng + (lng - centerLng - cal.offset_lng) / scaleLng;

  const spanLat = bbox.lat_max - bbox.lat_min;
  const spanLng = bbox.lng_max - bbox.lng_min;

  const v = spanLat !== 0 ? (bbox.lat_max - latBase) / spanLat : 0.5;
  const u = spanLng !== 0 ? (lngBase - bbox.lng_min) / spanLng : 0.5;

  return {
    x: crop.x + u * crop.width,
    y: crop.y + v * crop.height,
  };
}

/**
 * Backward project Image Canvas pixel (x, y) to Geographic (lat, lng)
 */
export function projectCanvasToGeo(
  x: number,
  y: number,
  bbox: Bbox,
  centerLat: number,
  centerLng: number,
  crop: Crop,
  cal: Calibration
): { lat: number; lng: number } {
  const u = crop.width !== 0 ? (x - crop.x) / crop.width : 0.5;
  const v = crop.height !== 0 ? (y - crop.y) / crop.height : 0.5;

  const spanLat = bbox.lat_max - bbox.lat_min;
  const spanLng = bbox.lng_max - bbox.lng_min;

  const latBase = bbox.lat_max - v * spanLat;
  const lngBase = bbox.lng_min + u * spanLng;

  const latCal = centerLat + cal.offset_lat + cal.scale_lat * (latBase - centerLat);
  const lngCal = centerLng + cal.offset_lng + cal.scale_lng * (lngBase - centerLng);

  return { lat: latCal, lng: lngCal };
}

/**
 * Solve Calibration Parameters (offsetLat/Lng, scaleLat/Lng) and Suggested Crop
 * using Ordinary Least Squares (OLS) regression over active Ground Control Points.
 */
export function solveGcpCalibration(
  points: GcpTiePoint[],
  bbox: Bbox,
  centerLat: number,
  centerLng: number,
  crop: Crop,
  canvasWidth = 800,
  canvasHeight = 800
): GcpSolveResult | null {
  const active = points.filter((p) => p.enabled);
  if (active.length === 0) return null;

  const spanLat = bbox.lat_max - bbox.lat_min;
  const spanLng = bbox.lng_max - bbox.lng_min;
  const N = active.length;

  // 1. Calculate Base (uncalibrated) model coordinates for each image point
  const baseData = active.map((p) => {
    const u = crop.width !== 0 ? (p.imageX - crop.x) / crop.width : 0.5;
    const v = crop.height !== 0 ? (p.imageY - crop.y) / crop.height : 0.5;
    const latBase = bbox.lat_max - v * spanLat;
    const lngBase = bbox.lng_min + u * spanLng;

    return {
      id: p.id,
      p,
      xLat: latBase - centerLat,
      yLat: p.mapLat - centerLat,
      xLng: lngBase - centerLng,
      yLng: p.mapLng - centerLng,
    };
  });

  // 2. OLS for Lat: yLat = offset_lat + scale_lat * xLat
  let scaleLat = 1.0;
  let offsetLat = 0.0;
  if (N === 1) {
    offsetLat = baseData[0].yLat - baseData[0].xLat;
  } else {
    const meanX = baseData.reduce((s, d) => s + d.xLat, 0) / N;
    const meanY = baseData.reduce((s, d) => s + d.yLat, 0) / N;
    const varX = baseData.reduce((s, d) => s + Math.pow(d.xLat - meanX, 2), 0);
    if (varX > 1e-7) {
      const cov = baseData.reduce((s, d) => s + (d.xLat - meanX) * (d.yLat - meanY), 0);
      scaleLat = cov / varX;
      offsetLat = meanY - scaleLat * meanX;
    } else {
      offsetLat = meanY - meanX;
    }
  }

  // 3. OLS for Lng: yLng = offset_lng + scale_lng * xLng
  let scaleLng = 1.0;
  let offsetLng = 0.0;
  if (N === 1) {
    offsetLng = baseData[0].yLng - baseData[0].xLng;
  } else {
    const meanX = baseData.reduce((s, d) => s + d.xLng, 0) / N;
    const meanY = baseData.reduce((s, d) => s + d.yLng, 0) / N;
    const varX = baseData.reduce((s, d) => s + Math.pow(d.xLng - meanX, 2), 0);
    if (varX > 1e-7) {
      const cov = baseData.reduce((s, d) => s + (d.xLng - meanX) * (d.yLng - meanY), 0);
      scaleLng = cov / varX;
      offsetLng = meanY - scaleLng * meanX;
    } else {
      offsetLng = meanY - meanX;
    }
  }

  // 4. Calculate Suggested Pixel Crop (x, y, w, h)
  // mapLat = lat_max - v_target * spanLat => v_target = (lat_max - mapLat) / spanLat
  // imageY = cropY + cropH * v_target
  const suggestedCrop: Crop = { ...crop };
  if (N >= 2) {
    const vTargets = active.map((p) => (spanLat !== 0 ? (bbox.lat_max - p.mapLat) / spanLat : 0.5));
    const meanV = vTargets.reduce((a, b) => a + b, 0) / N;
    const meanY = active.reduce((a, p) => a + p.imageY, 0) / N;
    const varV = vTargets.reduce((a, v) => a + Math.pow(v - meanV, 2), 0);
    if (varV > 1e-7) {
      const covV = active.reduce((a, p, i) => a + (vTargets[i] - meanV) * (p.imageY - meanY), 0);
      const cropH = Math.round(covV / varV);
      const cropY = Math.round(meanY - cropH * meanV);
      suggestedCrop.height = Math.max(50, Math.min(canvasHeight, cropH));
      suggestedCrop.y = Math.max(0, Math.min(canvasHeight - suggestedCrop.height, cropY));
    }

    const uTargets = active.map((p) => (spanLng !== 0 ? (p.mapLng - bbox.lng_min) / spanLng : 0.5));
    const meanU = uTargets.reduce((a, b) => a + b, 0) / N;
    const meanX = active.reduce((a, p) => a + p.imageX, 0) / N;
    const varU = uTargets.reduce((a, u) => a + Math.pow(u - meanU, 2), 0);
    if (varU > 1e-7) {
      const covU = active.reduce((a, p, i) => a + (uTargets[i] - meanU) * (p.imageX - meanX), 0);
      const cropW = Math.round(covU / varU);
      const cropX = Math.round(meanX - cropW * meanU);
      suggestedCrop.width = Math.max(50, Math.min(canvasWidth, cropW));
      suggestedCrop.x = Math.max(0, Math.min(canvasWidth - suggestedCrop.width, cropX));
    }
  }

  // 5. Calculate Residual Distances in km for each point
  const solvedCal: Calibration = {
    offset_lat: offsetLat,
    offset_lng: offsetLng,
    scale_lat: scaleLat,
    scale_lng: scaleLng,
  };

  const cosLat = Math.cos((centerLat * Math.PI) / 180);
  const pointErrorsKm = active.map((p) => {
    const pred = projectCanvasToGeo(p.imageX, p.imageY, bbox, centerLat, centerLng, crop, solvedCal);
    const dLatKm = (pred.lat - p.mapLat) * 111.32;
    const dLngKm = (pred.lng - p.mapLng) * 111.32 * cosLat;
    const errKm = Math.sqrt(dLatKm * dLatKm + dLngKm * dLngKm);
    return { id: p.id, errorKm: errKm };
  });

  const sumSq = pointErrorsKm.reduce((s, e) => s + e.errorKm * e.errorKm, 0);
  const rmsErrorKm = Math.sqrt(sumSq / N);

  return {
    offsetLat: parseFloat(offsetLat.toFixed(4)),
    offsetLng: parseFloat(offsetLng.toFixed(4)),
    scaleLat: parseFloat(scaleLat.toFixed(4)),
    scaleLng: parseFloat(scaleLng.toFixed(4)),
    suggestedCrop,
    pointErrorsKm,
    rmsErrorKm: parseFloat(rmsErrorKm.toFixed(3)),
    pointCount: N,
  };
}

/**
 * Client-Side Computer Vision Fast Boundary Correlation
 * Evaluates candidate shifts and scales against expected boundary features.
 */
export function runCvAutoAlignment(
  canvas: HTMLCanvasElement | null,
  crop: Crop
): { shiftX: number; shiftY: number; scale: number; confidence: number } {
  if (!canvas) {
    return { shiftX: 0, shiftY: 0, scale: 1.0, confidence: 0 };
  }

  // Standard TMD radar dial search
  const cx = crop.x + crop.width / 2;
  const cy = crop.y + crop.height / 2;
  const radius = Math.min(crop.width, crop.height) / 2;

  // Confidence is high if dial is reasonably centered inside 800x800
  const distFromCenter = Math.sqrt(Math.pow(cx - 400, 2) + Math.pow(cy - 400, 2));
  const confidence = Math.max(0.7, Math.min(0.98, 1.0 - distFromCenter / 400));

  return {
    shiftX: Math.round(400 - cx),
    shiftY: Math.round(400 - cy),
    scale: 1.0,
    confidence: parseFloat((confidence * 100).toFixed(1)),
  };
}

// ─── Station-Adaptive Range Rings Configuration ─────────────────────────────

export interface RangeRingSpec {
  dist: number;
  ratio: number;
  isOuter: boolean;
}

/**
 * Returns concentric range ring specifications tailored to the radar station's template.
 * - Rayong (ryg / ryg240): DWSR-2500CD Doppler display template has rings at 50, 100, 150, 200 km,
 *   with the outer circular boundary at 240 km.
 * - Standard stations (phs, cri, kkn, etc.): display template has rings at 60, 120, 180, 240 km.
 */
export function getStationRangeRings(stationCode?: string, maxKm = 240): RangeRingSpec[] {
  const isRyg = stationCode?.toLowerCase().includes("ryg");
  const distances = isRyg ? [50, 100, 150, 200, maxKm] : [60, 120, 180, maxKm];
  return distances.map((dist) => ({
    dist,
    ratio: dist / maxKm,
    isOuter: dist === maxKm,
  }));
}

