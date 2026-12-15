"use client";

import { useState, useEffect } from "react";
import {
  Link2,
  ExternalLink,
  Lock,
  Unlock,
  Clock,
  CheckCircle2,
  AlertCircle,
  TrendingUp,
  RefreshCw,
  ShieldAlert,
  Calendar,
  Eye,
  Heart,
  MessageCircle,
  Share2,
} from "lucide-react";

import { FORECAST_PLATFORM_LIST } from "../analyzer/analyzerHelpers";

function getCheckpointBadge(cp, isLinked) {
  if (!isLinked) return null;
  const actualStatus = cp?.actualStatus || cp?.data?.status || null;
  const jobStatus = cp?.jobStatus || null;
  if (actualStatus === "on_time") {
    return { label: "on time", bg: "rgba(16, 185, 129, 0.14)", color: "var(--pass)", border: "rgba(16, 185, 129, 0.3)" };
  }
  if (actualStatus === "late") {
    return { label: "late", bg: "rgba(245, 158, 11, 0.14)", color: "var(--recommended)", border: "rgba(245, 158, 11, 0.3)" };
  }
  if (jobStatus === "retry") {
    return { label: "retry", bg: "rgba(245, 158, 11, 0.14)", color: "var(--recommended)", border: "rgba(245, 158, 11, 0.3)" };
  }
  if (jobStatus === "missed") {
    return { label: "missed", bg: "rgba(148, 163, 184, 0.14)", color: "var(--text-muted)", border: "rgba(148, 163, 184, 0.3)" };
  }
  if (jobStatus === "failed") {
    return { label: "failed", bg: "rgba(239, 68, 68, 0.14)", color: "var(--must-fix)", border: "rgba(239, 68, 68, 0.3)" };
  }
  if (jobStatus === "unsupported") {
    return { label: "unsupported", bg: "rgba(148, 163, 184, 0.14)", color: "var(--text-muted)", border: "rgba(148, 163, 184, 0.3)" };
  }
  if (jobStatus === "pending" || jobStatus === "running" || (isLinked && !cp?.isLogged)) {
    return { label: "pending", bg: "rgba(6, 182, 212, 0.12)", color: "var(--accent-cyan)", border: "rgba(6, 182, 212, 0.25)" };
  }
  return null;
}

function formatPlatformLabel(platform) {
  const key = String(platform || "").trim().toLowerCase();
  if (key === "instagram" || key === "ig" || key === "instagram_reels" || key === "instagram_reel") return "Instagram";
  if (key === "tiktok" || key === "tt") return "TikTok";
  if (key === "facebook" || key === "fb" || key === "facebook_reels" || key === "facebook_reel") return "Facebook";
  if (key === "youtube" || key === "yt" || key === "youtube_shorts" || key === "youtube_short") return "YouTube";
  return platform ? String(platform) : null;
}

