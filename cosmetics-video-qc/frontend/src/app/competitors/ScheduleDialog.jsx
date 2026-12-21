"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import {
  SCHEDULE_WEEKDAYS,
  formatScheduleTimestamp,
  scheduleStatus,
} from "@/lib/competitorSchedule";
import { useAccess } from "@/app/components/AccessContext";
import { can } from "@/lib/access";
import { useDialogBehaviour } from "./useDialogBehaviour";

const panelStyle = {
  width: "min(520px, calc(100vw - 32px))",
  background: "rgba(11, 14, 20, 0.98)",
  border: "1px solid var(--border-subtle)",
  borderRadius: "14px",
  boxShadow: "0 24px 60px rgba(0,0,0,0.55)",
  padding: "20px",
};

const buttonBase = {
  padding: "8px 12px",
  borderRadius: "8px",
  fontSize: "13px",
  fontWeight: "700",
  cursor: "pointer",
};

export default function ScheduleDialog({
  open,
  schedule,
  busy = false,
  error = null,
  onSave,
  onCancel,
}) {
  const { panelRef, onOverlayClick } = useDialogBehaviour(open, onCancel);
  const [enabled, setEnabled] = useState(false);
  const [weekday, setWeekday] = useState(0);
  const [scanOrganic, setScanOrganic] = useState(true);
  const [scanAds, setScanAds] = useState(false);
  const [scanProfiles, setScanProfiles] = useState(false);
  const [scanProductIntel, setScanProductIntel] = useState(false);
  const showProductIntel = can(useAccess(), "product_intel");
  const [days, setDays] = useState(7);

  useEffect(() => {
    if (!open) return;
    const current = scheduleStatus(schedule);
    setEnabled(Boolean(current.enabled));
    setWeekday(Number(current.weekday) || 0);
    setScanOrganic(current.scanOrganic !== false);
    setScanAds(current.scanAds === true);
    setScanProfiles(current.scanProfiles === true);
    setScanProductIntel(current.scanProductIntel === true);
    setDays(Number(current.days) || 7);
  }, [open, schedule]);

  if (!open || typeof document === "undefined") return null;

  const status = scheduleStatus({
    enabled,
    weekday,
    scan_organic: scanOrganic,
    scan_ads: scanAds,
    scan_profiles: scanProfiles,
    scan_product_intel: scanProductIntel,
    days,
    last_enqueued_at: schedule?.lastEnqueuedAt || schedule?.last_enqueued_at || null,
    last_ads_enqueued_at: schedule?.lastAdsEnqueuedAt || schedule?.last_ads_enqueued_at || null,
    last_profiles_enqueued_at: schedule?.lastProfilesEnqueuedAt || schedule?.last_profiles_enqueued_at || null,
  });
  const lastQueuedTimestamps = [
    schedule?.lastEnqueuedAt || schedule?.last_enqueued_at,
    schedule?.lastAdsEnqueuedAt || schedule?.last_ads_enqueued_at,
    schedule?.lastProfilesEnqueuedAt || schedule?.last_profiles_enqueued_at,
  ].filter(Boolean);
  const lastQueued = lastQueuedTimestamps.length
    ? formatScheduleTimestamp(new Date(Math.max(...lastQueuedTimestamps.map((raw) => new Date(raw).getTime()))))
    : null;

  return createPortal(
    <div
      onClick={onOverlayClick}
      style={{
        position: "fixed", inset: 0, zIndex: 210,
        background: "rgba(0,0,0,0.62)", backdropFilter: "blur(2px)",
        display: "flex", alignItems: "center", justifyContent: "center", padding: "16px",
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="schedule-title"
        tabIndex={-1}
        style={panelStyle}
        data-testid="schedule-dialog"
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px" }}>
          <div>
            <h2 id="schedule-title" style={{ fontSize: "17px", fontWeight: "800", color: "#fff" }}>
              Competitor scan schedule
            </h2>
            <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "4px" }}>
              The scan starts at the daily check on the selected weekday, early morning (Sri Lanka time).
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close"
            style={{ ...buttonBase, background: "transparent", border: "1px solid var(--border-subtle)", color: "var(--text-secondary)" }}
          >
            <X size={14} />
          </button>
        </div>

        <label style={{ display: "flex", alignItems: "center", gap: "10px", marginTop: "18px", cursor: "pointer" }}>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => setEnabled(event.target.checked)}
            data-testid="schedule-enabled"
            style={{ width: "18px", height: "18px", accentColor: "var(--accent-purple)" }}
          />
          <span style={{ fontSize: "13px", fontWeight: "700", color: "#fff" }}>
            Enable scheduled scans
          </span>
          <span style={{ marginLeft: "auto", fontSize: "11px", color: "var(--text-muted)" }}>
            {enabled ? "On" : "Off"}
          </span>
        </label>

        <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)", gap: "12px", marginTop: "16px" }}>
          <label style={{ display: "flex", flexDirection: "column", gap: "6px", fontSize: "11px", fontWeight: "700", color: "var(--text-muted)" }}>
            WEEKDAY (SRI LANKA TIME)
            <select
              value={weekday}
              onChange={(event) => setWeekday(Number(event.target.value))}
              data-testid="schedule-weekday"
              style={{ padding: "8px 10px", borderRadius: "8px", background: "var(--bg-card)", border: "1px solid var(--border-subtle)", color: "#fff", fontSize: "13px", fontWeight: "600" }}
            >
              {SCHEDULE_WEEKDAYS.map((day) => (
                <option key={day.value} value={day.value}>{day.label}</option>
              ))}
            </select>
          </label>
          <label style={{ display: "flex", flexDirection: "column", gap: "6px", fontSize: "11px", fontWeight: "700", color: "var(--text-muted)" }}>
            LOOKBACK
            <select
              value={days}
              onChange={(event) => setDays(Number(event.target.value))}
              data-testid="schedule-days"
              style={{ padding: "8px 10px", borderRadius: "8px", background: "var(--bg-card)", border: "1px solid var(--border-subtle)", color: "#fff", fontSize: "13px", fontWeight: "600" }}
            >
              {[7, 14, 30].map((value) => (
                <option key={value} value={value}>{value} days</option>
              ))}
            </select>
          </label>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "10px", marginTop: "16px" }}>
          <label style={{ display: "flex", alignItems: "center", gap: "9px", fontSize: "12px", color: "#fff", fontWeight: "600", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={scanOrganic}
              onChange={(event) => setScanOrganic(event.target.checked)}
              data-testid="schedule-organic"
              style={{ width: "16px", height: "16px", accentColor: "var(--accent-purple)" }}
            />
            Organic posts
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: "9px", fontSize: "12px", color: "#fff", fontWeight: "600", cursor: "pointer", flexWrap: "wrap" }}>
            <input
              type="checkbox"
              checked={scanAds}
              onChange={(event) => setScanAds(event.target.checked)}
              data-testid="schedule-ads"
              style={{ width: "16px", height: "16px", accentColor: "var(--accent-purple)" }}
            />
            Ads
            <span style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "500" }}>
              Adds Apify ad-library cost. Organic posts are charged per post.
            </span>
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: "9px", fontSize: "12px", color: "#fff", fontWeight: "600", cursor: "pointer", flexWrap: "wrap" }}>
            <input
              type="checkbox"
              checked={scanProfiles}
              onChange={(event) => setScanProfiles(event.target.checked)}
              data-testid="schedule-profiles"
              style={{ width: "16px", height: "16px", accentColor: "#38bdf8" }}
            />
            Followers/subscribers (about $0.40)
            <span style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "500" }}>
              Separate profiles-only capture for every active account. Uses Apify credit.
            </span>
          </label>
          {showProductIntel && (
          <label style={{ display: "flex", alignItems: "center", gap: "9px", fontSize: "12px", color: "#fff", fontWeight: "600", cursor: "pointer", flexWrap: "wrap" }}>
            <input
              type="checkbox"
              checked={scanProductIntel}
              onChange={(event) => setScanProductIntel(event.target.checked)}
              data-testid="schedule-product-intel"
              style={{ width: "16px", height: "16px", accentColor: "#34d399" }}
            />
            Product Intel
            <span style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "500" }}>
              Full weekly scan of every enabled store, ours included. It takes much longer than a price check.
            </span>
          </label>
          )}
        </div>

        <div
          data-testid="schedule-status"
          style={{
            marginTop: "18px", padding: "10px 12px", borderRadius: "9px",
            background: enabled ? "rgba(16,185,129,0.08)" : "rgba(255,255,255,0.04)",
            border: `1px solid ${enabled ? "rgba(16,185,129,0.28)" : "var(--border-subtle)"}`,
            fontSize: "12px", color: enabled ? "#6ee7b7" : "var(--text-secondary)", fontWeight: "600",
          }}
        >
          {status.text}
          {enabled && (
            <span style={{ display: "block", marginTop: "3px", color: "var(--text-secondary)", fontWeight: "500" }}>
              {lastQueued ? `Last queued: ${lastQueued} (Sri Lanka time)` : "Last queued: not yet"}
            </span>
          )}
          {!enabled && (
            <span style={{ display: "block", marginTop: "3px", color: "var(--text-muted)", fontWeight: "500" }}>
              Manual only. Scan Trends Now still works exactly as today.
            </span>
          )}
        </div>

        {error && (
          <p data-testid="schedule-error" style={{ marginTop: "12px", fontSize: "12px", color: "var(--must-fix)" }}>
            {error}
          </p>
        )}

        <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px", marginTop: "20px" }}>
          <button
            type="button"
            onClick={onCancel}
            data-testid="schedule-cancel"
            style={{ ...buttonBase, background: "transparent", border: "1px solid var(--border-subtle)", color: "var(--text-secondary)" }}
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => onSave({ enabled, weekday, scanOrganic, scanAds, scanProfiles, scanProductIntel, days })}
            disabled={busy}
            data-testid="schedule-save"
            style={{
              ...buttonBase,
              background: busy ? "rgba(255,255,255,0.06)" : "linear-gradient(135deg, var(--accent-purple), var(--accent-purple-deep))",
              border: "none", color: "#fff", cursor: busy ? "not-allowed" : "pointer",
            }}
          >
            {busy ? "Saving…" : "Save schedule"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
