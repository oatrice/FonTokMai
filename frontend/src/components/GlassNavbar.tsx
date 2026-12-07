"use client";

import React, { useState } from "react";
import { 
  CloudRain, 
  Wallet, 
  ShieldAlert, 
  Activity, 
  Menu, 
  X, 
  HeartHandshake,
  BarChart3,
  Radio,
  MapPin,
  Compass,
  Flame,
  Sliders,
  LogOut
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { GlassButton } from "./ui/GlassButton";
import { GlassBadge } from "./ui/GlassBadge";

interface GlassNavbarProps {
  onOpenDonation?: () => void;
}

export function GlassNavbar({ onOpenDonation }: GlassNavbarProps = {}) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const pathname = usePathname();
  const isDashboardActive = pathname === "/dashboard";
  const isRadarActive = pathname === "/admin/radar";
  const isCalibrateActive = pathname === "/admin/radar/fine-tune-v2/calibrate";
  const isLocationsActive = pathname === "/admin/locations";
  const isMetricsActive = pathname === "/admin/metrics";
  const isAlertsActive = pathname === "/admin/rain-alert-history";
  const isAdminPath = (pathname || "").startsWith("/admin");

  const handleLogout = async () => {
    try {
      await fetch("/api/admin/logout", { method: "POST" });
    } finally {
      window.location.assign("/admin/login");
    }
  };

  return (
    <header suppressHydrationWarning className="sticky top-0 z-50 w-full backdrop-blur-md transform-gpu bg-slate-950/70 border-b border-white/10 shadow-lg">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between h-16">
          {/* Logo */}
          <Link href="/" className="flex items-center gap-3 group">
            <div className="h-10 w-10 rounded-xl bg-gradient-to-tr from-blue-600 to-cyan-400 p-0.5 shadow-lg shadow-cyan-500/20 group-hover:scale-105 transition-transform">
              <div className="h-full w-full bg-slate-950 rounded-[10px] flex items-center justify-center">
                <CloudRain suppressHydrationWarning className="h-5 w-5 text-cyan-400" />
              </div>
            </div>
            <div>
              <span className="text-lg font-extrabold tracking-tight text-white ">
                FonMaYang
              </span>
              <div className="flex items-center gap-1.5">
                <GlassBadge variant="cyan" dot className="py-0 px-1.5 text-[10px]">
                  LIVE RUNWAY
                </GlassBadge>
              </div>
            </div>
          </Link>


          <nav className="hidden md:flex items-center gap-2" aria-label="Main Navigation">
            {/* Primary Surfaces Group */}
            <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-900/50 border border-white/5">
              <Link 
                href="/dashboard" 
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5 ${
                  isDashboardActive 
                    ? "text-sky-300 bg-sky-500/20 border border-sky-500/30 shadow-sm" 
                    : "text-slate-300 hover:text-white hover:bg-white/5"
                }`}
              >
                <Activity suppressHydrationWarning className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Dashboard</span>
              </Link>
              <Link 
                href="/admin/radar" 
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5 ${
                  isRadarActive
                    ? "text-sky-300 bg-sky-500/20 border border-sky-500/30 shadow-sm"
                    : "text-slate-300 hover:text-white hover:bg-white/5"
                }`}
              >
                <Radio suppressHydrationWarning className={`h-3.5 w-3.5 ${isRadarActive ? "text-sky-400" : "text-slate-400"}`} aria-hidden="true" />
                <span>Radar</span>
              </Link>
              <Link 
                href="/admin/radar/fine-tune-v2/calibrate" 
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5 ${
                  isCalibrateActive
                    ? "text-cyan-300 bg-cyan-500/20 border border-cyan-500/30 shadow-sm"
                    : "text-slate-300 hover:text-white hover:bg-white/5"
                }`}
              >
                <Sliders suppressHydrationWarning className={`h-3.5 w-3.5 ${isCalibrateActive ? "text-cyan-400" : "text-slate-400"}`} aria-hidden="true" />
                <span>Calibrate v2</span>
              </Link>
              <Link 
                href="/admin/locations" 
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5 ${
                  isLocationsActive
                    ? "text-sky-300 bg-sky-500/20 border border-sky-500/30 shadow-sm"
                    : "text-slate-300 hover:text-white hover:bg-white/5"
                }`}
              >
                <MapPin suppressHydrationWarning className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Locations</span>
              </Link>
              <Link 
                href="/admin/metrics" 
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5 ${
                  isMetricsActive
                    ? "text-sky-300 bg-sky-500/20 border border-sky-500/30 shadow-sm"
                    : "text-slate-300 hover:text-white hover:bg-white/5"
                }`}
              >
                <BarChart3 suppressHydrationWarning className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Metrics</span>
              </Link>
              <Link 
                href="/admin/rain-alert-history" 
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg transition-all flex items-center gap-1.5 ${
                  isAlertsActive
                    ? "text-sky-300 bg-sky-500/20 border border-sky-500/30 shadow-sm"
                    : "text-slate-300 hover:text-white hover:bg-white/5"
                }`}
              >
                <CloudRain suppressHydrationWarning className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Alerts</span>
              </Link>
            </div>

            {/* Quick Section Anchors Group */}
            <div className="flex items-center gap-0.5 px-1 py-1 rounded-xl bg-slate-900/30 border border-white/5">
              <Link href="/#overview" className="px-2.5 py-1.5 text-xs font-medium text-slate-400 hover:text-slate-200 rounded-lg hover:bg-white/5 transition-all flex items-center gap-1">
                <Compass suppressHydrationWarning className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                <span>Overview</span>
              </Link>
              <Link href="/#jars" className="px-2.5 py-1.5 text-xs font-medium text-slate-400 hover:text-slate-200 rounded-lg hover:bg-white/5 transition-all flex items-center gap-1">
                <Wallet suppressHydrationWarning className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                <span>Jars</span>
              </Link>
              <Link href="/#runway" className="px-2.5 py-1.5 text-xs font-medium text-slate-400 hover:text-slate-200 rounded-lg hover:bg-white/5 transition-all flex items-center gap-1">
                <Flame suppressHydrationWarning className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                <span>Runway</span>
              </Link>
              <Link href="/#resiliency" className="px-2.5 py-1.5 text-xs font-medium text-slate-400 hover:text-slate-200 rounded-lg hover:bg-white/5 transition-all flex items-center gap-1">
                <ShieldAlert suppressHydrationWarning className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
                <span>Resiliency</span>
              </Link>
            </div>
          </nav>


          {/* Action Buttons */}
          <div className="hidden md:flex items-center gap-3">
            {isAdminPath && (
              <button
                type="button"
                onClick={handleLogout}
                className="px-3 py-1.5 text-xs font-medium text-slate-300 hover:text-white rounded-lg border border-white/10 hover:bg-white/5 transition-all flex items-center gap-1.5"
              >
                <LogOut suppressHydrationWarning className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Logout</span>
              </button>
            )}
            <GlassButton variant="primary" size="sm" onClick={onOpenDonation}>
              <HeartHandshake suppressHydrationWarning className="h-4 w-4" aria-hidden="true" />
              <span>Donate</span>
            </GlassButton>
          </div>

          {/* Mobile Menu Toggle */}
          <div className="md:hidden">
            <button
              onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
              aria-label={mobileMenuOpen ? "Close navigation menu" : "Open navigation menu"}
              className="p-2 rounded-xl bg-slate-900/60 border border-white/10 text-slate-300 hover:text-white"
            >
              {mobileMenuOpen ? <X suppressHydrationWarning className="h-6 w-6" aria-hidden="true" /> : <Menu suppressHydrationWarning className="h-6 w-6" aria-hidden="true" />}
            </button>
          </div>
        </div>


        {/* Mobile Menu Panel */}
        {mobileMenuOpen && (
          <div className="md:hidden py-4 border-t border-white/10 space-y-2 animate-in fade-in slide-in-from-top-2">
            <Link 
              href="/dashboard"
              onClick={() => setMobileMenuOpen(false)}
              className={`flex items-center gap-2.5 px-4 py-2.5 text-sm font-semibold rounded-xl ${
                isDashboardActive ? "text-cyan-400 bg-cyan-500/10 border border-cyan-500/20" : "text-slate-200 hover:bg-white/5"
              }`}
            >
              <Activity suppressHydrationWarning className="h-4 w-4" aria-hidden="true" />
              <span>System Dashboard</span>
            </Link>
            <Link 
              href="/admin/radar"
              onClick={() => setMobileMenuOpen(false)}
              className={`flex items-center gap-2.5 px-4 py-2.5 text-sm font-semibold rounded-xl ${
                isRadarActive ? "text-cyan-400 bg-cyan-500/10 border border-cyan-500/20" : "text-slate-200 hover:bg-white/5"
              }`}
            >
              <Radio suppressHydrationWarning className="h-4 w-4" aria-hidden="true" />
              <span>Radar Coverage Map</span>
            </Link>
            <Link 
              href="/admin/radar/fine-tune-v2/calibrate"
              onClick={() => setMobileMenuOpen(false)}
              className={`flex items-center gap-2.5 px-4 py-2.5 text-sm font-semibold rounded-xl ${
                isCalibrateActive ? "text-cyan-400 bg-cyan-500/10 border border-cyan-500/20" : "text-slate-200 hover:bg-white/5"
              }`}
            >
              <Sliders suppressHydrationWarning className="h-4 w-4" aria-hidden="true" />
              <span>Fine-Tune Calibrate v2</span>
            </Link>
            <Link 
              href="/admin/locations"
              onClick={() => setMobileMenuOpen(false)}
              className={`flex items-center gap-2.5 px-4 py-2.5 text-sm font-semibold rounded-xl ${
                isLocationsActive ? "text-cyan-400 bg-cyan-500/10 border border-cyan-500/20" : "text-slate-200 hover:bg-white/5"
              }`}
            >
              <MapPin suppressHydrationWarning className="h-4 w-4" aria-hidden="true" />
              <span>Locations Admin</span>
            </Link>
            <Link 
              href="/admin/metrics"
              onClick={() => setMobileMenuOpen(false)}
              className={`flex items-center gap-2.5 px-4 py-2.5 text-sm font-semibold rounded-xl ${
                isMetricsActive ? "text-cyan-400 bg-cyan-500/10 border border-cyan-500/20" : "text-slate-200 hover:bg-white/5"
              }`}
            >
              <BarChart3 suppressHydrationWarning className="h-4 w-4" aria-hidden="true" />
              <span>Metrics Admin</span>
            </Link>
            <Link 
              href="/admin/rain-alert-history"
              onClick={() => setMobileMenuOpen(false)}
              className={`flex items-center gap-2.5 px-4 py-2.5 text-sm font-semibold rounded-xl ${
                isAlertsActive ? "text-cyan-400 bg-cyan-500/10 border border-cyan-500/20" : "text-slate-200 hover:bg-white/5"
              }`}
            >
              <CloudRain suppressHydrationWarning className="h-4 w-4" aria-hidden="true" />
              <span>Rain Alert History</span>
            </Link>
            <div className="border-t border-white/5 my-1" />
            <Link href="/#overview" onClick={() => setMobileMenuOpen(false)} className="flex items-center gap-2.5 px-4 py-2.5 text-sm font-medium text-slate-200 hover:bg-white/5 rounded-xl">
              <Compass suppressHydrationWarning className="h-4 w-4" aria-hidden="true" />
              <span>Overview</span>
            </Link>
            <Link href="/#jars" onClick={() => setMobileMenuOpen(false)} className="flex items-center gap-2.5 px-4 py-2.5 text-sm font-medium text-slate-200 hover:bg-white/5 rounded-xl">
              <Wallet suppressHydrationWarning className="h-4 w-4" aria-hidden="true" />
              <span>Jars</span>
            </Link>
            <Link href="/#runway" onClick={() => setMobileMenuOpen(false)} className="flex items-center gap-2.5 px-4 py-2.5 text-sm font-medium text-slate-200 hover:bg-white/5 rounded-xl">
              <Flame suppressHydrationWarning className="h-4 w-4" aria-hidden="true" />
              <span>Runway</span>
            </Link>
            <Link href="/#resiliency" onClick={() => setMobileMenuOpen(false)} className="flex items-center gap-2.5 px-4 py-2.5 text-sm font-medium text-slate-200 hover:bg-white/5 rounded-xl">
              <ShieldAlert suppressHydrationWarning className="h-4 w-4" aria-hidden="true" />
              <span>Resiliency</span>
            </Link>
            <div className="pt-2 flex flex-col gap-2">
              <GlassButton variant="primary" size="md" className="w-full justify-center" onClick={() => { setMobileMenuOpen(false); onOpenDonation?.(); }}>
                <HeartHandshake suppressHydrationWarning className="h-4 w-4" aria-hidden="true" />
                <span>Donate & Extend Runway</span>
              </GlassButton>
              {isAdminPath && (
                <button
                  type="button"
                  onClick={() => { setMobileMenuOpen(false); void handleLogout(); }}
                  className="w-full justify-center px-4 py-2.5 text-sm font-medium text-slate-200 hover:text-white rounded-xl border border-white/10 hover:bg-white/5 transition-all flex items-center gap-2"
                >
                  <LogOut suppressHydrationWarning className="h-4 w-4" aria-hidden="true" />
                  <span>Logout</span>
                </button>
              )}
            </div>
          </div>
        )}

      </div>
    </header>
  );
}
