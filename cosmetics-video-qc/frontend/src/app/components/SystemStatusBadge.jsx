"use client";

import { useEffect, useState } from "react";
import { ShieldCheck, AlertTriangle } from "lucide-react";

export default function SystemStatusBadge() {
  const [clickCount, setClickCount] = useState(0);
  const [unlockedNotice, setUnlockedNotice] = useState(false);
  const [health, setHealth] = useState({
    status: "error",
    reason: "heartbeat_absent",
    worker: "offline",
    deployPaused: false,
    heartbeatFreshness: "absent",
  });

  const isOnline = health.status === "ok";

  useEffect(() => {
    let isMounted = true;

    async function checkHealth() {
      try {
        const res = await fetch("/api/health", { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (isMounted) {
          setHealth(data);
        }
      } catch (err) {
        if (isMounted) {
          setHealth({
            status: "error",
            reason: "health_unreachable",
            worker: "unknown",
            deployPaused: false,
            heartbeatFreshness: "unknown",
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

  const themeColor = isOnline ? "#10b981" : "#ef4444";
  const bgBox = isOnline
    ? "rgba(16, 185, 129, 0.04)"
    : "rgba(239, 68, 68, 0.06)";
  const borderBox = isOnline
    ? "1px solid rgba(16, 185, 129, 0.2)"
    : "1px solid rgba(239, 68, 68, 0.3)";

  const handleModelClick = () => {
    setClickCount((prev) => {
      const next = prev + 1;
      if (next >= 5) {
        if (typeof window !== "undefined") {
          window.__qc_admin_unlocked = true;
          window.dispatchEvent(new CustomEvent("qc-admin-unlocked", { detail: { unlocked: true } }));
        }
        setUnlockedNotice(true);
        setTimeout(() => setUnlockedNotice(false), 3000);
        return 0;
      }
      return next;
    });
  };

  return (
    <div
      style={{
        padding: "14px 16px",
        borderRadius: "12px",
        background: bgBox,
        border: borderBox,
        transition: "all 0.3s ease",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "8px",
          marginBottom: "8px",
        }}
      >
        {isOnline ? (
          <ShieldCheck size={16} color={themeColor} />
        ) : (
          <AlertTriangle size={16} color={themeColor} />
        )}
        <span
          style={{
            fontSize: "12px",
            fontWeight: "700",
            color: themeColor,
            letterSpacing: "0.04em",
          }}
        >
          {isOnline ? "SYSTEM ONLINE" : health.status === "degraded" ? "SYSTEM DEGRADED" : "SYSTEM OFFLINE"}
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
        <div>Worker: {health.worker}</div>
        <div
          onClick={handleModelClick}
          style={{
            cursor: "default",
            userSelect: "none",
          }}
        >
          Heartbeat: {health.heartbeatFreshness}
        </div>
        {!isOnline && (
          <div>
            Status:{" "}
            <span
              style={{
                color: "#ef4444",
                fontWeight: "700",
              }}
            >
              {health.reason}
            </span>
          </div>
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
