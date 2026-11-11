import {
  solveGcpCalibration,
  generatePresetGcpPoints,
  projectGeoJsonToCanvas,
  projectCanvasToGeo,
  GcpTiePoint,
  getStationRangeRings,
} from "../gcpSolver";

describe("GCP Tie-Points Solver & Projection Engine", () => {
  const mockBbox = {
    lat_max: 18.94,
    lng_min: 98.11,
    lat_min: 14.62,
    lng_max: 102.43,
  };
  const centerLat = 16.7828;
  const centerLng = 100.2786;
  const mockCrop = {
    x: 72,
    y: 28,
    width: 728,
    height: 728,
  };
  const identityCal = {
    offset_lat: 0.0,
    offset_lng: 0.0,
    scale_lat: 1.0,
    scale_lng: 1.0,
  };

  test("generatePresetGcpPoints returns 5 canonical points (4 corners + center)", () => {
    const points = generatePresetGcpPoints(mockBbox, centerLat, centerLng, mockCrop, identityCal);
    expect(points.length).toBe(5);
    expect(points.map((p) => p.name)).toEqual([
      "NW Corner",
      "NE Corner",
      "SE Corner",
      "SW Corner",
      "Center Pivot",
    ]);

    // Check NW Corner
    const nw = points[0];
    expect(nw.imageX).toBe(72);
    expect(nw.imageY).toBe(28);
    expect(nw.mapLat).toBeCloseTo(mockBbox.lat_max, 2);
    expect(nw.mapLng).toBeCloseTo(mockBbox.lng_min, 2);

    // Check Center Pivot
    const center = points[4];
    expect(center.imageX).toBe(72 + 728 / 2);
    expect(center.imageY).toBe(28 + 728 / 2);
    expect(center.mapLat).toBeCloseTo(centerLat, 2);
    expect(center.mapLng).toBeCloseTo(centerLng, 2);
  });

  test("solveGcpCalibration with perfect alignment returns zero offset and unit scale", () => {
    const presetPoints = generatePresetGcpPoints(mockBbox, centerLat, centerLng, mockCrop, identityCal);
    // Test 4 corners
    const fourCorners = presetPoints.slice(0, 4);
    const result4 = solveGcpCalibration(fourCorners, mockBbox, centerLat, centerLng, mockCrop);

    expect(result4).not.toBeNull();
    if (!result4) return;

    expect(result4.offsetLat).toBeCloseTo(0.0, 3);
    expect(result4.offsetLng).toBeCloseTo(0.0, 3);
    expect(result4.scaleLat).toBeCloseTo(1.0, 3);
    expect(result4.scaleLng).toBeCloseTo(1.0, 3);
    expect(result4.rmsErrorKm).toBeLessThan(0.01); // exact 0 error
    expect(result4.suggestedCrop.x).toBe(72);
    expect(result4.suggestedCrop.y).toBe(28);
    expect(result4.suggestedCrop.width).toBe(728);
    expect(result4.suggestedCrop.height).toBe(728);

    // Test 5 points (including physical antenna center which has 0.97km antenna-bbox offset)
    const result5 = solveGcpCalibration(presetPoints, mockBbox, centerLat, centerLng, mockCrop);
    expect(result5).not.toBeNull();
    if (!result5) return;
    expect(result5.rmsErrorKm).toBeLessThan(0.5);
  });

  test("solveGcpCalibration with 10px image shift correctly calculates crop and offsets", () => {
    // Crop: 70, 20, 700, 700 fits within 800x800 even when shifted +10px
    const initialCrop = { x: 70, y: 20, width: 700, height: 700 };
    const points: GcpTiePoint[] = [
      {
        id: "p1",
        name: "NW Corner",
        imageX: initialCrop.x + 10,
        imageY: initialCrop.y + 10,
        mapLat: mockBbox.lat_max,
        mapLng: mockBbox.lng_min,
        enabled: true,
      },
      {
        id: "p2",
        name: "SE Corner",
        imageX: initialCrop.x + initialCrop.width + 10,
        imageY: initialCrop.y + initialCrop.height + 10,
        mapLat: mockBbox.lat_min,
        mapLng: mockBbox.lng_max,
        enabled: true,
      },
    ];

    const result = solveGcpCalibration(points, mockBbox, centerLat, centerLng, initialCrop);
    expect(result).not.toBeNull();
    if (!result) return;

    // Suggested crop should absorb the +10px shift
    expect(result.suggestedCrop.x).toBe(initialCrop.x + 10);
    expect(result.suggestedCrop.y).toBe(initialCrop.y + 10);
    expect(result.suggestedCrop.width).toBe(initialCrop.width);
    expect(result.suggestedCrop.height).toBe(initialCrop.height);

    // If applied as Quad offsets, offset should be positive for lat, negative for lng
    expect(result.offsetLat).toBeGreaterThan(0.04);
    expect(result.offsetLng).toBeLessThan(-0.04);
  });

  test("projectGeoJsonToCanvas and projectCanvasToGeo roundtrip accurately", () => {
    const originalLat = 17.5;
    const originalLng = 100.5;

    const canvasPt = projectGeoJsonToCanvas(
      originalLat,
      originalLng,
      mockBbox,
      centerLat,
      centerLng,
      mockCrop,
      identityCal
    );

    expect(canvasPt.x).toBeGreaterThan(0);
    expect(canvasPt.x).toBeLessThan(800);
    expect(canvasPt.y).toBeGreaterThan(0);
    expect(canvasPt.y).toBeLessThan(800);

    const geoPt = projectCanvasToGeo(
      canvasPt.x,
      canvasPt.y,
      mockBbox,
      centerLat,
      centerLng,
      mockCrop,
      identityCal
    );

    expect(geoPt.lat).toBeCloseTo(originalLat, 4);
    expect(geoPt.lng).toBeCloseTo(originalLng, 4);
  });

  test("GCP Tie-Points serialize and deserialize to JSON preserving all numeric fields", () => {
    const presetPoints = generatePresetGcpPoints(mockBbox, centerLat, centerLng, mockCrop, identityCal);
    const jsonStr = JSON.stringify(presetPoints);
    const parsed: GcpTiePoint[] = JSON.parse(jsonStr);

    expect(parsed.length).toBe(presetPoints.length);
    parsed.forEach((pt, idx) => {
      expect(pt.id).toBe(presetPoints[idx].id);
      expect(pt.imageX).toBe(presetPoints[idx].imageX);
      expect(pt.imageY).toBe(presetPoints[idx].imageY);
      expect(pt.mapLat).toBe(presetPoints[idx].mapLat);
      expect(pt.mapLng).toBe(presetPoints[idx].mapLng);
      expect(pt.enabled).toBe(true);
    });
  });

  describe("Station-Adaptive Range Rings", () => {
    test("Rayong (ryg / ryg240) uses [50, 100, 150, 200, 240] km rings", () => {
      const rygRings = getStationRangeRings("ryg", 240);
      expect(rygRings.map((r) => r.dist)).toEqual([50, 100, 150, 200, 240]);
      expect(rygRings[4].isOuter).toBe(true);
      expect(rygRings[0].ratio).toBeCloseTo(50 / 240, 4);

      const ryg240Rings = getStationRangeRings("ryg240", 240);
      expect(ryg240Rings.map((r) => r.dist)).toEqual([50, 100, 150, 200, 240]);
    });

    test("Standard stations (phs, cri, kkn) use default [60, 120, 180, 240] km rings", () => {
      const phsRings = getStationRangeRings("phs", 240);
      expect(phsRings.map((r) => r.dist)).toEqual([60, 120, 180, 240]);
      expect(phsRings[3].isOuter).toBe(true);
      expect(phsRings[0].ratio).toBeCloseTo(60 / 240, 4);

      const defaultRings = getStationRangeRings(undefined, 240);
      expect(defaultRings.map((r) => r.dist)).toEqual([60, 120, 180, 240]);
    });
  });
});
