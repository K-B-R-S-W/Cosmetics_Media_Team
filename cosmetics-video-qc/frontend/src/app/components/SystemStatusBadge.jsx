"use client";

import { useEffect, useRef, useState } from "react";
import { Activity, AlertTriangle, Clock, ShieldCheck } from "lucide-react";
import { useAccess } from "./AccessContext";
import { can } from "@/lib/access";

const THEMES = {
  online: { color: "#10b981", bg: "rgba(16, 185, 129, 0.04)", border: "1px solid rgba(16, 185, 129, 0.2)", icon: ShieldCheck, label: "SYSTEM ONLINE" },
  // A busy worker is healthy. Amber/green/neutral are the only non-incident
  // colours; red is reserved for a heartbeat that is actually stale.
  busy: { color: "#10b981", bg: "rgba(16, 185, 129, 0.06)", border: "1px solid rgba(16, 185, 129, 0.26)", icon: Activity, label: "WORKER BUSY" },
  degraded: { color: "#f59e0b", bg: "rgba(245, 158, 11, 0.07)", border: "1px solid rgba(245, 158, 11, 0.28)", icon: AlertTriangle, label: "SYSTEM DEGRADED" },
  standby: { color: "#94a3b8", bg: "rgba(148, 163, 184, 0.08)", border: "1px solid rgba(148, 163, 184, 0.25)", icon: Clock, label: "STANDBY" },
  // RUN 15 / F2-06: the deploy gate is a deliberate drain, so it borrows the grey
  // standby palette instead of the red incident one.
  paused: { color: "#94a3b8", bg: "rgba(148, 163, 184, 0.08)", border: "1px solid rgba(148, 163, 184, 0.25)", icon: Clock, label: "PAUSED FOR DEPLOY" },
  waking: { color: "#f59e0b", bg: "rgba(245, 158, 11, 0.07)", border: "1px solid rgba(245, 158, 11, 0.28)", icon: Clock, label: "WAKING WORKER" },
  scan_running: { color: "#f59e0b", bg: "rgba(245, 158, 11, 0.07)", border: "1px solid rgba(245, 158, 11, 0.28)", icon: Activity, label: "SCAN RUNNING" },
  problem: { color: "#ef4444", bg: "rgba(239, 68, 68, 0.06)", border: "1px solid rgba(239, 68, 68, 0.3)", icon: AlertTriangle, label: "SYSTEM OFFLINE" },
};

// The queue counters normalizeQueue (src/lib/healthContract.js) actually
// returns, plus queuedAgeSec which attachOnDemand adds to the response. Literal
// on purpose: the badge must not "remember" a counter the API never sends.
const QUEUE_COUNTER_KEYS = [
  "analysisQueued",
  "analysisRunning",
  "scraperQueued",
  "scraperRunning",
  "checkQueued",
  "checkRunning",
  "productIntelQueued",
  "productIntelRunning",
  "queuedTotal",
  "runningTotal",
  "queuedAgeSec",
];

function hasWorkEvidence(queue) {
  // A missing queue block proves nothing, so it is not evidence.
  if (!queue || typeof queue !== "object") return false;
  // Numeric only: a stray "0" string must not count as queued work.
  if (QUEUE_COUNTER_KEYS.some((key) => Number(queue[key]) > 0)) return true;
  const oldest = String(queue.oldestQueuedAt || "");
  return oldest !== "" && Number.isFinite(Date.parse(oldest));
}

function displayStateOf(health) {
  // F2-06: the deploy gate drains claims on purpose. Same HTTP status and reason as
  // before; only the badge says "paused" rather than "degraded".
  if (health.status === "degraded" && health.reason === "deployment_paused") return "paused";
  const freshness = String(health.heartbeatFreshness || "");
  if (health.onDemandWorker) {
    const state = health.displayState;
    if (state === "standby" || state === "paused") return state;
    // Red only when the server can point at work: a queue that aged out, or
    // work running without a heartbeat. No heartbeat AND no work evidence is
    // the never-run / unreadable-queue case, which is neutral Standby.
    if (state === "problem" && freshness === "absent" && !hasWorkEvidence(health.queue)) {
      return "standby";
    }
    // A fresh heartbeat with work in flight is busy, not offline: the poll-stall
    // branch in healthContract exempts a busy worker, so this is a job inside its
    // own deadline, not a dead loop.
    if (state === "problem" && freshness === "fresh" && health.busy) return "busy";
    if (state === "problem") return "problem";
    if (freshness === "stale") return "problem";
    if (state === "busy" || state === "scan_running") return "busy";
    if (state === "starting" || state === "waking") return "waking";
    if (state === "degraded") return "degraded";
    if (state === "online") return "online";
    if (freshness === "fresh" && health.busy) return "busy";
    // No heartbeat has ever been written (or the health read failed): that is
    // an idle deployment or an unknown, not a dead worker. Red is reserved for
    // a heartbeat that WAS written and went stale.
    return freshness === "fresh" ? "waking" : "standby";
  }
  if (health.status === "ok") return "online";
  if (health.status === "degraded") return "degraded";
  if (freshness === "stale") return "problem";
  // An always-on worker that answers 503 error is not "standing by": the API
  // reports poll_loop_stalled only when the loop is genuinely stalled (a busy
  // worker is exempt server-side). Two placeholders prove nothing about the
  // worker: the badge's own failed fetch, and the frame before the first answer.
  if (
    health.status === "error"
    && !["health_pending", "health_unreachable"].includes(health.reason)
  ) {
    return "problem";
  }
  return "standby";
}

