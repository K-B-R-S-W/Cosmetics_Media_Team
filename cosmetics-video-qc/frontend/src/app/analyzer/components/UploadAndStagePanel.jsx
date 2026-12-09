"use client";

import { CheckCircle2, Loader2, Play, Square, UploadCloud } from "lucide-react";
import { stageCircleState } from "@/lib/analyzerStages";

export default function UploadAndStagePanel({
  isDragging,
  selectedFile,
  maxUploadMb,
  optionalChecksRow,
  analyzing,
  activeJobId,
  canceling,
  stages,
  stageIndex,
  shownProgress,
  shownProgressPct,
  analysisCompleted,
  stopLabel,
  onSetIsDragging,
  onSelectFile,
  onFileError,
  onStartAnalysis,
  onCancelAnalysis,
}) {
  return (
    <div className="glass-panel" data-testid="upload-card" style={{ padding: "24px", marginBottom: "24px" }}>
      <div
        data-testid="upload-dropzone"
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onSetIsDragging(true);
        }}
        onDragEnter={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onSetIsDragging(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onSetIsDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onSetIsDragging(false);
          if (e.dataTransfer.files && e.dataTransfer.files[0]) {
            const file = e.dataTransfer.files[0];
            const validTypes = ["video/mp4", "video/quicktime"];
            const validExtensions = [".mp4", ".mov"];
            const ext = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
            if (validTypes.includes(file.type) || validExtensions.includes(ext)) {
              onSelectFile(file);
            } else {
              onFileError("Invalid file format. Only MP4 and MOV video files are supported.");
            }
          }
        }}
        onClick={() => {
          const input = document.createElement("input");
          input.type = "file";
          input.accept = "video/mp4,video/quicktime";
          input.onchange = (e) => {
            if (e.target.files && e.target.files[0]) {
              onSelectFile(e.target.files[0]);
            }
          };
          input.click();
        }}
        style={{
          border: isDragging
            ? "2px dashed var(--accent-pink)"
            : selectedFile
            ? "2px solid var(--accent-pink)"
            : "2px dashed rgba(255,255,255,0.12)",
          borderRadius: "14px",
          padding: "36px", textAlign: "center", cursor: "pointer",
          background: isDragging
            ? "rgba(244, 63, 94, 0.12)"
            : selectedFile
            ? "rgba(244, 63, 94, 0.05)"
            : "rgba(0,0,0,0.2)",
          transition: "all 0.2s ease",
        }}
      >
        <UploadCloud size={42} color="var(--accent-pink)" style={{ margin: "0 auto 12px" }} />
        <h3 style={{ fontSize: "16px", fontWeight: "700" }}>
          {selectedFile ? `Selected: ${selectedFile.name}` : "Upload Video for Analysis"}
        </h3>
        <p style={{ fontSize: "13px", color: "var(--text-muted)", marginTop: "6px" }}>
          {selectedFile
            ? `${(selectedFile.size / (1024 * 1024)).toFixed(1)} MB - Click to change video`
            : `Drag and drop MP4 or MOV (9:16 vertical, 4:5 portrait, 1:1 square, or 16:9; up to ${maxUploadMb} MB)`}
        </p>
      </div>

      <div className="upload-actions-section" data-testid="analyzer-controls">
        {optionalChecksRow}

        <div className="upload-footer-bar" data-testid="upload-footer-bar">
          <div className="upload-file-summary" data-testid="upload-file-summary">
            {selectedFile ? (
              <>
                <span style={{ fontSize: "12px", fontWeight: "700", color: "#fff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={selectedFile.name}>
                  {selectedFile.name}
                </span>
                <span style={{ fontSize: "11px", color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                  {(selectedFile.size / (1024 * 1024)).toFixed(1)} MB
                </span>
                <button
                  type="button"
                  data-testid="upload-change-file"
                  onClick={() => {
                    const input = document.createElement("input");
                    input.type = "file";
                    input.accept = "video/mp4,video/quicktime";
                    input.onchange = (e) => {
                      if (e.target.files && e.target.files[0]) {
                        onSelectFile(e.target.files[0]);
                      }
                    };
                    input.click();
                  }}
                  style={{
                    fontSize: "11px", fontWeight: "700", color: "var(--accent-cyan)",
                    background: "transparent", border: "none", padding: 0, cursor: "pointer",
                  }}
                >
                  Change
                </button>
              </>
            ) : (
              <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>No video selected</span>
            )}
          </div>

          <div className="analyzer-row-action">
            <button
              data-testid="run-analysis"
              disabled={analyzing}
              onClick={() => onStartAnalysis()}
              style={{
                background: analyzing ? "rgba(255,255,255,0.1)" : "linear-gradient(135deg, #f43f5e, #e11d48)",
                color: "#fff",
                padding: "10px 24px", borderRadius: "10px", border: "none",
                fontWeight: "700", fontSize: "13px", display: "flex", alignItems: "center", gap: "8px",
                cursor: analyzing ? "not-allowed" : "pointer",
                boxShadow: analyzing ? "none" : "0 4px 14px rgba(244, 63, 94, 0.35)",
              }}
            >
              {analyzing ? (
                <>
                  <Loader2 size={16} className="animate-spin" />
                  <span>Running Pipeline...</span>
                </>
              ) : (
                <>
                  <Play size={16} fill="#fff" />
                  <span>Run Deep Analysis</span>
                </>
              )}
            </button>
            {analyzing && activeJobId && (
              <button
                type="button"
                disabled={canceling}
                onClick={onCancelAnalysis}
                style={{
                  background: "rgba(239, 68, 68, 0.14)", color: "#fca5a5",
                  padding: "10px 18px", borderRadius: "10px",
                  border: "1px solid rgba(239, 68, 68, 0.55)",
                  fontWeight: "700", fontSize: "13px", display: "flex",
                  alignItems: "center", gap: "8px",
                  cursor: canceling ? "not-allowed" : "pointer",
                  opacity: canceling ? 0.65 : 1,
                }}
              >
                {canceling ? <Loader2 size={16} className="animate-spin" /> : <Square size={14} fill="currentColor" />}
                <span>{canceling ? "Stopping..." : stopLabel}</span>
              </button>
            )}
          </div>
        </div>
      </div>

      <div data-testid="analysis-progress-panel" style={{ marginTop: "24px", paddingTop: "20px", borderTop: "1px solid var(--border-subtle)" }}>
        {analyzing && (
          <div style={{ marginBottom: "16px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
              <span style={{ fontSize: "12px", color: "var(--text-secondary)", fontWeight: "600" }}>
                Active Analysis in Progress: {stages[stageIndex] || "Processing"}
              </span>
              <span data-testid="analysis-progress-pct" style={{ fontSize: "12px", color: "var(--accent-pink)", fontWeight: "700" }}>
                {shownProgressPct}%
              </span>
            </div>
            <div style={{ width: "100%", height: "6px", borderRadius: "9999px", background: "rgba(255,255,255,0.06)", overflow: "hidden" }}>
              <div
                data-testid="analysis-progress-bar"
                style={{
                  width: `${Math.max(shownProgress, 5)}%`,
                  height: "100%",
                  background: "linear-gradient(90deg, #f43f5e, #10b981)",
                  transition: "width 0.4s ease",
                }}
              />
            </div>
          </div>
        )}
        <div className="stage-rail">
          {stages.map((stage, idx) => {
            const circleState = stageCircleState(idx, {
              currentIndex: stageIndex,
              analyzing,
              completed: analysisCompleted,
            });
            return (
              <div key={stage} style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "6px", textAlign: "center" }}>
                <div
                  data-testid={`stage-circle-${idx}`}
                  data-state={circleState}
                  className={circleState === "active" ? "animate-pulse" : ""}
                  style={{
                    width: "28px", height: "28px", borderRadius: "50%",
                    background: circleState === "done" || circleState === "active" ? "rgba(16, 185, 129, 0.2)" : "rgba(255,255,255,0.05)",
                    border: circleState === "done" || circleState === "active" ? "1px solid #10b981" : "1px solid var(--border-subtle)",
                    display: "flex", alignItems: "center", justifyContent: "center",
                    transition: "all 0.24s var(--ease-out)",
                  }}
                >
                  {circleState === "done" ? (
                    <CheckCircle2 size={16} color="#10b981" />
                  ) : circleState === "active" ? (
                    <Loader2 size={16} color="#10b981" className="animate-spin" />
                  ) : (
                    <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>{idx + 1}</span>
                  )}
                </div>
                <span style={{ fontSize: "10px", fontWeight: "600", color: circleState === "done" || circleState === "active" ? "var(--text-primary)" : "var(--text-muted)" }}>
                  {stage}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