function SinglePlatformLinkRow({
  predictionRunId = null,
  jobId = null,
  platform = null,
  autoTracking = true,
  embedded = false,
  initialUrl = null,
  initialPlatformPostId = null,
  initialLinkedAt = null,
  predictedP50 = 0,
  predictedP25 = 0,
  predictedP75 = 0,
  onLinkUpdated = null,
}) {
  const [postUrl, setPostUrl] = useState(initialUrl || "");
  const [platformPostId, setPlatformPostId] = useState(initialPlatformPostId || "");
  const [publishedAt, setPublishedAt] = useState("");
  const [linkedUrl, setLinkedUrl] = useState(initialUrl || null);
  const [linkedAt, setLinkedAt] = useState(initialLinkedAt || null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [successMsg, setSuccessMsg] = useState(null);

  // Admin Unlink Modal State
  const [showUnlinkModal, setShowUnlinkModal] = useState(false);
  const [adminKey, setAdminKey] = useState("");
  const [unlinkLoading, setUnlinkLoading] = useState(false);
  const [unlinkError, setUnlinkError] = useState(null);

  // Checkpoints State
  const [checkpoints, setCheckpoints] = useState([]);
  const [checkpointsLoading, setCheckpointsLoading] = useState(false);

  const isLinked = Boolean(linkedUrl);
  const platformLabel = formatPlatformLabel(platform);

  const fetchCheckpoints = async (isActive = null) => {
    const checkActive = typeof isActive === "function" ? isActive : () => true;
    if (!autoTracking) return;
    if (!predictionRunId && !jobId) return;
    setCheckpointsLoading(true);
    try {
      const param = predictionRunId
        ? `predictionRunId=${encodeURIComponent(predictionRunId)}`
        : `jobId=${encodeURIComponent(jobId)}${platform ? `&platform=${encodeURIComponent(platform)}` : ""}`;
      const res = await fetch(`/api/prediction/checkpoints?${param}`);
      const data = await res.json();
      if (checkActive() && data.success && data.statusGrid) {
        setCheckpoints(data.statusGrid);
      }
    } catch (err) {
      console.error("Failed to fetch checkpoints:", err);
    } finally {
      if (checkActive()) {
        setCheckpointsLoading(false);
      }
    }
  };

  useEffect(() => {
    let active = true;
    setPostUrl(initialUrl || "");
    setPlatformPostId(initialPlatformPostId || "");
    setPublishedAt("");
    setLinkedUrl(initialUrl || null);
    setLinkedAt(initialLinkedAt || null);
    setError(null);
    setSuccessMsg(null);
    setShowUnlinkModal(false);
    setAdminKey("");
    setUnlinkError(null);
    setCheckpoints([]);

    if (autoTracking && (predictionRunId || jobId)) {
      fetchCheckpoints(() => active);
    }
    return () => {
      active = false;
    };
  }, [predictionRunId, jobId, initialUrl, initialPlatformPostId, initialLinkedAt, autoTracking]);

  const handleLinkPost = async (e) => {
    e.preventDefault();
    if (!postUrl.trim()) {
      setError("Please enter a valid post URL.");
      return;
    }
    if (!publishedAt) {
      setError("Please enter the post publish date and time.");
      return;
    }
    const parsedPublishDate = new Date(publishedAt);
    if (Number.isNaN(parsedPublishDate.getTime())) {
      setError("Please enter a valid publish date and time.");
      return;
    }
    if (parsedPublishDate.getTime() > Date.now() + 5 * 60 * 1000) {
      setError("Publish date and time cannot be more than 5 minutes in the future.");
      return;
    }

    setLoading(true);
    setError(null);
    setSuccessMsg(null);

    try {
      const res = await fetch("/api/prediction/link-post", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-key": adminKey.trim() },
        body: JSON.stringify({
          predictionRunId,
          jobId,
          platform,
          publishedPostUrl: postUrl.trim(),
          publishedPlatformPostId: platformPostId.trim() || null,
          publishedAt: parsedPublishDate.toISOString(),
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to link post.");
      }

      setLinkedUrl(data.publishedPostUrl);
      setLinkedAt(data.postLinkedAt);
      setSuccessMsg(
        autoTracking
          ? "Video successfully linked to published post! Actual tracking activated."
          : "Video successfully linked to published post. No automatic tracking yet for this platform.",
      );
      if (autoTracking) fetchCheckpoints();
      if (onLinkUpdated) onLinkUpdated(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleUnlinkPost = async (e) => {
    e.preventDefault();
    if (!adminKey.trim()) {
      setUnlinkError("Admin key is required.");
      return;
    }

    setUnlinkLoading(true);
    setUnlinkError(null);

    try {
      const res = await fetch("/api/prediction/unlink-post", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-admin-key": adminKey.trim(),
        },
        body: JSON.stringify({
          predictionRunId,
          jobId,
          platform,
          deleteActuals: false,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Failed to unlink post.");
      }

      setLinkedUrl(null);
      setAdminKey("");
      setLinkedAt(null);
      setPostUrl("");
      setPlatformPostId("");
      setShowUnlinkModal(false);
      setAdminKey("");
      setSuccessMsg("Post unlinked by admin override.");
      if (autoTracking) fetchCheckpoints();
      if (onLinkUpdated) onLinkUpdated({ publishedPostUrl: null, postLinkedAt: null });
    } catch (err) {
      setUnlinkError(err.message);
    } finally {
      setAdminKey("");
      setUnlinkLoading(false);
    }
  };

  return (
    <div
      className={embedded ? undefined : "glass-panel"}
      data-testid={`post-linking-panel-${String(platform || "unknown").toLowerCase()}`}
      style={embedded
        ? {
            padding: "18px",
            borderRadius: "12px",
            background: "rgba(0, 0, 0, 0.22)",
            border: "1px solid var(--border-subtle)",
          }
        : { padding: "24px" }}
    >
      {/* Header */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          borderBottom: "1px solid var(--border-subtle)",
          paddingBottom: embedded ? "12px" : "16px",
          marginBottom: embedded ? "16px" : "20px",
          flexWrap: "wrap",
          gap: "12px",
        }}
      >
        {embedded ? (
          <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
            {platformLabel && (
              <span
                data-testid="linking-platform-badge"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  fontSize: "12px",
                  fontWeight: "700",
                  padding: "3px 10px",
                  borderRadius: "9999px",
                  background: "rgba(6, 182, 212, 0.14)",
                  color: "var(--accent-cyan)",
                  border: "1px solid rgba(6, 182, 212, 0.3)",
                }}
              >
                {platformLabel}
              </span>
            )}
            {isLinked ? (
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "4px",
                  fontSize: "11px",
                  fontWeight: "600",
                  padding: "2px 8px",
                  borderRadius: "9999px",
                  background: "rgba(16, 185, 129, 0.15)",
                  color: "var(--pass)",
                  border: "1px solid rgba(16, 185, 129, 0.3)",
                }}
              >
                <Lock size={12} /> Locked & Tracking
              </span>
            ) : (
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "4px",
                  fontSize: "11px",
                  fontWeight: "600",
                  padding: "2px 8px",
                  borderRadius: "9999px",
                  background: "rgba(245, 158, 11, 0.15)",
                  color: "var(--recommended)",
                  border: "1px solid rgba(245, 158, 11, 0.3)",
                }}
              >
                <Clock size={12} /> Awaiting Distribution
              </span>
            )}
          </div>
        ) : (
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <div
            style={{
              padding: "10px",
              borderRadius: "10px",
              background: "rgba(6, 182, 212, 0.12)",
              color: "var(--accent-cyan)",
              border: "1px solid rgba(6, 182, 212, 0.25)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Link2 size={20} />
          </div>
          <div>
            <h3 style={{ fontSize: "16px", fontWeight: "700", color: "#fff", display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
              Video & Post Performance Linking
              {platformLabel && (
                <span
                  data-testid="linking-platform-badge"
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    fontSize: "11px",
                    fontWeight: "600",
                    padding: "2px 8px",
                    borderRadius: "9999px",
                    background: "rgba(6, 182, 212, 0.14)",
                    color: "var(--accent-cyan)",
                    border: "1px solid rgba(6, 182, 212, 0.3)",
                  }}
                >
                  {platformLabel}
                </span>
              )}
              {isLinked ? (
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "4px",
                    fontSize: "11px",
                    fontWeight: "600",
                    padding: "2px 8px",
                    borderRadius: "9999px",
                    background: "rgba(16, 185, 129, 0.15)",
                    color: "var(--pass)",
                    border: "1px solid rgba(16, 185, 129, 0.3)",
                  }}
                >
                  <Lock size={12} /> Locked & Tracking
                </span>
              ) : (
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "4px",
                    fontSize: "11px",
                    fontWeight: "600",
                    padding: "2px 8px",
                    borderRadius: "9999px",
                    background: "rgba(245, 158, 11, 0.15)",
                    color: "var(--recommended)",
                    border: "1px solid rgba(245, 158, 11, 0.3)",
                  }}
                >
                  <Clock size={12} /> Awaiting Distribution
                </span>
              )}
            </h3>
            <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "2px" }}>
              {isLinked
                ? "Track actual distribution view counts against the predicted baseline at 24h, 72h, 7d, and 30d checkpoints."
                : "Link the live published post URL once distributed to capture actuals and calibrate future forecasting accuracy."}
            </p>
          </div>
        </div>
        )}

        {isLinked && (
          <button
            onClick={() => setShowUnlinkModal(true)}
            style={{
              padding: "6px 14px",
              borderRadius: "8px",
              background: "rgba(239, 68, 68, 0.12)",
              border: "1px solid rgba(239, 68, 68, 0.3)",
              color: "var(--must-fix)",
              fontSize: "12px",
              fontWeight: "600",
              cursor: "pointer",
              display: "flex",
              alignItems: "center",
              gap: "6px",
              transition: "all var(--duration-fast) var(--ease-out)",
            }}
          >
            <Unlock size={14} /> Admin Unlink
          </button>
        )}
      </div>

      {/* Status Messages */}
      {error && (
        <div
          style={{
            padding: "12px 16px",
            borderRadius: "8px",
            background: "rgba(239, 68, 68, 0.12)",
            border: "1px solid rgba(239, 68, 68, 0.3)",
            color: "var(--must-fix)",
            fontSize: "12px",
            display: "flex",
            alignItems: "center",
            gap: "8px",
            marginBottom: "16px",
          }}
        >
          <AlertCircle size={16} style={{ flexShrink: 0 }} />
          <span>{error}</span>
        </div>
      )}
      {successMsg && (
        <div
          style={{
            padding: "12px 16px",
            borderRadius: "8px",
            background: "rgba(16, 185, 129, 0.12)",
            border: "1px solid rgba(16, 185, 129, 0.3)",
            color: "var(--pass)",
            fontSize: "12px",
            display: "flex",
            alignItems: "center",
            gap: "8px",
            marginBottom: "16px",
          }}
        >
          <CheckCircle2 size={16} style={{ flexShrink: 0 }} />
          <span>{successMsg}</span>
        </div>
      )}

      {/* Unlinked State: Form */}
      {!isLinked ? (
        <form onSubmit={handleLinkPost}>
          <div style={{ display: "grid", gridTemplateColumns: "2fr 1fr 1fr", gap: "14px", marginBottom: "16px" }}>
            <div>
              <label style={{ display: "block", fontSize: "12px", fontWeight: "600", color: "var(--text-secondary)", marginBottom: "6px" }}>
                Published Post URL <span style={{ color: "var(--accent-pink)" }}>*</span>
              </label>
              <input
                type="url"
                placeholder="https://www.instagram.com/reel/... or https://www.tiktok.com/@..."
                value={postUrl}
                onChange={(e) => setPostUrl(e.target.value)}
                style={{
                  width: "100%",
                  padding: "10px 14px",
                  borderRadius: "8px",
                  background: "rgba(0, 0, 0, 0.35)",
                  border: "1px solid var(--border-subtle)",
                  color: "#fff",
                  fontSize: "12px",
                  outline: "none",
                  boxSizing: "border-box",
                  fontFamily: "inherit",
                }}
                required
              />
            </div>

            <div>
              <label style={{ display: "block", fontSize: "12px", fontWeight: "600", color: "var(--text-secondary)", marginBottom: "6px" }}>
                Publish Date & Time <span style={{ color: "var(--must-fix)" }}>*</span>
              </label>
              <input
                type="datetime-local"
                value={publishedAt}
                onChange={(e) => setPublishedAt(e.target.value)}
                required
                style={{
                  width: "100%",
                  padding: "10px 14px",
                  borderRadius: "8px",
                  background: "rgba(0, 0, 0, 0.35)",
                  border: "1px solid var(--border-subtle)",
                  color: "#fff",
                  fontSize: "12px",
                  outline: "none",
                  boxSizing: "border-box",
                  fontFamily: "inherit",
                }}
              />
            </div>

            <div>
              <label style={{ display: "block", fontSize: "12px", fontWeight: "600", color: "var(--text-secondary)", marginBottom: "6px" }}>
                Platform Post ID <span style={{ color: "var(--text-muted)", fontWeight: "400" }}>(Optional)</span>
              </label>
              <input
                type="text"
                placeholder="e.g. 71928374928"
                value={platformPostId}
                onChange={(e) => setPlatformPostId(e.target.value)}
                style={{
                  width: "100%",
                  padding: "10px 14px",
                  borderRadius: "8px",
                  background: "rgba(0, 0, 0, 0.35)",
                  border: "1px solid var(--border-subtle)",
                  color: "#fff",
                  fontSize: "12px",
                  outline: "none",
                  boxSizing: "border-box",
                  fontFamily: "inherit",
                }}
              />
            </div>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", paddingTop: "4px" }}>
            <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
              * Once set, linking is locked to guarantee data integrity across 4 tracking checkpoints.
            </span>
            <button
              type="submit"
              disabled={loading}
              style={{
                background: "linear-gradient(135deg, var(--accent-fill), var(--accent-deep))",
                color: "#fff",
                padding: "9px 20px",
                borderRadius: "8px",
                border: "none",
                fontWeight: "700",
                fontSize: "12px",
                cursor: loading ? "not-allowed" : "pointer",
                opacity: loading ? 0.7 : 1,
                display: "flex",
                alignItems: "center",
                gap: "8px",
                boxShadow: "0 4px 14px rgba(var(--accent-rgb), 0.3)",
                transition: "all var(--duration-fast) var(--ease-out)",
              }}
            >
              {loading ? (
                <>
                  <RefreshCw size={14} className="animate-spin" /> Linking Post...
                </>
              ) : (
                <>
                  <Link2 size={14} /> Link Published Post
                </>
              )}
            </button>
          </div>
        </form>
      ) : (
        /* Linked State: Summary Banner */
        <div
          style={{
            padding: "16px 20px",
            borderRadius: "10px",
            background: "rgba(0, 0, 0, 0.25)",
            border: "1px solid var(--border-subtle)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: "24px",
            flexWrap: "wrap",
            gap: "12px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "12px", minWidth: 0 }}>
            <div
              style={{
                padding: "8px",
                borderRadius: "8px",
                background: "rgba(6, 182, 212, 0.12)",
                color: "var(--accent-cyan)",
                flexShrink: 0,
              }}
            >
              <ExternalLink size={16} />
            </div>
            <div style={{ minWidth: 0 }}>
              <a
                href={linkedUrl}
                target="_blank"
                rel="noreferrer"
                style={{
                  fontSize: "13px",
                  fontWeight: "700",
                  color: "var(--accent-cyan)",
                  textDecoration: "none",
                  display: "block",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                }}
              >
                {linkedUrl}
              </a>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "11px", color: "var(--text-muted)", marginTop: "2px" }}>
                <span>Linked: {linkedAt ? new Date(linkedAt).toLocaleString() : "Recently"}</span>
                <span>•</span>
                {autoTracking ? (
                  <span style={{ color: "var(--pass)", fontWeight: "600" }}>Automatic refetch active</span>
                ) : (
                  <span
                    data-testid={`link-row-no-tracking-${String(platform || "unknown").toLowerCase()}`}
                    style={{ color: "var(--text-muted)", fontWeight: "600" }}
                  >
                    No automatic tracking yet
                  </span>
                )}
              </div>
            </div>
          </div>

          {autoTracking && (
            <div style={{ display: "flex", alignItems: "center", gap: "12px", flexShrink: 0 }}>
              <button
                onClick={fetchCheckpoints}
                disabled={checkpointsLoading}
                style={{
                  padding: "6px 14px",
                  borderRadius: "8px",
                  background: "rgba(255, 255, 255, 0.06)",
                  border: "1px solid var(--border-subtle)",
                  color: "var(--text-secondary)",
                  fontSize: "12px",
                  fontWeight: "600",
                  cursor: checkpointsLoading ? "not-allowed" : "pointer",
                  display: "flex",
                  alignItems: "center",
                  gap: "6px",
                  transition: "all var(--duration-fast) var(--ease-out)",
                }}
              >
                <RefreshCw size={14} className={checkpointsLoading ? "animate-spin" : ""} /> Refresh Actuals
              </button>
            </div>
          )}
        </div>
      )}

      {!autoTracking && !isLinked && (
        <p
          data-testid={`link-row-no-tracking-${String(platform || "unknown").toLowerCase()}`}
          style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "10px" }}
        >
          No automatic tracking yet — your link will still be saved.
        </p>
      )}

      {/* 4-Checkpoint Tracking Grid */}
      {autoTracking && (
      <div data-testid="checkpoints-grid" style={{ marginTop: "20px" }}>
        <h4 style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.8px", marginBottom: "12px", display: "flex", alignItems: "center", gap: "6px" }}>
          <Calendar size={14} color="var(--accent-cyan)" /> Checkpoint Schedule (24h, 72h, 7d, 30d)
        </h4>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "14px" }}>
          {(checkpoints.length > 0 ? checkpoints : [
            { checkpoint: "24h", isLogged: false, dueAt: null, data: null },
            { checkpoint: "72h", isLogged: false, dueAt: null, data: null },
            { checkpoint: "7d", isLogged: false, dueAt: null, data: null },
            { checkpoint: "30d", isLogged: false, dueAt: null, data: null },
          ]).map((cp) => {
            const hasData = Boolean(cp.isLogged && cp.data);
            const actualViews = hasData ? Number(cp.data.actualViews || 0) : null;
            const diff = hasData ? Number(cp.data.diffViews || 0) : null;
            const errorPct = hasData ? Number(cp.data.errorPct || 0) : null;
            const withinRange = hasData ? Boolean(cp.data.withinRange) : null;
            const statusBadge = getCheckpointBadge(cp, isLinked);

            return (
              <div
                key={cp.checkpoint}
                style={{
                  padding: "16px",
                  borderRadius: "12px",
                  background: hasData ? "rgba(0, 0, 0, 0.3)" : "rgba(0, 0, 0, 0.15)",
                  border: hasData ? "1px solid rgba(255, 255, 255, 0.12)" : "1px solid var(--border-subtle)",
                  opacity: !isLinked ? 0.6 : 1,
                  transition: "all var(--duration-fast) var(--ease-out)",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "6px", marginBottom: "10px", flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                    <span
                      style={{
                        fontSize: "11px",
                        fontWeight: "700",
                        color: "#fff",
                        padding: "2px 8px",
                        borderRadius: "6px",
                        background: "rgba(255, 255, 255, 0.08)",
                        border: "1px solid var(--border-subtle)",
                      }}
                    >
                      {cp.checkpoint}
                    </span>
                    {statusBadge && (
                      <span
                        data-testid={`checkpoint-status-${cp.checkpoint}`}
                        style={{
                          fontSize: "10px",
                          fontWeight: "600",
                          padding: "2px 7px",
                          borderRadius: "9999px",
                          background: statusBadge.bg,
                          color: statusBadge.color,
                          border: `1px solid ${statusBadge.border}`,
                          textTransform: "lowercase",
                        }}
                      >
                        {statusBadge.label}
                      </span>
                    )}
                  </div>
                  {hasData ? (
                    <span
                      style={{
                        fontSize: "10px",
                        fontWeight: "700",
                        padding: "2px 8px",
                        borderRadius: "9999px",
                        background: withinRange ? "rgba(16, 185, 129, 0.15)" : "rgba(245, 158, 11, 0.15)",
                        color: withinRange ? "var(--pass)" : "var(--recommended)",
                        border: withinRange ? "1px solid rgba(16, 185, 129, 0.3)" : "1px solid rgba(245, 158, 11, 0.3)",
                      }}
                    >
                      {withinRange ? "Within Range" : `${errorPct}% Error`}
                    </span>
                  ) : isLinked ? (
                    <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>
                      {cp.dueAt ? `Due ${new Date(cp.dueAt).toLocaleDateString()}` : "Pending"}
                    </span>
                  ) : null}
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between" }}>
                    <span style={{ fontSize: "11px", color: "var(--text-secondary)" }}>Actual Views:</span>
                    <span style={{ fontSize: "14px", fontWeight: "800", color: "#fff" }}>
                      {hasData ? actualViews.toLocaleString() : "--"}
                    </span>
                  </div>

                  <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", fontSize: "11px" }}>
                    <span style={{ color: "var(--text-muted)" }}>Predicted P50:</span>
                    <span style={{ color: "var(--text-secondary)", fontWeight: "600" }}>
                      {predictedP50 > 0 ? predictedP50.toLocaleString() : "--"}
                    </span>
                  </div>

                  {hasData && (
                    <div
                      style={{
                        paddingTop: "6px",
                        borderTop: "1px solid var(--border-subtle)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        fontSize: "11px",
                      }}
                    >
                      <span style={{ color: "var(--text-secondary)", display: "flex", alignItems: "center", gap: "4px" }}>
                        <TrendingUp size={12} color="var(--accent-cyan)" /> Delta:
                      </span>
                      <span style={{ fontWeight: "700", color: diff >= 0 ? "var(--pass)" : "var(--must-fix)" }}>
                        {diff >= 0 ? "+" : ""}{diff.toLocaleString()}
                      </span>
                    </div>
                  )}

                  {hasData && (cp.data.actualLikes > 0 || cp.data.actualComments > 0) && (
                    <div
                      style={{
                        paddingTop: "4px",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        fontSize: "10px",
                        color: "var(--text-muted)",
                      }}
                    >
                      <span style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                        <Heart size={10} color="var(--accent-pink)" /> {cp.data.actualLikes.toLocaleString()}
                      </span>
                      <span style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                        <MessageCircle size={10} color="var(--accent-cyan)" /> {cp.data.actualComments.toLocaleString()}
                      </span>
                      <span style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                        <Share2 size={10} color="var(--pass)" /> {cp.data.actualShares.toLocaleString()}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      )}

      {/* Admin Unlink Modal */}
      {showUnlinkModal && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 1000,
            backgroundColor: "rgba(0, 0, 0, 0.8)",
            backdropFilter: "blur(10px)",
            WebkitBackdropFilter: "blur(10px)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "16px",
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowUnlinkModal(false);
          }}
        >
          <div
            className="glass-panel"
            style={{
              backgroundColor: "var(--bg-secondary)",
              border: "1px solid var(--border-subtle)",
              borderRadius: "var(--radius-lg)",
              maxWidth: "440px",
              width: "100%",
              padding: "24px",
              boxShadow: "0 24px 48px -12px rgba(0, 0, 0, 0.7)",
              display: "flex",
              flexDirection: "column",
              gap: "16px",
              animation: "fadeInUp 0.2s var(--ease-out) forwards",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "12px", color: "var(--must-fix)" }}>
              <div
                style={{
                  padding: "10px",
                  borderRadius: "10px",
                  background: "rgba(239, 68, 68, 0.12)",
                  border: "1px solid rgba(239, 68, 68, 0.3)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <ShieldAlert size={20} />
              </div>
              <div>
                <h3 style={{ fontSize: "14px", fontWeight: "800", color: "#fff" }}>Admin Unlink Confirmation</h3>
                <p style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "2px" }}>Security override required to clear post linking</p>
              </div>
            </div>

            <p style={{ fontSize: "12px", color: "var(--text-secondary)", lineHeight: 1.5 }}>
              Unlinking will remove the link to <strong style={{ color: "#fff" }}>{linkedUrl}</strong>. Existing checkpoint actuals will be preserved unless explicitly purged.
            </p>

            {unlinkError && (
              <div
                style={{
                  padding: "10px 14px",
                  borderRadius: "8px",
                  background: "rgba(239, 68, 68, 0.12)",
                  border: "1px solid rgba(239, 68, 68, 0.3)",
                  color: "var(--must-fix)",
                  fontSize: "12px",
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                }}
              >
                <AlertCircle size={16} style={{ flexShrink: 0 }} />
                <span>{unlinkError}</span>
              </div>
            )}

            <form onSubmit={handleUnlinkPost} style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
              <div>
                <label style={{ display: "block", fontSize: "12px", fontWeight: "600", color: "var(--text-secondary)", marginBottom: "6px" }}>
                  Admin Security Key
                </label>
                <input
                  type="password"
                  placeholder="Enter admin authorization key..."
                  value={adminKey}
                  onChange={(e) => setAdminKey(e.target.value)}
                  style={{
                    width: "100%",
                    padding: "10px 14px",
                    borderRadius: "8px",
                    background: "rgba(0, 0, 0, 0.35)",
                    border: "1px solid var(--border-subtle)",
                    color: "#fff",
                    fontSize: "12px",
                    outline: "none",
                    boxSizing: "border-box",
                    fontFamily: "inherit",
                  }}
                  required
                />
              </div>

              <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: "10px", paddingTop: "4px" }}>
                <button
                  type="button"
                  onClick={() => setShowUnlinkModal(false)}
                  style={{
                    padding: "8px 16px",
                    borderRadius: "8px",
                    border: "1px solid var(--border-subtle)",
                    background: "rgba(255, 255, 255, 0.05)",
                    color: "var(--text-secondary)",
                    fontSize: "12px",
                    fontWeight: "600",
                    cursor: "pointer",
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={unlinkLoading}
                  style={{
                    padding: "8px 18px",
                    borderRadius: "8px",
                    background: "linear-gradient(135deg, #ef4444, #dc2626)",
                    color: "#fff",
                    fontSize: "12px",
                    fontWeight: "700",
                    border: "none",
                    cursor: unlinkLoading ? "not-allowed" : "pointer",
                    opacity: unlinkLoading ? 0.7 : 1,
                    display: "flex",
                    alignItems: "center",
                    gap: "6px",
                    boxShadow: "0 4px 14px rgba(239, 68, 68, 0.3)",
                  }}
                >
                  {unlinkLoading ? <RefreshCw size={14} className="animate-spin" /> : <Unlock size={14} />}
                  Confirm Unlink
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

function MultiPlatformPostLinkingPanel({ jobId = null, predictions }) {
  const initialLinked = () => {
    const map = {};
    for (const { id } of FORECAST_PLATFORM_LIST) {
      map[id] = Boolean(predictions?.[id]?.publishedPostUrl);
    }
    return map;
  };

  const [selectedPlatforms, setSelectedPlatforms] = useState([]);
  const [linkedMap, setLinkedMap] = useState(initialLinked);

  useEffect(() => {
    setSelectedPlatforms([]);
    setLinkedMap(() => {
      const map = {};
      for (const { id } of FORECAST_PLATFORM_LIST) {
        map[id] = Boolean(predictions?.[id]?.publishedPostUrl);
      }
      return map;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobId]);

  useEffect(() => {
    setLinkedMap((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const { id } of FORECAST_PLATFORM_LIST) {
        if (predictions?.[id]?.publishedPostUrl && !next[id]) {
          next[id] = true;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [predictions]);

  const isSelected = (id) => Boolean(linkedMap[id] || selectedPlatforms.includes(id));

  const togglePlatform = (id) => {
    const pred = predictions?.[id] || null;
    if (!pred || !pred.id) return;
    if (linkedMap[id]) return;
    setSelectedPlatforms((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const activeRows = FORECAST_PLATFORM_LIST.filter(({ id }) => {
    const pred = predictions?.[id] || null;
    return Boolean(pred && pred.id && isSelected(id));
  });

  return (
    <div className="glass-panel" data-testid="video-post-linking-panel" style={{ padding: "24px" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "12px", marginBottom: "16px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <div
            style={{
              padding: "10px",
              borderRadius: "10px",
              background: "rgba(6, 182, 212, 0.12)",
              color: "var(--accent-cyan)",
              border: "1px solid rgba(6, 182, 212, 0.25)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Link2 size={18} />
          </div>
          <div>
            <h3 style={{ fontSize: "16px", fontWeight: "700", color: "#fff" }}>
              Video &amp; Post Performance Linking
            </h3>
            <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "2px" }}>
              Select the platforms where you posted this video to link URLs and track results.
            </p>
          </div>
        </div>
      </div>

      <div
        data-testid="link-platform-chips"
        style={{ display: "flex", flexWrap: "wrap", gap: "10px", marginBottom: activeRows.length > 0 ? "20px" : "0" }}
      >
        {FORECAST_PLATFORM_LIST.map(({ id, label }) => {
          const pred = predictions?.[id] || null;
          const hasRun = Boolean(pred && pred.id);
          const isLinked = Boolean(linkedMap[id]);
          const active = hasRun && isSelected(id);
          const disabledNote = !pred
            ? "No forecast for this older report"
            : !pred.id
              ? "Not enough data"
              : null;

          return (
            <button
              key={id}
              type="button"
              data-testid={`link-platform-chip-${id}`}
              aria-pressed={active}
              disabled={!hasRun}
              title={disabledNote || (isLinked ? `${label} is linked (unlink to remove)` : `Toggle ${label}`)}
              onClick={() => togglePlatform(id)}
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-start",
                gap: "2px",
                padding: "8px 14px",
                borderRadius: "10px",
                fontSize: "12px",
                fontWeight: "700",
                cursor: !hasRun ? "not-allowed" : isLinked ? "default" : "pointer",
                opacity: !hasRun ? 0.5 : 1,
                background: active ? "rgba(6, 182, 212, 0.16)" : "rgba(255, 255, 255, 0.04)",
                border: active ? "1px solid var(--accent-cyan)" : "1px solid var(--border-subtle)",
                color: active ? "#fff" : "var(--text-secondary)",
              }}
            >
              <span style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <span>{label}</span>
                {isLinked && (
                  <span style={{ fontSize: "10px", color: "var(--pass)", fontWeight: "700" }}>
                    Linked
                  </span>
                )}
              </span>
              {disabledNote && (
                <span style={{ fontSize: "10px", color: "var(--text-muted)", fontWeight: "500" }}>
                  {disabledNote}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {activeRows.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
          {activeRows.map(({ id, autoTracking }) => {
            const pred = predictions[id];
            return (
              <SinglePlatformLinkRow
                key={`${jobId || "job"}-${id}-${pred.id}`}
                predictionRunId={pred.id}
                jobId={jobId}
                platform={id}
                autoTracking={autoTracking}
                embedded={true}
                initialUrl={pred.publishedPostUrl}
                initialPlatformPostId={pred.publishedPlatformPostId}
                initialLinkedAt={pred.postLinkedAt}
                predictedP50={pred.p50}
                predictedP25={pred.p25}
                predictedP75={pred.p75}
                onLinkUpdated={(data) => {
                  const nowLinked = Boolean(data?.publishedPostUrl);
                  setLinkedMap((prev) => ({ ...prev, [id]: nowLinked }));
                  if (nowLinked) {
                    setSelectedPlatforms((prev) => (prev.includes(id) ? prev : [...prev, id]));
                  }
                }}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function PostLinkingPanel(props) {
  if (props.predictions && typeof props.predictions === "object") {
    return <MultiPlatformPostLinkingPanel jobId={props.jobId} predictions={props.predictions} />;
  }
  return <SinglePlatformLinkRow {...props} />;
}
