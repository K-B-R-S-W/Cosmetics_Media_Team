"use client";

import { useState } from "react";
import { AlertCircle, AlertTriangle, Check, Download, Sparkles, UploadCloud, XCircle } from "lucide-react";
import { shouldShowAiFindersOffNote } from "@/lib/reportMapping";
import { buildVerdictSummary, formatAudioLevel, formatVoiceMusic, formatClassificationLabel, groupEarlierVideos } from "../analyzerHelpers";

function PresenterRepeatItem({ p }) {
  const [expanded, setExpanded] = useState(false);
  const groups = groupEarlierVideos(p.earlierVideos);
  const hasStructured = p.recentCount > 0 && p.recentWindow > 0 && groups.length > 0;
  const visibleGroups = expanded ? groups : groups.slice(0, 3);
  const hiddenCount = Math.max(0, groups.length - 3);

  return (
    <div
      data-testid="presenter-repeat-item"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "10px",
        padding: "14px 16px",
        borderRadius: "10px",
        background: "rgba(251, 191, 36, 0.08)",
        border: "1px solid rgba(251, 191, 36, 0.25)",
      }}
    >
      <div style={{ display: "flex", alignItems: "flex-start", gap: "12px", minWidth: 0 }}>
        {p.thumbnail && (
          // eslint-disable-next-line @next/next/no-img-element -- external presenter thumbnail
          <img
            src={p.thumbnail}
            alt="Presenter"
            width={56}
            height={56}
            style={{ width: "56px", height: "56px", borderRadius: "8px", objectFit: "cover", flexShrink: 0 }}
          />
        )}
        <div style={{ display: "flex", flexDirection: "column", gap: "8px", minWidth: 0, flex: 1 }}>
          <p style={{ fontSize: "13px", fontWeight: "700", color: "#fff", margin: 0, lineHeight: 1.4 }}>{p.message}</p>

          {hasStructured ? (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
              <span
                data-testid="presenter-seen-chip"
                style={{
                  fontSize: "11px",
                  fontWeight: "700",
                  padding: "3px 9px",
                  borderRadius: "999px",
                  background: "rgba(251, 191, 36, 0.16)",
                  border: "1px solid rgba(251, 191, 36, 0.38)",
                  color: "#fcd34d",
                }}
              >
                {p.recentWindow === 1
                  ? "Also in your previous video"
                  : `In ${p.recentCount} of your previous ${p.recentWindow} videos`}
              </span>
              {p.inARow > 0 && p.recentWindow > 1 && (
                <span
                  data-testid="presenter-streak-chip"
                  style={{
                    fontSize: "11px",
                    fontWeight: "700",
                    padding: "3px 9px",
                    borderRadius: "999px",
                    background: "rgba(239, 68, 68, 0.14)",
                    border: "1px solid rgba(239, 68, 68, 0.35)",
                    color: "#fca5a5",
                  }}
                >
                  {p.inARow === 1 ? "Including the previous video" : `Previous ${p.inARow} videos in a row`}
                </span>
              )}
            </div>
          ) : p.detail ? (
            <p data-testid="presenter-fallback-detail" style={{ fontSize: "12px", color: "var(--text-secondary)", margin: 0 }}>{p.detail}</p>
          ) : null}
        </div>
      </div>

      {hasStructured && (
        <div data-testid="presenter-earlier-list" style={{ display: "flex", flexDirection: "column", gap: "5px" }}>
          <span style={{ fontSize: "10px", fontWeight: "800", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
            Earlier videos
          </span>
          {visibleGroups.map((g) => (
            <div
              key={g.filename}
              data-testid="presenter-earlier-row"
              style={{
                display: "flex",
                alignItems: "baseline",
                justifyContent: "space-between",
                gap: "10px",
                flexWrap: "wrap",
                padding: "6px 10px",
                borderRadius: "7px",
                background: "rgba(0, 0, 0, 0.25)",
                border: "1px solid rgba(255, 255, 255, 0.06)",
                fontSize: "12px",
                minWidth: 0,
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "6px", minWidth: 0, flex: "1 1 160px" }}>
                <span
                  title={g.filename}
                  data-testid="presenter-earlier-filename"
                  style={{
                    color: "#fff",
                    fontWeight: "600",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                    minWidth: 0,
                  }}
                >
                  {g.filename}
                </span>
                {g.count > 1 && (
                  <span
                    data-testid="presenter-earlier-count"
                    style={{
                      fontSize: "10px",
                      fontWeight: "700",
                      color: "#fcd34d",
                      padding: "1px 6px",
                      borderRadius: "999px",
                      background: "rgba(251, 191, 36, 0.14)",
                      whiteSpace: "nowrap",
                      flexShrink: 0,
                    }}
                  >
                    {g.count} videos
                  </span>
                )}
              </div>
              <span style={{ fontSize: "11px", color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                {g.datesSummary}
              </span>
            </div>
          ))}
          {hiddenCount > 0 && (
            <button
              type="button"
              data-testid="presenter-show-all"
              onClick={() => setExpanded((prev) => !prev)}
              style={{
                alignSelf: "flex-start",
                marginTop: "2px",
                fontSize: "11px",
                fontWeight: "700",
                color: "var(--accent-cyan)",
                background: "transparent",
                border: "none",
                padding: 0,
                cursor: "pointer",
              }}
            >
              {expanded ? "Show fewer" : `Show all (${groups.length})`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default function ReportVerdictSection({
  reportData,
  verdictView,
  verdictColors,
  classificationMissing = false,
  reportIsDegraded,
  degradedCount,
  unavailableNames,
  unavailableReasons,
  intelligenceNotes,
  presenterNotes,
  repeatingPresenters,
  pdfBusy,
  pdfNotice,
  onExportPdf,
  onRecheck = null,
  recheckDisabled = false,
}) {
  const verdictSummary = buildVerdictSummary({
    mustFixCount: reportData.mustFixCount,
    recommendedCount: reportData.recommendedCount,
    reportIsDegraded,
  });
  const classificationLabel = formatClassificationLabel(reportData.classification, classificationMissing);
  const audioLevel = formatAudioLevel(reportData.audioLoudness, reportData.audioTruePeak);
  const voiceMusic = formatVoiceMusic(reportData.audioVoiceMusic);
  const audioColor = audioLevel.tone === "pass"
    ? "var(--pass)"
    : audioLevel.tone === "warn"
      ? "var(--recommended)"
      : "#fff";
  return (
    <>
      <div className="glass-panel" data-testid="verdict-card" style={{ padding: "24px", marginTop: "24px", marginBottom: "24px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "16px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "16px", minWidth: 0, flex: "1 1 320px" }}>
            <div style={{
              width: "48px", height: "48px", borderRadius: "12px",
              background: verdictColors.background,
              display: "flex", alignItems: "center", justifyContent: "center",
            }}>
              {verdictView.tone === "pass" ? <Check size={28} color={verdictColors.color} />
                : verdictView.tone === "warn" ? <AlertTriangle size={28} color={verdictColors.color} />
                : verdictView.tone === "fail" ? <XCircle size={28} color={verdictColors.color} />
                : <AlertCircle size={28} color={verdictColors.color} />}
            </div>
            <div style={{ minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap", minWidth: 0 }}>
                <h2 data-testid="overall-verdict" style={{ fontSize: "20px", fontWeight: "800", color: "#fff", minWidth: 0, overflowWrap: "anywhere" }}>
                  Overall Verdict: {verdictView.label}
                </h2>
                <span data-testid="classification-badge" style={{
                  fontSize: "11px", fontWeight: "700", padding: "3px 8px", borderRadius: "6px",
                  background: "rgba(6, 182, 212, 0.15)",
                  color: "var(--brand)",
                  border: "1px solid rgba(6, 182, 212, 0.3)",
                }}>
                  {classificationLabel}
                </span>
              </div>
              <p data-testid="verdict-summary" style={{ fontSize: "13px", color: "var(--text-secondary)", marginTop: "4px" }}>
                {verdictSummary}
              </p>
            </div>
          </div>

          <div style={{ display: "flex", gap: "20px", alignItems: "flex-start", flexWrap: "wrap", justifyContent: "flex-end", minWidth: 0, rowGap: "10px" }}>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "4px", textAlign: "center" }} data-testid="verdict-fix-block">
              <span data-testid="verdict-fix-label" style={{ fontSize: "11px", lineHeight: "14px", color: "var(--text-muted)", fontWeight: "700" }}>Must fix</span>
              <p data-testid="verdict-fix-count" style={{ fontSize: "20px", lineHeight: "26px", fontWeight: "800", color: reportData.mustFixCount > 0 ? "var(--must-fix)" : "#fff" }}>
                {reportData.mustFixCount}
              </p>
            </div>
            <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "4px", textAlign: "center" }} data-testid="verdict-check-block">
              <span data-testid="verdict-check-label" style={{ fontSize: "11px", lineHeight: "14px", color: "var(--text-muted)", fontWeight: "700" }}>To check</span>
              <p data-testid="verdict-check-count" style={{
                fontSize: "20px",
                lineHeight: "26px",
                fontWeight: "800",
                color: "var(--recommended)",
              }}>
                {reportData.recommendedCount}
              </p>
            </div>
            <div data-testid="verdict-loudness" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "4px", textAlign: "center", borderLeft: "1px solid var(--border-subtle)", paddingLeft: "16px" }}>
              <span data-testid="verdict-loudness-label" style={{ fontSize: "11px", lineHeight: "14px", color: "var(--text-muted)", fontWeight: "700" }}>Audio</span>
              <p data-testid="verdict-loudness-value" style={{ fontSize: "14px", lineHeight: "26px", fontWeight: "700", color: audioColor }}>
                {audioLevel.label}
              </p>
              {audioLevel.detail && (
                <p data-testid="verdict-loudness-detail" style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "600" }}>
                  {audioLevel.detail}
                </p>
              )}
              {voiceMusic && (
                <div
                  data-testid="verdict-voice-music"
                  title="Estimated from separated audio. Informational, not a pass/fail check."
                  style={{ display: "flex", flexDirection: "column", gap: "2px", maxWidth: "190px" }}
                >
                  {voiceMusic.lines.map((line) => (
                    <p key={line} style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "600" }}>{line}</p>
                  ))}
                </div>
              )}
            </div>
            <div data-testid="verdict-export" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "4px", borderLeft: "1px solid var(--border-subtle)", paddingLeft: "16px" }}>
              <span aria-hidden="true" data-testid="verdict-export-label" style={{ fontSize: "11px", lineHeight: "14px", fontWeight: "700", visibility: "hidden" }}>PDF</span>
              <button
                data-testid="verdict-export-button"
                onClick={onExportPdf}
                disabled={pdfBusy}
                style={{
                  display: "flex", alignItems: "center", gap: "8px",
                  padding: "9px 14px", borderRadius: "9px",
                  background: "rgba(var(--accent-rgb), 0.15)", border: "1px solid var(--accent-pink)",
                  color: "#fff", fontSize: "12px", fontWeight: "700",
                  cursor: pdfBusy ? "wait" : "pointer",
                }}
              >
                <Download size={14} />
                {pdfBusy ? "Preparing…" : "Export PDF"}
              </button>
              {onRecheck && (
                <button
                  type="button"
                  data-testid="verdict-recheck-button"
                  onClick={onRecheck}
                  disabled={recheckDisabled}
                  title={recheckDisabled ? "Wait until the running analysis is finished" : undefined}
                  style={{
                    display: "flex", alignItems: "center", gap: "8px", marginTop: "4px",
                    padding: "9px 14px", borderRadius: "9px", border: "none",
                    background: "linear-gradient(135deg, var(--accent-fill), var(--accent-deep))",
                    color: "#fff", fontSize: "12px", fontWeight: "700", whiteSpace: "nowrap",
                    cursor: recheckDisabled ? "not-allowed" : "pointer", opacity: recheckDisabled ? 0.6 : 1,
                  }}
                >
                  <UploadCloud size={14} />
                  Upload fixed version
                </button>
              )}
              {pdfNotice && (
                <span style={{ fontSize: "11px", color: "var(--recommended)" }}>{pdfNotice}</span>
              )}
            </div>
          </div>
        </div>
      </div>

      {reportIsDegraded && (
        <div
          data-testid="incomplete-review-note"
          style={{
            display: "flex",
            alignItems: "center",
            gap: "12px",
            padding: "12px 18px",
            marginBottom: "16px",
            borderRadius: "10px",
            background: "rgba(245, 158, 11, 0.12)",
            border: "1px solid rgba(245, 158, 11, 0.35)",
            color: "#fcd34d",
            fontSize: "13px",
          }}
        >
          <AlertTriangle size={18} style={{ flexShrink: 0 }} />
          <div>
            {degradedCount === 1 ? "1 check did not run" : `${degradedCount} checks did not run`}
            {unavailableNames.length > 0 && (
              <span data-testid="unavailable-check-names"> ({unavailableNames.join(", ")})</span>
            )}
            . Results below are partial.
            {unavailableReasons.length > 0 && (
              <ul data-testid="unavailable-check-reasons" style={{ margin: "6px 0 0 0", paddingLeft: "16px" }}>
                {unavailableReasons.filter((row) => row.reason).map((row) => (
                  <li key={row.id} style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
                    <strong style={{ color: "#fcd34d" }}>{row.label}</strong>: {row.reason}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {reportData.classification?.needsManualReview && (
        <div
          data-testid="low-classification-note"
          style={{
            display: "flex",
            alignItems: "center",
            gap: "12px",
            padding: "12px 18px",
            marginBottom: "16px",
            borderRadius: "10px",
            background: "rgba(245, 158, 11, 0.08)",
            border: "1px solid rgba(245, 158, 11, 0.3)",
            color: "var(--recommended)",
            fontSize: "13px",
          }}
        >
          <AlertCircle size={18} style={{ flexShrink: 0 }} />
          <span>Low classification confidence — content type may need manual verification.</span>
        </div>
      )}

      {shouldShowAiFindersOffNote(reportData) && (
        <div data-testid="ai-finders-report-note" style={{
          display: "flex", alignItems: "center", gap: "10px", padding: "12px 18px", marginBottom: "16px",
          borderRadius: "10px", background: "rgba(148, 163, 184, 0.1)", border: "1px solid rgba(148, 163, 184, 0.3)",
          color: "var(--text-secondary)", fontSize: "12px",
        }}>
          <Sparkles size={16} color="var(--text-muted)" />
          <span>AI review finders are off: only measured checks create issues.</span>
        </div>
      )}

      {reportData.aiSuggestions?.note && (
        <div data-testid="ai-review-note" style={{
          display: "flex", alignItems: "center", gap: "10px", padding: "12px 18px", marginBottom: "16px",
          borderRadius: "10px", background: "rgba(148, 163, 184, 0.1)", border: "1px solid rgba(148, 163, 184, 0.3)",
          color: "var(--text-secondary)", fontSize: "12px",
        }}>
          <Sparkles size={16} color="var(--text-muted)" />
          <span>{reportData.aiSuggestions.note}</span>
        </div>
      )}

      {intelligenceNotes.map((msg, idx) => (
        <div key={idx} data-testid="intelligence-warning-note" style={{
          display: "flex", alignItems: "center", gap: "10px", padding: "10px 16px", marginBottom: "16px",
          borderRadius: "10px", background: "rgba(148, 163, 184, 0.1)", border: "1px solid rgba(148, 163, 184, 0.3)",
          color: "var(--text-secondary)", fontSize: "12px",
        }}>
          <AlertCircle size={15} color="var(--text-muted)" style={{ flexShrink: 0 }} />
          <span>{msg}</span>
        </div>
      ))}

      {presenterNotes.map((msg, idx) => (
        <div key={idx} data-testid="presenter-warning-note" style={{
          display: "flex", alignItems: "center", gap: "10px", padding: "10px 16px", marginBottom: "16px",
          borderRadius: "10px", background: "rgba(148, 163, 184, 0.1)", border: "1px solid rgba(148, 163, 184, 0.3)",
          color: "var(--text-secondary)", fontSize: "12px",
        }}>
          <AlertCircle size={15} color="var(--text-muted)" style={{ flexShrink: 0 }} />
          <span>{msg}</span>
        </div>
      ))}

      {repeatingPresenters.length > 0 && (
        <div data-testid="presenters-card" className="glass-panel" style={{ padding: "18px 20px", marginBottom: "16px" }}>
          <h3 style={{ fontSize: "14px", fontWeight: "700", marginBottom: "12px" }}>Presenters</h3>
          <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            {repeatingPresenters.map((p, idx) => (
              <PresenterRepeatItem key={p.personId || idx} p={p} />
            ))}
          </div>
        </div>
      )}
    </>
  );
}
