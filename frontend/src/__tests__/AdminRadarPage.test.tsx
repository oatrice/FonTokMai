import React from "react";
import { render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import AdminRadarPage from "@/app/admin/radar/page";

jest.mock("@/components/RadarCoverageMap", () => ({
  RadarCoverageMap: ({ onSelectStation, stations }: any) => (
    <div data-testid="mock-coverage-map">
      <button onClick={() => onSelectStation?.("kkn120")}>Select KKN120</button>
      <div data-testid="mock-stations-count">{stations?.length || 0}</div>
    </div>
  ),
  DEFAULT_STATIONS: [],
}));

const mockDbStations = [
  {
    code: "kkn120",
    name: "Khon Kaen (120km) / ขอนแก่น",
    static_image_url: "https://weather.tmd.go.th/kkn/kkn120_latest.gif",
    center_lat: 16.43,
    center_lng: 102.83,
    radius_km: 120,
    static_crop: { x: 80, y: 40, width: 720, height: 720 },
    is_active: true,
  },
  {
    code: "skn240",
    name: "Sakon Nakhon (240km) / สกลนคร",
    static_image_url: "https://weather.tmd.go.th/skn/skn240_latest.jpg",
    center_lat: 17.1607,
    center_lng: 104.1486,
    radius_km: 240,
    static_crop: { x: 72, y: 28, width: 728, height: 728 },
    is_active: true,
  },
];

const mockStatusResponse = {
  stations: [
    {
      code: "kkn120",
      name: "Khon Kaen (120km)",
      center_lat: 16.43,
      center_lng: 102.83,
      radius_km: 120,
      status: "online",
      latency_minutes: 5.2,
      last_frame_timestamp: "2026-08-14T06:20:00Z",
      image_url: "https://weather.tmd.go.th/kkn/kkn120_latest.gif",
      loop_url: "https://weather.tmd.go.th/kknLoop.php",
    },
    {
      code: "skn240",
      name: "Sakon Nakhon (240km)",
      center_lat: 17.1607,
      center_lng: 104.1486,
      radius_km: 240,
      status: "delayed",
      latency_minutes: 42.0,
      last_frame_timestamp: "2026-08-14T05:40:00Z",
      image_url: "https://weather.tmd.go.th/skn/skn240_latest.jpg",
      loop_url: "https://weather.tmd.go.th/sknLoop.php",
    },
  ],
};

beforeEach(() => {
  global.fetch = jest.fn((input: any) => {
    const url = String(input);
    if (url.includes("/api/admin/radar/stations")) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(mockDbStations),
      } as any);
    }
    if (url.includes("/api/admin/radar/presets")) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve([]),
      } as any);
    }
    if (url.endsWith("/api/admin/radar")) {
      return Promise.resolve({
        ok: true,
        json: () => Promise.resolve(mockStatusResponse),
      } as any);
    }
    return Promise.resolve({
      ok: true,
      json: () => Promise.resolve({}),
    } as any);
  });
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe("Admin Radar Page (/admin/radar) Unified Interactive Experience", () => {
  it("renders nationwide coverage map, calibration controls, Telegram simulated UI, and station list", async () => {
    render(<AdminRadarPage />);

    expect(screen.getByText(/TMD Radar Administration & Live Operations/i)).toBeInTheDocument();
    expect(screen.getByText(/1\. แผนที่เรดาร์และขอบเขตความคุ้มครองประเทศไทย/i)).toBeInTheDocument();
    expect(screen.getByText(/2\. เครื่องมือปรับจูนขอบเขตเรดาร์สด/i)).toBeInTheDocument();
    expect(screen.getByText(/3\. Telegram Live Preview & Coordinate Inspector/i)).toBeInTheDocument();
    expect(screen.getByText(/4\. รายการสถานีเรดาร์ทั้งหมดในระบบ/i)).toBeInTheDocument();

    // Wait for stations to load
    await waitFor(() => {
      expect(screen.getAllByText(/Khon Kaen \(120km\) \/ ขอนแก่น/i).length).toBeGreaterThan(0);
    });

    expect(screen.getAllByText(/Sakon Nakhon \(240km\) \/ สกลนคร/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/Total Stations/i)).toBeInTheDocument();
  }, 30000);

  it("WCAG & Screen Reader: provides accessible headings, semantic regions, and interactive labels", async () => {
    render(<AdminRadarPage />);

    // Screen reader accessible landmarks & headings
    const headings = screen.getAllByRole("heading");
    expect(headings.length).toBeGreaterThan(0);

    // Interactive buttons have accessible text or aria-label
    const buttons = screen.getAllByRole("button");
    expect(buttons.length).toBeGreaterThan(0);
    buttons.forEach((btn) => {
      const label = btn.getAttribute("aria-label") || btn.textContent;
      expect(label?.trim().length).toBeGreaterThan(0);
    });
  });

  it("renders live TMD sync button and triggers sync when clicked", async () => {
    const { fireEvent } = await import("@testing-library/react");
    render(<AdminRadarPage />);

    const syncButton = await screen.findByRole("button", { name: /ดึงภาพสดจาก TMD/i });
    expect(syncButton).toBeInTheDocument();

    fireEvent.click(syncButton);

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        "/api/admin/radar/sync",
        expect.objectContaining({ method: "POST" })
      );
    });
  });

  it("shows per-station sync reasons from station_details (#383)", async () => {
    const { fireEvent } = await import("@testing-library/react");
    const summary = {
      total: 3,
      succeeded: 1,
      failed: 0,
      skipped: 2,
      duration_s: 12.5,
      stations: { chn: "ok", cmp: "ok", hyi: "ok" },
      station_details: {
        chn: { status: "ok", reason: "updated", updated: true, error: null, last_frame_timestamp: "2026-12-11T12:00:00+00:00" },
        cmp: { status: "ok", reason: "fresh", updated: false, error: null, last_frame_timestamp: "2026-12-11T12:00:00+00:00" },
        hyi: { status: "ok", reason: "unchanged", updated: false, error: null, last_frame_timestamp: "2026-12-11T11:30:00+00:00" },
      },
    };
    global.fetch = jest.fn((input: any) => {
      const url = String(input);
      if (url.includes("/api/admin/radar/sync")) {
        return Promise.resolve({
          ok: true,
          json: () => Promise.resolve({ status: "ok", summary }),
        } as any);
      }
      if (url.includes("/api/admin/radar/stations")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(mockDbStations) } as any);
      }
      if (url.includes("/api/admin/radar/presets")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve([]) } as any);
      }
      if (url.endsWith("/api/admin/radar")) {
        return Promise.resolve({ ok: true, json: () => Promise.resolve(mockStatusResponse) } as any);
      }
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) } as any);
    });

    render(<AdminRadarPage />);
    const syncButton = await screen.findByRole("button", { name: /ดึงภาพสดจาก TMD/i });
    fireEvent.click(syncButton);

    expect(await screen.findByText(/เหตุผลต่อสถานี/)).toBeInTheDocument();
    expect(screen.getByText(/อัปเดตเฟรมใหม่: 1/)).toBeInTheDocument();
    expect(screen.getByText(/ข้าม \(แคชยังสด\): 1/)).toBeInTheDocument();
    expect(screen.getByText(/ข้าม \(ภาพเดิม\): 1/)).toBeInTheDocument();
    expect(screen.getByText(/chn: อัปเดตเฟรมใหม่/)).toBeInTheDocument();
    expect(screen.getByText(/hyi: ข้าม \(ภาพเดิม\)/)).toBeInTheDocument();
  });
});