export default function SystemStatusBadge() {
  const clickCountRef = useRef(0);
  const canAdminSettings = can(useAccess(), "settings_admin");
  const [unlockedNotice, setUnlockedNotice] = useState(false);
  const [health, setHealth] = useState({
    status: "error",
    // Placeholder only: nothing has been asked yet. Not the API's
    // "heartbeat_absent" reason, which is a real answer about the worker.
    reason: "health_pending",
    worker: "offline",
    deployPaused: false,
    heartbeatFreshness: "absent",
    onDemandWorker: false,
    displayState: null,
  });

  useEffect(() => {
    let isMounted = true;

    async function checkHealth() {
      try {
        const res = await fetch("/api/health/detail", { cache: "no-store" });
        const data = await res.json().catch(() => null);
        if (!data || typeof data !== "object") throw new Error(`HTTP ${res.status}`);
        if (isMounted) setHealth(data);
      } catch {
        if (isMounted) {
          setHealth({
            status: "error",
            reason: "health_unreachable",
            worker: "unknown",
            deployPaused: false,
            heartbeatFreshness: "unknown",
            onDemandWorker: false,
            displayState: null,
          });
        }
      }
    }

    checkHealth();
    const interval = setInterval(checkHealth, 4000);
    return () => {
      isMounted = false;
      clearInterval(interval);
    };
  }, []);

  const state = displayStateOf(health);
  const theme = THEMES[state] || THEMES.problem;
  const Icon = theme.icon;
  const workerDisplay = health.busy === true ? "busy" : (health.worker || "unknown");
  const workerLabel = `${workerDisplay}${health.workerKind ? ` (${health.workerKind})` : ""}`;
  const heartbeatLabel = health.heartbeatFreshness || "unknown";
  const reasonLabel = health.reason || "unknown";
  const recentFailures = Number(health.consecutiveDegradedOrFailedJobs) || 0;

  const handleModelClick = () => {
    if (!canAdminSettings) return;
    clickCountRef.current += 1;
    if (clickCountRef.current >= 5) {
      if (typeof window !== "undefined") {
        window.__qc_admin_unlocked = true;
        window.dispatchEvent(new CustomEvent("qc-admin-unlocked", { detail: { unlocked: true } }));
      }
      setUnlockedNotice(true);
      setTimeout(() => setUnlockedNotice(false), 3000);
      clickCountRef.current = 0;
    }
  };

  return (
    <div
      data-testid="system-status-badge"
      data-status={state}
      style={{
        padding: "14px 16px",
        borderRadius: "12px",
        background: theme.bg,
        border: theme.border,
        transition: "all 0.3s ease",
      }}
    >
      <div
        data-testid="system-status-label"
        onClick={handleModelClick}
        style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "8px", cursor: "default", userSelect: "none" }}
      >
        <Icon size={16} color={theme.color} />
        <span style={{ fontSize: "12px", fontWeight: "700", color: theme.color, letterSpacing: "0.04em" }}>
          {theme.label}
        </span>
      </div>

      <div
        style={{
          fontSize: "11px",
          lineHeight: "1.6",
          color: "var(--text-muted)",
          fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
        }}
      >
        {state === "standby" && (
          <div>Standby: starts automatically when work is queued</div>
        )}
        {state === "waking" && (
          <div>Work is queued. Waiting for the worker heartbeat.</div>
        )}
        {state === "busy" && (
          <div>Worker: {workerLabel}</div>
        )}
        {(state === "online" || state === "degraded") && (
          <>
            <div>Worker: {workerLabel}</div>
            <div>Heartbeat: {heartbeatLabel}</div>
            {state === "degraded" && recentFailures >= 3 && (
              <div>Last {recentFailures} jobs degraded</div>
            )}
          </>
        )}
        {state === "problem" && (
          <>
            <div>Worker: {workerLabel}</div>
            <div>Heartbeat: {heartbeatLabel}</div>
            {health.message ? (
              <div>{health.message}</div>
            ) : (
              <div>
                Status: <span style={{ color: "#ef4444", fontWeight: "700" }}>{reasonLabel}</span>
              </div>
            )}
          </>
        )}
      </div>

      {unlockedNotice && (
        <div
          style={{
            marginTop: "8px",
            padding: "4px 8px",
            borderRadius: "6px",
            background: "rgba(16, 185, 129, 0.15)",
            border: "1px solid rgba(16, 185, 129, 0.3)",
            fontSize: "10px",
            fontWeight: "600",
            color: "#10b981",
            textAlign: "center",
          }}
        >
          Admin Mode Unlocked
        </div>
      )}
    </div>
  );
}
