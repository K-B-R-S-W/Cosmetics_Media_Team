"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertCircle, AlertTriangle, Loader2, UploadCloud, X } from "lucide-react";
import { useDialogBehaviour } from "@/app/competitors/useDialogBehaviour";
import { OPTIONAL_CHECKS } from "@/lib/optionalChecks";
import { compareWithVersions, differenceWarning, fileProblem, readVideoMeta } from "@/lib/recheckFile";
import { startedByLabel } from "../analyzerHelpers";

const buttonStyle = {
  padding: "9px 16px", borderRadius: "8px", fontSize: "12px", fontWeight: "700", cursor: "pointer",
  border: "1px solid var(--border-subtle)", background: "transparent", color: "var(--text-secondary)",
};
const primaryStyle = {
  ...buttonStyle, border: "none", color: "#fff",
  background: "linear-gradient(135deg, var(--accent-fill), var(--accent-deep))",
};
const count = (value, one, many) => `${value} ${value === 1 ? one : many}`;

function Notice({ tone, testId, children }) {
  const isError = tone === "error";
  const Icon = isError ? AlertCircle : AlertTriangle;
  return (
    <div
      role="alert"
      data-testid={testId}
      style={{
        display: "flex", gap: "10px", alignItems: "flex-start", marginTop: "14px", padding: "11px 13px",
        borderRadius: "9px", fontSize: "12px", lineHeight: 1.5, overflowWrap: "anywhere",
        color: isError ? "#fca5a5" : "#fcd34d",
        background: isError ? "rgba(239, 68, 68, 0.12)" : "rgba(245, 158, 11, 0.12)",
        border: `1px solid ${isError ? "rgba(239, 68, 68, 0.35)" : "rgba(245, 158, 11, 0.35)"}`,
      }}
    >
      <Icon size={15} style={{ flexShrink: 0, marginTop: "1px" }} aria-hidden="true" />
      <span>{children}</span>
    </div>
  );
}

