import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom";
import { RadarCoverageMap, DEFAULT_STATIONS } from "@/components/RadarCoverageMap";

describe("RadarCoverageMap Component", () => {
  it("renders all 14 nationwide radar stations including offline stations like cmi240", () => {
    render(<RadarCoverageMap stations={DEFAULT_STATIONS} />);

    // Header should show 14 stations
    expect(screen.getByText(/รายชื่อสถานีเรดาร์ในระบบ \(14\)/i)).toBeInTheDocument();

    // Chiang Mai (cmi240) should be rendered in the list with OFFLINE status
    expect(screen.getAllByText(/เชียงใหม่/i).length).toBeGreaterThan(0);
    expect(screen.getByTestId("station-status-cmi240")).toHaveTextContent(/OFFLINE/i);

    // Map marker pin for cmi240 should be rendered in SVG
    expect(screen.getByTestId("station-marker-cmi240")).toBeInTheDocument();
  });

  it("filters correctly by offline status filter button", () => {
    render(<RadarCoverageMap stations={DEFAULT_STATIONS} />);

    // Click 'Offline' filter button
    const offlineFilterBtn = screen.getByRole("button", { name: "Offline" });
    fireEvent.click(offlineFilterBtn);

    // cmi240 should remain visible under Offline filter
    expect(screen.getByTestId("station-status-cmi240")).toBeInTheDocument();
    expect(screen.getByTestId("station-marker-cmi240")).toBeInTheDocument();
  });

  it("displays skeleton loading when isLoading prop is true", () => {
    render(<RadarCoverageMap stations={DEFAULT_STATIONS} isLoading={true} />);

    // Status badges should be replaced by skeleton animated elements
    expect(screen.queryByTestId("station-status-cmi240")).not.toBeInTheDocument();
    expect(screen.queryByTestId("operational-stations-count")).not.toBeInTheDocument();
  });

  it("updates operational stations count dynamically based on actual status", () => {
    // Case 1: DEFAULT_STATIONS has 13 online, 1 offline (cmi240)
    const { rerender } = render(<RadarCoverageMap stations={DEFAULT_STATIONS} />);
    expect(screen.getByTestId("operational-stations-count")).toHaveTextContent("13/14");
    expect(screen.getByTestId("operational-status-badge")).toHaveTextContent("ONLINE");

    // Case 2: All stations offline
    const allOfflineStations = DEFAULT_STATIONS.map((s) => ({ ...s, status: "offline" as const }));
    rerender(<RadarCoverageMap stations={allOfflineStations} />);
    expect(screen.getByTestId("operational-stations-count")).toHaveTextContent("0/14");
    expect(screen.getByTestId("operational-status-badge")).toHaveTextContent("OFFLINE");
  });
});