/** Upload a fixed version (V2, V3...) of an analysed video. Mounted only while open. */
export default function RecheckDialog({ jobId, maxUploadMb, onClose, onSubmit, onWatchJob }) {
  const [info, setInfo] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [dragging, setDragging] = useState(false);
  // { file, sha256, checking, error, warning }
  const [picked, setPicked] = useState(null);
  const pickRef = useRef(0);
  const inputRef = useRef(null);
  const { panelRef, onOverlayClick } = useDialogBehaviour(true, onClose);

  const load = useCallback(async () => {
    setLoadError(null);
    setInfo(null);
    try {
      const response = await fetch(`/api/analyze/${jobId}/recheck`, { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok || payload.error) throw new Error(payload.error || "This video could not be loaded");
      setInfo(payload);
    } catch (error) {
      setLoadError(error.message || "This video could not be loaded");
    }
  }, [jobId]);

  useEffect(() => { load(); }, [load]);

  const pick = async (file) => {
    if (!file) return;
    const turn = ++pickRef.current; // a newer choice wins over a slower older one
    const problem = fileProblem(file, maxUploadMb);
    if (problem) {
      setPicked({ file, error: problem });
      return;
    }
    setPicked({ file, checking: true });
    try {
      const [same, meta] = await Promise.all([compareWithVersions(file, info.files), readVideoMeta(file)]);
      if (turn !== pickRef.current) return;
      setPicked({
        file,
        sha256: same.sha256,
        error: same.sameAs
          ? `This is exactly the same file as version ${same.sameAs}. Export the fixed video and choose that file.`
          : null,
        warning: differenceWarning(info, meta),
      });
    } catch {
      if (turn === pickRef.current) setPicked({ file, error: "This file could not be read. Please choose it again." });
    }
  };

  const ready = Boolean(picked && !picked.checking && !picked.error);
  const checks = OPTIONAL_CHECKS.filter((check) => info?.optionalChecks.includes(check.id));

  let body;
  if (loadError) {
    body = (
      <>
        <Notice tone="error" testId="recheck-load-error">{loadError}</Notice>
        <button type="button" data-testid="recheck-retry" onClick={load} style={{ ...buttonStyle, marginTop: "14px" }}>Try again</button>
      </>
    );
  } else if (!info) {
    body = (
      <p role="status" data-testid="recheck-loading" style={{ display: "flex", gap: "8px", alignItems: "center", padding: "28px 0", fontSize: "13px", color: "var(--text-secondary)" }}>
        <Loader2 size={16} className="animate-spin" /> Loading the earlier version…
      </p>
    );
  } else if (info.running) {
    body = (
      <>
        <Notice tone="warn" testId="recheck-running">
          A version of this video is already being checked by {startedByLabel(info.running.startedBy)}.
        </Notice>
        <button type="button" data-testid="recheck-watch" onClick={() => onWatchJob(info.running)} style={{ ...primaryStyle, marginTop: "14px" }}>Open it</button>
      </>
    );
  } else if (!info.canRecheck) {
    body = <Notice tone="warn" testId="recheck-not-needed">The latest version of this video has nothing left to fix.</Notice>;
  } else {
    body = (
      <>
        <p data-testid="recheck-summary" style={{ fontSize: "12px", color: "var(--text-secondary)", lineHeight: 1.55 }}>
          Version {info.nextVersion} is checked in full and compared with version {info.baseVersion}, which had{" "}
          {count(info.mustFixCount, "must-fix issue", "must-fix issues")} and{" "}
          {count(info.recommendedCount, "thing", "things")} to check.
        </p>
        <button
          type="button"
          data-testid="recheck-dropzone"
          onClick={() => inputRef.current?.click()}
          onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
          onDragLeave={() => setDragging(false)}
          onDrop={(event) => {
            event.preventDefault();
            setDragging(false);
            pick(event.dataTransfer.files?.[0]);
          }}
          style={{
            display: "block", width: "100%", marginTop: "16px", padding: "26px 16px", borderRadius: "12px",
            textAlign: "center", color: "#fff", cursor: "pointer", overflowWrap: "anywhere",
            border: `2px ${ready ? "solid" : "dashed"} ${dragging || ready ? "var(--accent-pink)" : "rgba(255,255,255,0.16)"}`,
            background: dragging ? "rgba(var(--accent-rgb), 0.12)" : "rgba(0,0,0,0.25)",
          }}
        >
          <UploadCloud size={30} color="var(--accent-pink)" style={{ margin: "0 auto 8px" }} aria-hidden="true" />
          <span style={{ display: "block", fontSize: "14px", fontWeight: "700" }}>
            {picked ? picked.file.name : "Choose or drop the fixed video"}
          </span>
          <span style={{ display: "block", marginTop: "4px", fontSize: "12px", color: "var(--text-muted)" }}>
            {picked?.checking ? "Checking the file…"
              : picked ? `${(picked.file.size / (1024 * 1024)).toFixed(1)} MB - click to change`
              : `MP4 or MOV, up to ${maxUploadMb} MB`}
          </span>
        </button>
        <input
          ref={inputRef}
          type="file"
          accept="video/mp4,video/quicktime"
          data-testid="recheck-file-input"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(event) => { pick(event.target.files?.[0]); event.target.value = ""; }}
          style={{ display: "none" }}
        />
        {picked?.error && <Notice tone="error" testId="recheck-file-error">{picked.error}</Notice>}
        {ready && picked.warning && <Notice tone="warn" testId="recheck-different">{picked.warning}</Notice>}
        <p data-testid="recheck-checks" style={{ marginTop: "14px", fontSize: "12px", color: "var(--text-muted)" }}>
          Extra checks, same as version {info.baseVersion}: {checks.length ? checks.map((check) => check.label).join(", ") : "none"}
        </p>
        <div style={{ display: "flex", justifyContent: "flex-end", flexWrap: "wrap", gap: "10px", marginTop: "20px" }}>
          <button type="button" data-testid="recheck-cancel" onClick={onClose} style={buttonStyle}>Cancel</button>
          <button
            type="button"
            data-testid="recheck-submit"
            disabled={!ready}
            onClick={() => onSubmit({
              jobId, file: picked.file, fileSha256: picked.sha256 || null, optionalChecks: info.optionalChecks,
            })}
            style={{ ...primaryStyle, opacity: ready ? 1 : 0.5, cursor: ready ? "pointer" : "not-allowed" }}
          >
            {ready && picked.warning ? "Continue anyway" : "Check fixed video"}
          </button>
        </div>
      </>
    );
  }

  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      onClick={onOverlayClick}
      style={{ position: "fixed", inset: 0, zIndex: 10000, background: "rgba(0,0,0,0.7)", display: "flex", alignItems: "center", justifyContent: "center", padding: "16px" }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label="Upload fixed version"
        tabIndex={-1}
        data-testid="recheck-dialog"
        className="glass-panel"
        style={{ width: "100%", maxWidth: "520px", maxHeight: "calc(100vh - 32px)", overflowY: "auto", padding: "22px", background: "#12121a" }}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "12px", marginBottom: "12px" }}>
          <div style={{ minWidth: 0 }}>
            <h3 style={{ fontSize: "16px", fontWeight: "800" }}>
              Upload fixed version{info?.canRecheck ? ` (V${info.nextVersion})` : ""}
            </h3>
            {info && (
              <p data-testid="recheck-filename" style={{ marginTop: "3px", fontSize: "13px", color: "#fff", overflowWrap: "anywhere" }}>{info.filename}</p>
            )}
          </div>
          <button type="button" aria-label="Close" data-testid="recheck-close" onClick={onClose} style={{ ...buttonStyle, display: "flex", padding: "8px", flexShrink: 0 }}>
            <X size={15} />
          </button>
        </div>
        {body}
      </div>
    </div>,
    document.body,
  );
}
