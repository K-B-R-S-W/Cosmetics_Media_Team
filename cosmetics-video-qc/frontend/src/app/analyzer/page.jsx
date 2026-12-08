"use client";

import { useState, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { 
  UploadCloud, AlertTriangle,
  CheckCircle2, Lock, Unlock, Play, RefreshCw, BarChart3, Inbox, Loader2,
  Check, XCircle, Sparkles, AlertCircle, Eye, Square, CircleDashed, CircleHelp,
  Download, History
} from "lucide-react";
import WhatIfSimulator from "../components/WhatIfSimulator";
import PostLinkingPanel from "../components/PostLinkingPanel";
import DiagnosticBreakdownModal from "../components/DiagnosticBreakdownModal";
import StartingNote from "../components/StartingNote";
import PageStatus from "../components/PageStatus";
import { mapStageNameToIndex, resolvePipelineDisplay, creepProgress, stageCircleState } from "@/lib/analyzerStages";
import { forecastDisplayState, FALLBACK_POOL_LABEL } from "@/lib/forecastDisplay";
import { mapHistoryRows, formatHistoryPlatforms } from "@/lib/historyList";
import { sameDisplayFilename } from "@/lib/duplicateJob";
import { proposedSlot, renderNarrativeMarkdown, formatSriLanka } from "@/lib/forecastNarrative";
import { OPTIONAL_CHECKS, OPTIONAL_CHECK_IDS } from "@/lib/optionalChecks";
// RUN 11 / F-06: one rule for an expired session, shared with the other pages.
import { handleUnauthorized } from "@/lib/sessionFetch";
import { AI_SUGGESTION_LABEL, NO_ISSUES_TEXT, shouldShowCtaVerdict, shouldShowAiFindersOffNote, verdictDisplayForReport, degradedStageCount, unavailableCheckNames, unavailableCheckReasons, intelligenceWarningMessages, presenterWarningMessages, classificationIncomplete, verdictTone, visibleIssues } from "@/lib/reportMapping";

// P3.4: rating -> existing badge class. A metric with no rating gets a neutral
// pill; a metric with no value says it was not measured.
const QUALITY_RATING_BADGE = {
  Excellent: "pass",
  Good: "pass",
  Fair: "recommended",
  Poor: "must-fix",
};

function qualityMetricPill(metric) {
  if (metric.value === null || metric.value === undefined) {
    return { text: "NOT MEASURED", badge: "visual" };
  }
  if (!metric.rating) {
    return { text: "NOT RATED", badge: "visual" };
  }
  return { text: metric.rating, badge: QUALITY_RATING_BADGE[metric.rating] || "visual" };
}

// One spacing value for every stacked report card.
const REPORT_CARD_GAP = "24px";


// P3.3 B2 (A4) + P5 STEP 1: the reconciled CTA verdict is shown next to the CTA
// finding only. The predicate lives in @/lib/reportMapping (shouldShowCtaVerdict),
// so the card is hidden when there is no CTA finding.

// RUN 8: the banner shows the email prefix, with the full address in the tooltip.
function startedByLabel(email) {
  const value = String(email || "").trim();
  if (!value || value.toLowerCase() === "unknown") return "unknown";
  return value.split("@")[0] || value;
}

function formatJobElapsed(value, now = Date.now()) {
  const started = Date.parse(value || "");
  if (!Number.isFinite(started)) return "unknown";
  const seconds = Math.max(0, Math.floor((now - started) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

export default function AnalyzerPage() {
  const [selectedPlatforms, setSelectedPlatforms] = useState([]);
  // W8: optional QC checks the operator ticked for THIS job. Empty = none, which
  // is the same behaviour as before this feature existed.
  const [optionalCheckIds, setOptionalCheckIds] = useState([]);
  const [analyzing, setAnalyzing] = useState(false);
  const [stageIndex, setStageIndex] = useState(-1);
  const [activeTab, setActiveTab] = useState("tiktok");
  const [reportData, setReportData] = useState(null);
  const [selectedFile, setSelectedFile] = useState(null);
  const [errorMessage, setErrorMessage] = useState(null);
  const [noticeMessage, setNoticeMessage] = useState(null);
  const [isDragging, setIsDragging] = useState(false);
  const [showPreprodSimulator, setShowPreprodSimulator] = useState(false);
  const [showDiagnosticModal, setShowDiagnosticModal] = useState(false);

  const [progressPct, setProgressPct] = useState(0);
  const [displayPct, setDisplayPct] = useState(0);
  const [activeJobId, setActiveJobId] = useState(null);
  const [jobStatus, setJobStatus] = useState(null);
  const [onDemandWorker, setOnDemandWorker] = useState(false);
  const [queuedSince, setQueuedSince] = useState(null);
  const [canceling, setCanceling] = useState(false);
  // P4.3: History list + PDF export state.
  const [historyJobs, setHistoryJobs] = useState([]);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState(null);
  // W4: keyset cursor for "load older". Null means this is the last page.
  const [historyCursor, setHistoryCursor] = useState(null);
  const [historyLoadingMore, setHistoryLoadingMore] = useState(false);
  const [pdfNotice, setPdfNotice] = useState(null);
  const [pdfBusy, setPdfBusy] = useState(false);
  const pollIntervalRef = useRef(null);
  // Display-only creep state: the bar moves toward the next worker milestone
  // without extra requests and never moves backwards.
  const displayPctRef = useRef(0);
  const progressTargetRef = useRef(0);
  const completedRef = useRef(false);
  // V1: team-wide AI-finders switch. It only affects new analyses.
  const [aiFindersState, setAiFindersState] = useState("off");
  const [aiFindersLoading, setAiFindersLoading] = useState(true);
  const [aiFindersSaving, setAiFindersSaving] = useState(false);
  const [aiFindersError, setAiFindersError] = useState(null);
  const [showAiFindersConfirm, setShowAiFindersConfirm] = useState(false);
  // RUN 8: every signed-in member sees the same queued/running jobs.
  const [activeJobs, setActiveJobs] = useState([]);
  const [stopTarget, setStopTarget] = useState(null);
  const [stoppingJobId, setStoppingJobId] = useState(null);
  // RUN 8: a duplicate warning names the running job before a second paid run.
  const [duplicatePrompt, setDuplicatePrompt] = useState(null);
  const activeJobIdsRef = useRef(new Set());
  // RUN 11 / F-06: at most one login redirect per page load.
  const redirectingRef = useRef(false);

  // RUN 11 / F-13: the upload limit the SERVER enforces. /api/analyze/upload-url
  // returns maxUploadMb (MAX_UPLOAD_MB, default 300); until the first response we show
  // the same default, so the copy can never disagree with enforcement.
  const [maxUploadMb, setMaxUploadMb] = useState(300);

  const platforms = [
    { id: "tiktok", label: "TikTok" },
    { id: "instagram", label: "Instagram" },
    { id: "facebook", label: "Facebook" },
    { id: "youtube", label: "YouTube Shorts" },
  ];

  const stages = [
    "Upload", "Preprocessing", "Transcription", "Vision Analysis", 
    "QC Judging", "Competitive Context", "Prediction", "Final Report"
  ];

  const clearActiveJob = () => {
    if (pollIntervalRef.current) {
      clearInterval(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }
    setActiveJobId(null);
    try {
      localStorage.removeItem("qc_active_job");
    } catch (_) {}
  };

  const pollJobStatus = (jobId, targetPlatforms = []) => {
    if (pollIntervalRef.current) {
      clearInterval(pollIntervalRef.current);
    }

    setActiveJobId(jobId);
    setAnalyzing(true);
    setJobStatus(null);
    setQueuedSince(null);
    setStageIndex(1);
    setDisplayPct(0);
    displayPctRef.current = 0;
    progressTargetRef.current = 0;
    completedRef.current = false;

    const checkStatus = async () => {
      try {
        const res = await fetch(`/api/analyze/${jobId}/status?ts=${Date.now()}`, {
          cache: "no-store",
        });
        if (!res.ok) {
          if (res.status === 404) {
            clearActiveJob();
            setAnalyzing(false);
            setErrorMessage("Active analysis job not found on server.");
            return;
          }
        }

        const data = await res.json();
        setJobStatus(data.status || null);
        setOnDemandWorker(Boolean(data.onDemandWorker));
        if (data.status === "queued") {
          setQueuedSince((current) => current || data.createdAt || new Date().toISOString());
        } else {
          setQueuedSince(null);
        }
        if (data.status === "cancelled") {
          clearActiveJob();
          setAnalyzing(false);
          setStageIndex(-1);
          setProgressPct(0);
          setDisplayPct(0);
          displayPctRef.current = 0;
          progressTargetRef.current = 0;
          completedRef.current = false;
          setErrorMessage(null);
          setNoticeMessage("Analysis stopped. No report was saved for this job.");
          return;
        }
        // RUN 11 / F-21: "waiting" is a reclaim in progress, so a row that still
        // carries the previous attempt's error message is NOT a terminal failure.
        const inFlight = ["running", "queued", "waiting"].includes(data.status);
        if (data.error && !inFlight) {
          clearActiveJob();
          setAnalyzing(false);
          setErrorMessage(data.error || "Analysis job failed");
          setStageIndex(-1);
          setDisplayPct(0);
          displayPctRef.current = 0;
          progressTargetRef.current = 0;
          completedRef.current = false;
          return;
        }

        if (data.progressPct !== undefined && data.progressPct !== null) {
          setProgressPct(data.progressPct);
        }

        const mappedIndex = data.currentStage ? mapStageNameToIndex(data.currentStage) : 0;
        const display = resolvePipelineDisplay({
          reportedPct: data.progressPct ?? 0,
          previousPct: displayPctRef.current,
          stageIndex: mappedIndex,
          status: data.status,
        });
        displayPctRef.current = display.displayPct;
        progressTargetRef.current = display.targetPct;
        completedRef.current = display.completed;
        setDisplayPct(display.displayPct);
        setStageIndex(display.currentIndex);

        if (data.status === "completed") {
          clearActiveJob();
          setStageIndex(stages.length - 1);
          setProgressPct(100);
          setDisplayPct(100);
          displayPctRef.current = 100;
          progressTargetRef.current = 100;
          completedRef.current = true;

          const reportRes = await fetch(`/api/analyze/${jobId}/report`);
          const reportJson = await reportRes.json();
          if (!reportRes.ok || reportJson.error) {
            throw new Error(reportJson.error || "Failed to retrieve analysis report");
          }

          setReportData(reportJson);
          loadHistory();
          const platformsToCheck = (targetPlatforms && targetPlatforms.length > 0)
            ? targetPlatforms
            : (data.targetPlatforms || ["tiktok"]);

          if (platformsToCheck.length > 0 && !platformsToCheck.includes(activeTab)) {
            setActiveTab(platformsToCheck[0]);
          }
          setAnalyzing(false);
        } else if (data.status === "failed") {
          clearActiveJob();
          setAnalyzing(false);
          setErrorMessage(data.error || "Video analysis pipeline encountered a failure.");
          setStageIndex(-1);
          setDisplayPct(0);
          displayPctRef.current = 0;
          progressTargetRef.current = 0;
          completedRef.current = false;
        }
      } catch (err) {
        setErrorMessage(err.message || "Network error while checking job progress");
      }
    };

    checkStatus();
    pollIntervalRef.current = setInterval(checkStatus, 2000);
  };

  // Local, display-only creep. No fetch and no change to the 2 s polling interval.
  useEffect(() => {
    if (!analyzing) return undefined;
    const timer = setInterval(() => {
      const next = creepProgress(displayPctRef.current, progressTargetRef.current, {
        completed: completedRef.current,
      });
      if (next !== displayPctRef.current) {
        displayPctRef.current = next;
        setDisplayPct(next);
      }
    }, 250);
    return () => clearInterval(timer);
  }, [analyzing]);

  useEffect(() => {
    try {
      const saved = localStorage.getItem("qc_active_job");
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed?.jobId) {
          pollJobStatus(parsed.jobId, parsed.platforms || []);
        }
      }
    } catch (_) {}

    return () => {
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
      }
    };
  }, []);

  const togglePlatform = (id) => {
    setSelectedPlatforms(prev => 
      prev.includes(id) ? prev.filter(p => p !== id) : [...prev, id]
    );
  };

  // P4.3: the History list reads the existing reports rows (one list route).
  const loadHistory = async () => {
    setHistoryLoading(true);
    setHistoryError(null);
    try {
      const res = await fetch("/api/analyze/history", { cache: "no-store" });
      // RUN 11 / F-06: an expired session signs out instead of showing a data error.
      if (handleUnauthorized(res, (path) => window.location.assign(path), redirectingRef)) return;
      const payload = await res.json();
      if (!res.ok || payload.error) {
        throw new Error(payload.error || "Unable to load analysis history");
      }
      setHistoryJobs(mapHistoryRows(payload.jobs || []));
      setHistoryCursor(payload.nextCursor || null);
    } catch (err) {
      setHistoryError(err.message || "Unable to load analysis history");
      setHistoryJobs([]);
      setHistoryCursor(null);
    } finally {
      setHistoryLoading(false);
    }
  };

  // RUN 8: read-only shared list. Hidden tabs stop asking; a job that leaves the
  // list means History changed for everyone, so reload it once.
  const loadActiveJobs = async ({ reloadHistoryOnRemoval = true } = {}) => {
    if (typeof document !== "undefined" && document.hidden) return [];
    try {
      const res = await fetch("/api/analyze/active", { cache: "no-store" });
      // RUN 11 / F-06: stop polling once the session is gone.
      if (handleUnauthorized(res, (path) => window.location.assign(path), redirectingRef)) return [];
      const payload = await res.json();
      if (!res.ok || payload.error) return [];
      const jobs = Array.isArray(payload.jobs) ? payload.jobs : [];
      const nextIds = new Set(jobs.map((job) => job.jobId));
      let removed = false;
      for (const id of activeJobIdsRef.current) {
        if (!nextIds.has(id)) {
          removed = true;
          break;
        }
      }
      activeJobIdsRef.current = nextIds;
      setActiveJobs(jobs);
      if (removed && reloadHistoryOnRemoval) loadHistory();
      return jobs;
    } catch (_) {
      return [];
    }
  };

  // W4: append the next page. Guarded so a double click cannot request twice.
  const loadMoreHistory = async () => {
    if (!historyCursor || historyLoadingMore) return;
    setHistoryLoadingMore(true);
    setHistoryError(null);
    try {
      const res = await fetch(
        `/api/analyze/history?cursor=${encodeURIComponent(historyCursor)}`,
        { cache: "no-store" },
      );
      // RUN 15 / F2-04: same rule as loadHistory above. Without it an expired session
      // painted the API's "Authentication required" as a data error and left the tab
      // signed in, still polling.
      if (handleUnauthorized(res, (path) => window.location.assign(path), redirectingRef)) return;
      const payload = await res.json();
      if (!res.ok || payload.error) {
        throw new Error(payload.error || "Unable to load older reports");
      }
      setHistoryJobs((prev) => [...prev, ...mapHistoryRows(payload.jobs || [])]);
      setHistoryCursor(payload.nextCursor || null);
    } catch (err) {
      setHistoryError(err.message || "Unable to load older reports");
    } finally {
      setHistoryLoadingMore(false);
    }
  };

  useEffect(() => {
    loadHistory();
  }, []);

  // RUN 8: 5 s shared-list poll. The existing 2 s per-job poll is untouched.
  useEffect(() => {
    loadActiveJobs();
    const timer = setInterval(() => {
      if (!document.hidden) loadActiveJobs();
    }, 5000);
    const onVisibilityChange = () => {
      if (!document.hidden) loadActiveJobs();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, []);

  const loadAiFinders = async () => {
    setAiFindersLoading(true);
    setAiFindersError(null);
    try {
      const res = await fetch("/api/settings/qc-ai-findings", { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || "Unable to load the AI finders setting");
      setAiFindersState(payload.state === "on" ? "on" : "off");
    } catch (err) {
      setAiFindersError(err.message || "Unable to load the AI finders setting");
    } finally {
      setAiFindersLoading(false);
    }
  };

  useEffect(() => {
    loadAiFinders();
  }, []);

  const saveAiFinders = async (nextState) => {
    setAiFindersSaving(true);
    setAiFindersError(null);
    try {
      const res = await fetch("/api/settings/qc-ai-findings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ state: nextState }),
      });
      const payload = await res.json();
      if (!res.ok) throw new Error(payload.error || "Unable to save the AI finders setting");
      setAiFindersState(payload.state === "on" ? "on" : "off");
      setShowAiFindersConfirm(false);
    } catch (err) {
      setAiFindersError(err.message || "Unable to save the AI finders setting");
    } finally {
      setAiFindersSaving(false);
    }
  };

  const onAiFindersToggle = () => {
    if (aiFindersLoading || aiFindersSaving) return;
    if (aiFindersState === "on") {
      saveAiFinders("off");
    } else {
      setShowAiFindersConfirm(true);
    }
  };

  // Clicking a History row opens the saved report through the existing report route.
  const openSavedReport = async (jobId) => {
    if (!jobId) return;
    setErrorMessage(null);
    setNoticeMessage(null);
    setPdfNotice(null);
    try {
      const res = await fetch(`/api/analyze/${jobId}/report`, { cache: "no-store" });
      const payload = await res.json();
      if (!res.ok || payload.error) {
        throw new Error(payload.error || "Unable to open the saved report");
      }
      setReportData(payload);
      setStageIndex(-1);
      setProgressPct(100);
      if (Array.isArray(payload.platforms) && payload.platforms.length > 0) {
        setActiveTab(payload.platforms[0]);
      }
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      setErrorMessage(err.message || "Unable to open the saved report");
    }
  };

  // P4.3: Export PDF asks the server for a short-lived presigned GET URL.
  const exportReportPdf = async () => {
    const jobId = reportData?.jobId || activeJobId;
    if (!jobId) {
      setPdfNotice("PDF not generated");
      return;
    }
    setPdfBusy(true);
    setPdfNotice(null);
    try {
      const res = await fetch(`/api/analyze/${jobId}/report/pdf`, { cache: "no-store" });
      const payload = await res.json();
      if (res.ok && payload.pdfAvailable && payload.url) {
        window.open(payload.url, "_blank", "noopener,noreferrer");
        return;
      }
      // A report without a pdf_key (or a storage problem) says so instead of crashing.
      setPdfNotice(payload.error || "PDF not generated");
    } catch (err) {
      setPdfNotice(err.message || "PDF not generated");
    } finally {
      setPdfBusy(false);
    }
  };

  const startAnalysis = async ({ allowDuplicate = false } = {}) => {
    if (!selectedFile) {
      setErrorMessage("Please select or drop an MP4 or MOV video file first.");
      return;
    }

    // RUN 8: a fresh read before uploading. The server repeats this check, so a
    // stale client list can never silently start a second paid run.
    if (!allowDuplicate) {
      const freshJobs = await loadActiveJobs({ reloadHistoryOnRemoval: false });
      const duplicate = freshJobs.find((job) => sameDisplayFilename(job.filename, selectedFile.name));
      if (duplicate) {
        setErrorMessage(null);
        setNoticeMessage(null);
        setDuplicatePrompt({
          jobId: duplicate.jobId,
          filename: duplicate.filename,
          startedBy: duplicate.startedBy,
          targetPlatforms: duplicate.targetPlatforms || [],
        });
        return;
      }
    }

    // W8: the optional checks this job opts into. Only the allow-listed ids leave
    // the browser; the API validates them again.
    const optionalChecks = OPTIONAL_CHECK_IDS.filter((id) => optionalCheckIds.includes(id));

    setAnalyzing(true);
    setErrorMessage(null);
    setNoticeMessage(null);
    setReportData(null);
    setJobStatus(null);
    setStageIndex(0);
    setProgressPct(0);
    setDisplayPct(0);
    displayPctRef.current = 0;
    progressTargetRef.current = 0;
    completedRef.current = false;

    try {
      const targetPlatforms = selectedPlatforms.length > 0 
        ? selectedPlatforms 
        : platforms.map(p => p.id);

      let jobId = null;
      let videoId = null;
      let filename = selectedFile.name;

      // RUN 11 / F-24: ONE upload path for every file size. The multipart branch used
      // to serve files <= 4 MB and made the server buffer the whole video in memory
      // before validating its size; the presigned PUT streams straight to storage and
      // the server only ever receives the key plus the declared size.
      if (!selectedFile) {
        throw new Error("Please select or drop an MP4 or MOV video file first.");
      }
      {
        const urlRes = await fetch("/api/analyze/upload-url", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            filename: selectedFile.name,
            contentType: selectedFile.type || "video/mp4",
            fileSize: selectedFile.size,
          }),
        });
        const urlData = await urlRes.json();
        if (!urlRes.ok || !urlData.uploadUrl) {
          throw new Error(urlData.error || "Failed to initialize cloud storage upload");
        }
        // F-13: adopt the server's real limit for the hint text.
        if (Number.isFinite(Number(urlData.maxUploadMb)) && Number(urlData.maxUploadMb) > 0) {
          setMaxUploadMb(Number(urlData.maxUploadMb));
        }

        await new Promise((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open("PUT", urlData.uploadUrl);
          xhr.setRequestHeader("Content-Type", urlData.contentType || selectedFile.type || "video/mp4");
          xhr.upload.onprogress = (event) => {
            if (event.lengthComputable && event.total > 0) {
              setProgressPct(Math.round((event.loaded / event.total) * 100));
            }
          };
          xhr.onload = () => {
            if (xhr.status >= 200 && xhr.status < 300) resolve();
            else reject(new Error("Direct cloud upload failed. Please try again."));
          };
          xhr.onerror = () => reject(new Error("Direct cloud upload failed. Please try again."));
          xhr.send(selectedFile);
        });

        setProgressPct(0);

        const jobRes = await fetch("/api/analyze", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            jobId: urlData.jobId,
            videoId: urlData.videoId,
            filename: urlData.filename,
            storagePath: urlData.path,
            fileSize: selectedFile.size,
            platforms: targetPlatforms,
            // W8: only the allow-listed optional checks, and only when selected.
            optionalChecks,
            allowDuplicate,
          }),
        });

        const jobJson = await jobRes.json();
        if (jobRes.status === 409 && jobJson.error === "duplicate_running") {
          setAnalyzing(false);
          setStageIndex(-1);
          setProgressPct(0);
          setDisplayPct(0);
          displayPctRef.current = 0;
          progressTargetRef.current = 0;
          completedRef.current = false;
          setDuplicatePrompt({
            jobId: jobJson.jobId,
            filename: jobJson.filename,
            startedBy: jobJson.startedBy,
          });
          return;
        }
        if (!jobRes.ok || jobJson.error) {
          throw new Error(jobJson.error || "Failed to queue analysis job");
        }

        jobId = jobJson.jobId;
        videoId = jobJson.videoId;
      }

      try {
        localStorage.setItem(
          "qc_active_job",
          JSON.stringify({
            jobId,
            videoId,
            filename,
            platforms: targetPlatforms,
            submittedAt: Date.now(),
          })
        );
      } catch (_) {}

      pollJobStatus(jobId, targetPlatforms);
    } catch (err) {
      setErrorMessage(err.message || "Failed to start video analysis");
      setStageIndex(-1);
      setAnalyzing(false);
    }
  };

  const cancelAnalysis = async () => {
    if (!activeJobId || canceling) return;
    if (!window.confirm("Stop this analysis? Completed work for this job will be discarded.")) return;

    setCanceling(true);
    setErrorMessage(null);
    try {
      const response = await fetch(`/api/analyze/${activeJobId}/cancel`, { method: "POST" });
      const payload = await response.json();
      if (response.status === 409 && ["completed", "failed", "cancelled"].includes(payload.status)) {
        clearActiveJob();
        setAnalyzing(false);
        setStageIndex(-1);
        setProgressPct(payload.status === "completed" ? 100 : 0);
        if (payload.status === "cancelled") {
          setNoticeMessage("Analysis stopped. No report was saved for this job.");
        } else {
          setErrorMessage(`Analysis is already ${payload.status}. Refresh to load its latest state.`);
        }
        return;
      }
      if (!response.ok || payload.error) {
        throw new Error(payload.error || "Unable to stop analysis");
      }

      clearActiveJob();
      setAnalyzing(false);
      setStageIndex(-1);
      setProgressPct(0);
      setNoticeMessage("Analysis stopped. No report was saved for this job.");
    } catch (error) {
      setErrorMessage(error.message || "Unable to stop analysis");
    } finally {
      setCanceling(false);
    }
  };

  // RUN 8: watching a teammate's job reuses the exact own-job path. It is
  // deliberately not written to localStorage: the server list brings it back.
  const watchActiveJob = (job) => {
    if (!job?.jobId) return;
    setReportData(null);
    setErrorMessage(null);
    setNoticeMessage(null);
    setPdfNotice(null);
    pollJobStatus(job.jobId, job.targetPlatforms || []);
  };

  const requestStopActiveJob = (job) => {
    if (!job?.jobId || stoppingJobId) return;
    setStopTarget(job);
  };

  const watchDuplicateJob = () => {
    if (!duplicatePrompt?.jobId) return;
    const job = duplicatePrompt;
    setDuplicatePrompt(null);
    watchActiveJob(job);
  };

  const runDuplicateAnyway = () => {
    setDuplicatePrompt(null);
    startAnalysis({ allowDuplicate: true });
  };

  const stopActiveJob = async () => {
    const job = stopTarget;
    if (!job?.jobId || stoppingJobId) return;
    setStoppingJobId(job.jobId);
    setErrorMessage(null);
    setNoticeMessage(null);
    try {
      const response = await fetch(`/api/analyze/${job.jobId}/cancel`, { method: "POST" });
      const payload = await response.json().catch(() => ({}));
      if (response.status === 409) {
        setStopTarget(null);
        if (payload.status === "cancelled") {
          setNoticeMessage("Analysis was already stopped. No report was saved for this job.");
        } else {
          setNoticeMessage(`This analysis is already ${payload.status || "finished"}.`);
        }
        await loadActiveJobs();
        if (payload.status === "completed") loadHistory();
        return;
      }
      if (!response.ok || payload.error) {
        throw new Error(payload.error || "Unable to stop analysis");
      }
      if (job.jobId === activeJobId) {
        clearActiveJob();
        setAnalyzing(false);
        setStageIndex(-1);
        setProgressPct(0);
        setDisplayPct(0);
        displayPctRef.current = 0;
        progressTargetRef.current = 0;
        completedRef.current = false;
      }
      setNoticeMessage("Analysis stopped. No report was saved for this job.");
      setStopTarget(null);
      await loadActiveJobs();
    } catch (error) {
      setErrorMessage(error.message || "Unable to stop analysis");
    } finally {
      setStoppingJobId(null);
    }
  };

  const bannerJobs = activeJobs.filter((job) => job.jobId !== activeJobId);
  const visibleBannerJobs = bannerJobs.slice(0, 3);

  const isLocked = reportData ? (reportData.predictionStatus === "LOCKED_MUST_FIX" || reportData.mustFixCount > 0) : false;
  // P5 ISSUES fix: the stored verdict (READY / STRATEGIC_REVIEW / NEEDS_FIXES) is
  // shown through ONE helper, so a missing or unexpected value is never a pass.
  // Step 5: count real unavailable checks (from findings.checks), not stages.
  const degradedCount = degradedStageCount(reportData);
  const reportIsDegraded = degradedCount > 0;
  // Step 7: name the checks that did not run, not just their count.
  const unavailableNames = unavailableCheckNames(reportData);
  // RUN 5n / Step 3: and say why, from the worker's stored warning.
  const unavailableReasons = unavailableCheckReasons(reportData);
  const intelligenceNotes = intelligenceWarningMessages(reportData);
  const presenterNotes = presenterWarningMessages(reportData);
  const repeatingPresenters = (reportData?.presenters?.presenters || []).filter(
    (p) => p && p.isPresenter && p.message,
  );
  // Step 5: a stage that did not run must say so, never show "0 events".
  const eventsStatus = String(reportData?.videoEventsStatus || "").toLowerCase();
  const eventsNotAnalysed = eventsStatus === "skipped"
    || eventsStatus === "degraded"
    || eventsStatus === "failed";
  const verdictView = verdictDisplayForReport(reportData);
  const verdictColors = verdictTone(verdictView.tone);
  const classificationMissing = classificationIncomplete(reportData);
  const forecastState = forecastDisplayState({
    isLocked,
    classificationMissing,
    prediction: reportData?.prediction || null,
    // RUN 11 / F-08: "the prediction stage raised" is not a lock and not a forecast.
    predictionStatus: reportData?.predictionStatus || null,
  });
  const forecastLocked = forecastState.locked;
  const forecastLockedReason = forecastState.reason;
  const analysisCompleted = jobStatus === "completed";
  const pipelineActive = Boolean(activeJobId) || analysisCompleted;
  const shownProgress = pipelineActive ? displayPct : progressPct;
  const shownProgressPct = Math.max(0, Math.floor(shownProgress));

  return (
    <div>
      {/* Header */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", marginBottom: "28px", flexWrap: "wrap", gap: "16px" }}>
        <div>
          <h1 style={{ fontSize: "28px", fontWeight: "800", letterSpacing: "-0.5px" }}>Video Analyzer</h1>
          <p style={{ color: "var(--text-secondary)", fontSize: "14px", marginTop: "4px" }}>
            Automated quality inspection, competitor benchmarking, and engagement predictions.
          </p>
        </div>

        <button
          onClick={() => setShowPreprodSimulator(!showPreprodSimulator)}
          style={{
            display: "flex",
            alignItems: "center",
            gap: "8px",
            padding: "10px 18px",
            borderRadius: "10px",
            fontSize: "13px",
            fontWeight: "700",
            border: showPreprodSimulator ? "1px solid var(--accent-pink)" : "1px solid var(--border-subtle)",
            background: showPreprodSimulator ? "rgba(244, 63, 94, 0.18)" : "rgba(255, 255, 255, 0.05)",
            color: showPreprodSimulator ? "var(--accent-pink)" : "#fff",
            cursor: "pointer",
            transition: "all var(--duration-fast) var(--ease-out)",
          }}
        >
          <Sparkles size={16} />
          <span>{showPreprodSimulator ? "Hide Pre-Production Planner" : "Pre-Production Scenario Planner"}</span>
        </button>
      </div>

      {showPreprodSimulator && (
        <div style={{ marginBottom: "32px" }}>
          <WhatIfSimulator mode="pre_production" />
        </div>
      )}

      {/* RUN 11 / F-12: async outcomes are announced, not just painted. An error is
          role=alert; a status notice is a polite live region. */}
      {errorMessage && (
        <div
          role="alert"
          style={{
            marginBottom: "20px", padding: "14px 18px", borderRadius: "10px",
            background: "rgba(239, 68, 68, 0.15)", border: "1px solid var(--must-fix)",
            display: "flex", alignItems: "center", gap: "10px", color: "#fff", fontSize: "13px"
          }}
        >
          <AlertCircle size={18} color="var(--must-fix)" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* RUN 15 / F2-12: one always-present polite status line. It changes only on a
          real transition, so the 5 s active-jobs poll announces nothing. */}
      <PageStatus
        message={
          errorMessage ? "Analyzer error shown"
            : analyzing ? "Analysis running"
              : noticeMessage ? "Analyzer notice shown"
                : "Analyzer ready"
        }
      />
      {noticeMessage && (
        <div
          role="status"
          aria-live="polite"
          style={{
            marginBottom: "20px", padding: "14px 18px", borderRadius: "10px",
            background: "rgba(16, 185, 129, 0.12)", border: "1px solid rgba(16, 185, 129, 0.45)",
            display: "flex", alignItems: "center", gap: "10px", color: "#fff", fontSize: "13px"
          }}
        >
          <CheckCircle2 size={18} color="var(--pass)" />
          <span>{noticeMessage}</span>
        </div>
      )}

      <StartingNote
        enabled={onDemandWorker}
        queued={jobStatus === "queued" && analyzing}
        since={queuedSince}
      />

      {/* V1: team-wide AI finders switch — new analyses only */}
      <div className="glass-panel" data-testid="ai-finders-card" style={{ padding: "18px 20px", marginBottom: "20px", display: "flex", alignItems: "center", justifyContent: "space-between", gap: "16px", flexWrap: "wrap" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          <Sparkles size={20} color="var(--accent-pink)" />
          <div>
            <div style={{ fontSize: "14px", fontWeight: "700" }}>AI review finders</div>
            <div style={{ fontSize: "11px", color: "var(--text-muted)" }}>
              Team-wide · applies to new analyses only ·{" "}
              <span data-testid="ai-finders-state" style={{ color: aiFindersState === "on" ? "var(--pass)" : "var(--text-secondary)", fontWeight: "700" }}>
                {aiFindersLoading ? "Loading…" : aiFindersState === "on" ? "On" : "Off"}
              </span>
            </div>
            {aiFindersError && (
              <div data-testid="ai-finders-error" style={{ fontSize: "11px", color: "var(--must-fix)", marginTop: "4px" }}>{aiFindersError}</div>
            )}
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={aiFindersState === "on"}
          aria-label="AI review finders"
          data-testid="ai-finders-toggle"
          disabled={aiFindersLoading || aiFindersSaving}
          onClick={onAiFindersToggle}
          style={{
            position: "relative", width: "52px", height: "28px", borderRadius: "9999px", border: "1px solid var(--border-subtle)",
            background: aiFindersState === "on" ? "rgba(16, 185, 129, 0.35)" : "rgba(255,255,255,0.08)",
            cursor: aiFindersLoading || aiFindersSaving ? "not-allowed" : "pointer", opacity: aiFindersLoading || aiFindersSaving ? 0.6 : 1,
            transition: "all 0.2s ease", flexShrink: 0,
          }}
        >
          <span style={{
            position: "absolute", top: "3px", left: aiFindersState === "on" ? "27px" : "3px", width: "20px", height: "20px",
            borderRadius: "50%", background: aiFindersState === "on" ? "#10b981" : "#94a3b8", transition: "all 0.2s ease",
          }} />
        </button>
      </div>

      {showAiFindersConfirm && typeof document !== "undefined" && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Turn on AI review finders"
          style={{ position: "fixed", inset: 0, zIndex: 10000, background: "rgba(0,0,0,0.65)", display: "flex", alignItems: "center", justifyContent: "center", padding: "20px" }}
        >
          <div className="glass-panel" style={{ maxWidth: "460px", width: "100%", padding: "24px", background: "#12121a" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "10px" }}>
              <AlertTriangle size={20} color="var(--recommended)" />
              <h3 style={{ fontSize: "16px", fontWeight: "800" }}>Turn on AI review finders?</h3>
            </div>
            <p style={{ fontSize: "13px", color: "var(--text-secondary)", lineHeight: 1.55 }}>
              AI finders add extra model calls (brand, audio, visual review), so each analysis is slower and costs more.
              They can add AI-written issues that are not measured checks. Applies to new analyses only.
            </p>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px", marginTop: "20px" }}>
              <button type="button" onClick={() => setShowAiFindersConfirm(false)} style={{ padding: "8px 14px", borderRadius: "8px", border: "1px solid var(--border-subtle)", background: "transparent", color: "var(--text-secondary)", cursor: "pointer", fontSize: "12px", fontWeight: "700" }}>
                Cancel
              </button>
              <button type="button" onClick={() => saveAiFinders("on")} disabled={aiFindersSaving} style={{ padding: "8px 14px", borderRadius: "8px", border: "none", background: "linear-gradient(135deg, #f43f5e, #e11d48)", color: "#fff", cursor: aiFindersSaving ? "wait" : "pointer", fontSize: "12px", fontWeight: "700", opacity: aiFindersSaving ? 0.7 : 1 }}>
                {aiFindersSaving ? "Saving…" : "Turn on"}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* RUN 8: shared live view — anyone can watch or stop any running job. */}
      {visibleBannerJobs.length > 0 && (
        <div
          className="glass-panel"
          role="status"
          aria-live="polite"
          data-testid="active-jobs-card"
          style={{ padding: "18px 20px", marginBottom: "20px", minWidth: 0 }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "12px", flexWrap: "wrap" }}>
            <Loader2 size={18} color="var(--accent-pink)" className="animate-spin" />
            <h3 style={{ fontSize: "15px", fontWeight: "700" }}>Running now</h3>
            <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
              {bannerJobs.length} active job{bannerJobs.length === 1 ? "" : "s"} · visible to the whole team
            </span>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 }}>
            {visibleBannerJobs.map((job) => (
              <div
                key={job.jobId}
                data-testid="active-job-row"
                style={{
                  display: "flex", alignItems: "center", justifyContent: "space-between",
                  gap: "10px 14px", flexWrap: "wrap", minWidth: 0,
                  padding: "12px 14px", borderRadius: "10px",
                  background: "rgba(0,0,0,0.22)", border: "1px solid var(--border-subtle)",
                }}
              >
                <div style={{ flex: "1 1 220px", minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 }}>
                    <span data-testid="active-job-file" style={{ fontSize: "13px", fontWeight: "700", color: "#fff", overflowWrap: "anywhere", minWidth: 0 }}>
                      {job.filename}
                    </span>
                    {job.stalled && (
                      <span
                        data-testid="active-job-stalled"
                        title="No recent heartbeat from the worker for this job"
                        style={{
                          padding: "2px 7px", borderRadius: "6px", fontSize: "10px", fontWeight: "700",
                          background: "rgba(245, 158, 11, 0.16)", border: "1px solid rgba(245, 158, 11, 0.45)",
                          color: "var(--recommended)", whiteSpace: "nowrap",
                        }}
                      >
                        stalled?
                      </span>
                    )}
                    {/* RUN 11 / F-21: a reprocessed job is "Recovering", never the
                        raw waiting/reclaim_cleanup token or a bare "Upload". */}
                    {job.statusLabel && (
                      <span
                        data-testid="active-job-recovering"
                        title="A previous worker stopped; another is recovering this job"
                        style={{
                          padding: "2px 7px", borderRadius: "6px", fontSize: "10px", fontWeight: "700",
                          background: "rgba(148, 163, 184, 0.18)", border: "1px solid rgba(148, 163, 184, 0.45)",
                          color: "var(--text-secondary)", whiteSpace: "nowrap",
                        }}
                      >
                        {job.statusLabel}
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "4px", lineHeight: 1.5, overflowWrap: "anywhere" }}>
                    started by{" "}
                    <span data-testid="active-job-started-by" title={job.startedBy} style={{ color: "var(--text-secondary)", fontWeight: "600" }}>
                      {startedByLabel(job.startedBy)}
                    </span>
                    {" · "}
                    <span data-testid="active-job-platforms">{formatHistoryPlatforms(job.targetPlatforms)}</span>
                    {" · "}
                    <span data-testid="active-job-stage">
                      {stages[mapStageNameToIndex(job.currentStage)]} · {Math.round(Number(job.progressPct) || 0)}%
                    </span>
                    {" · "}
                    <span data-testid="active-job-elapsed" title={job.startedAt || job.createdAt || ""}>
                      {formatJobElapsed(job.startedAt || job.createdAt)}
                    </span>
                  </div>
                </div>
                <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", flexShrink: 0, marginLeft: "auto", maxWidth: "100%" }}>
                  <button
                    type="button"
                    data-testid="active-job-watch"
                    aria-label={`Watch ${job.filename}`}
                    onClick={() => watchActiveJob(job)}
                    style={{
                      display: "flex", alignItems: "center", gap: "6px",
                      padding: "7px 13px", borderRadius: "8px", fontSize: "11px", fontWeight: "700",
                      background: "rgba(244, 63, 94, 0.15)", border: "1px solid var(--accent-pink)",
                      color: "#fff", cursor: "pointer",
                    }}
                  >
                    <Eye size={13} /> Watch
                  </button>
                  <button
                    type="button"
                    data-testid="active-job-stop"
                    aria-label={`Stop ${job.filename}`}
                    disabled={stoppingJobId === job.jobId}
                    onClick={() => requestStopActiveJob(job)}
                    style={{
                      display: "flex", alignItems: "center", gap: "6px",
                      padding: "7px 13px", borderRadius: "8px", fontSize: "11px", fontWeight: "700",
                      background: "rgba(239, 68, 68, 0.14)", border: "1px solid rgba(239, 68, 68, 0.55)",
                      color: "#fca5a5", cursor: stoppingJobId === job.jobId ? "not-allowed" : "pointer",
                      opacity: stoppingJobId === job.jobId ? 0.65 : 1,
                    }}
                  >
                    <Square size={11} fill="currentColor" /> Stop
                  </button>
                </div>
              </div>
            ))}
            {bannerJobs.length > visibleBannerJobs.length && (
              <span data-testid="active-jobs-more" style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "600" }}>
                +{bannerJobs.length - visibleBannerJobs.length} more
              </span>
            )}
          </div>
        </div>
      )}

      {stopTarget && typeof document !== "undefined" && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Stop running analysis"
          data-testid="stop-job-dialog"
          style={{ position: "fixed", inset: 0, zIndex: 10000, background: "rgba(0,0,0,0.65)", display: "flex", alignItems: "center", justifyContent: "center", padding: "20px" }}
        >
          <div className="glass-panel" style={{ maxWidth: "460px", width: "100%", padding: "24px", background: "#12121a" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "10px" }}>
              <AlertTriangle size={20} color="var(--must-fix)" />
              <h3 style={{ fontSize: "16px", fontWeight: "800" }}>Stop analysis?</h3>
            </div>
            <p data-testid="stop-job-message" style={{ fontSize: "13px", color: "var(--text-secondary)", lineHeight: 1.55, overflowWrap: "anywhere" }}>
              Stop {stopTarget.filename}{stopTarget.startedByMe ? "" : ` started by ${startedByLabel(stopTarget.startedBy)}`}?
            </p>
            <p style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "6px" }}>
              Completed work for this job will be discarded.
            </p>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px", marginTop: "20px" }}>
              <button
                type="button"
                data-testid="stop-job-cancel"
                onClick={() => setStopTarget(null)}
                disabled={Boolean(stoppingJobId)}
                style={{ padding: "8px 14px", borderRadius: "8px", border: "1px solid var(--border-subtle)", background: "transparent", color: "var(--text-secondary)", cursor: "pointer", fontSize: "12px", fontWeight: "700" }}
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="stop-job-confirm"
                onClick={stopActiveJob}
                disabled={Boolean(stoppingJobId)}
                style={{ padding: "8px 14px", borderRadius: "8px", border: "none", background: "linear-gradient(135deg, #ef4444, #dc2626)", color: "#fff", cursor: stoppingJobId ? "wait" : "pointer", fontSize: "12px", fontWeight: "700", opacity: stoppingJobId ? 0.7 : 1 }}
              >
                {stoppingJobId ? "Stopping…" : "Stop job"}
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {duplicatePrompt && typeof document !== "undefined" && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Video already being analysed"
          data-testid="duplicate-job-dialog"
          style={{ position: "fixed", inset: 0, zIndex: 10000, background: "rgba(0,0,0,0.65)", display: "flex", alignItems: "center", justifyContent: "center", padding: "20px" }}
        >
          <div className="glass-panel" style={{ maxWidth: "480px", width: "100%", padding: "24px", background: "#12121a" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "10px" }}>
              <AlertTriangle size={20} color="var(--recommended)" />
              <h3 style={{ fontSize: "16px", fontWeight: "800" }}>This video is already running</h3>
            </div>
            <p data-testid="duplicate-job-message" style={{ fontSize: "13px", color: "var(--text-secondary)", lineHeight: 1.55, overflowWrap: "anywhere" }}>
              <strong style={{ color: "#fff" }}>{duplicatePrompt.filename}</strong> is already being analysed by{" "}
              <span title={duplicatePrompt.startedBy} style={{ color: "#fff", fontWeight: "700" }}>
                {startedByLabel(duplicatePrompt.startedBy)}
              </span>
              .
            </p>
            <p style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "6px" }}>
              Running it again starts a second paid analysis of the same file.
            </p>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px", marginTop: "20px", flexWrap: "wrap" }}>
              <button
                type="button"
                data-testid="duplicate-cancel"
                onClick={() => setDuplicatePrompt(null)}
                style={{ padding: "8px 14px", borderRadius: "8px", border: "1px solid var(--border-subtle)", background: "transparent", color: "var(--text-secondary)", cursor: "pointer", fontSize: "12px", fontWeight: "700" }}
              >
                Cancel
              </button>
              <button
                type="button"
                data-testid="duplicate-run-anyway"
                onClick={runDuplicateAnyway}
                style={{ padding: "8px 14px", borderRadius: "8px", border: "1px solid var(--border-subtle)", background: "rgba(255,255,255,0.05)", color: "#fff", cursor: "pointer", fontSize: "12px", fontWeight: "700" }}
              >
                Run anyway
              </button>
              <button
                type="button"
                data-testid="duplicate-open"
                onClick={watchDuplicateJob}
                style={{ padding: "8px 14px", borderRadius: "8px", border: "none", background: "linear-gradient(135deg, #f43f5e, #e11d48)", color: "#fff", cursor: "pointer", fontSize: "12px", fontWeight: "700" }}
              >
                Open it
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Upload & Controls */}
      <div className="glass-panel" data-testid="upload-card" style={{ padding: "24px", marginBottom: "24px" }}>
        <div
          data-testid="upload-dropzone"
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsDragging(true);
          }}
          onDragEnter={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsDragging(true);
          }}
          onDragLeave={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsDragging(false);
          }}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setIsDragging(false);
            if (e.dataTransfer.files && e.dataTransfer.files[0]) {
              const file = e.dataTransfer.files[0];
              const validTypes = ["video/mp4", "video/quicktime"];
              const validExtensions = [".mp4", ".mov"];
              const ext = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
              if (validTypes.includes(file.type) || validExtensions.includes(ext)) {
                setSelectedFile(file);
                setErrorMessage(null);
                setNoticeMessage(null);
              } else {
                setErrorMessage("Invalid file format. Only MP4 and MOV video files are supported.");
              }
            }
          }}
          onClick={() => {
            const input = document.createElement("input");
            input.type = "file";
            input.accept = "video/mp4,video/quicktime";
            input.onchange = (e) => {
              if (e.target.files && e.target.files[0]) {
                setSelectedFile(e.target.files[0]);
                setErrorMessage(null);
                setNoticeMessage(null);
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
            transition: "all 0.2s ease"
          }}
        >
          <UploadCloud size={42} color="var(--accent-pink)" style={{ margin: "0 auto 12px" }} />
          <h3 style={{ fontSize: "16px", fontWeight: "700" }}>
            {selectedFile ? `Selected: ${selectedFile.name}` : "Upload Video for Analysis"}
          </h3>
          <p style={{ fontSize: "13px", color: "var(--text-muted)", marginTop: "6px" }}>
            {selectedFile 
              ? `${(selectedFile.size / (1024 * 1024)).toFixed(1)} MB - Click to change video`
              // RUN 11 / F-13: the limit is the server's (upload-url returns
              // maxUploadMb, default 300). The old copy named a smaller number than
              // the API actually enforced.
              : `Drag and drop MP4 or MOV (9:16 vertical, 4:5 portrait, 1:1 square, or 16:9; up to ${maxUploadMb} MB)`}
          </p>
        </div>

        {/* Platform Selection. Three explicit grid rows (platforms, optional
            checks, action bar) and always-mounted hints: presentation only, so a
            selection change cannot move the chips or the Run button. */}
        <div className="analyzer-controls" data-testid="analyzer-controls">
          <div className="analyzer-row-platforms">
            <span style={{ fontSize: "12px", fontWeight: "700", color: "var(--text-muted)" }}>TARGET PLATFORMS:</span>
            <div className="analyzer-chip-group">
              <div className="analyzer-chip-row">
                {platforms.map(p => {
                  const isSelected = selectedPlatforms.includes(p.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className="analyzer-chip"
                      data-selected={isSelected ? "true" : "false"}
                      onClick={() => togglePlatform(p.id)}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>
            </div>
            {/* Always mounted, like the optional-check hint: the text is the only
                thing that changes, so the platform chips never re-wrap. */}
            <span className="analyzer-hint" data-testid="platforms-hint">
              {selectedPlatforms.length === 0 ? "(All platforms active)" : ""}
            </span>
          </div>

          {/* W8: per-job optional checks. Off unless ticked, and off by default. */}
          <div className="analyzer-row-checks" data-testid="optional-checks">
            <span style={{ fontSize: "12px", fontWeight: "700", color: "var(--text-muted)" }}>OPTIONAL CHECKS:</span>
            <div className="analyzer-chip-group">
              <div className="analyzer-chip-row">
                {OPTIONAL_CHECKS.map((check) => {
                  const isOn = optionalCheckIds.includes(check.id);
                  return (
                    <button
                      key={check.id}
                      type="button"
                      className="analyzer-chip"
                      data-size="sm"
                      title={check.hint}
                      aria-pressed={isOn}
                      data-testid={`optional-check-${check.id}`}
                      onClick={() => setOptionalCheckIds((prev) => (
                        prev.includes(check.id) ? prev.filter((id) => id !== check.id) : [...prev, check.id]
                      ))}
                    >
                      {check.label}
                    </button>
                  );
                })}
              </div>
            </div>
            {/* Always mounted: only the text changes, so the row cannot reflow. */}
            <span className="analyzer-hint" data-testid="optional-checks-hint">
              {optionalCheckIds.length === 0 ? "(None selected)" : `(${optionalCheckIds.length} selected)`}
            </span>
          </div>

          <div className="analyzer-row-action">
            <button
              data-testid="run-analysis"
              disabled={analyzing}
              onClick={() => startAnalysis()}
              style={{
                background: analyzing ? "rgba(255,255,255,0.1)" : "linear-gradient(135deg, #f43f5e, #e11d48)",
                color: "#fff",
                padding: "10px 24px", borderRadius: "10px", border: "none",
                fontWeight: "700", fontSize: "13px", display: "flex", alignItems: "center", gap: "8px",
                cursor: analyzing ? "not-allowed" : "pointer",
                boxShadow: analyzing ? "none" : "0 4px 14px rgba(244, 63, 94, 0.35)"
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
                onClick={cancelAnalysis}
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
                <span>{canceling ? "Stopping..." : "Stop Analysis"}</span>
              </button>
            )}
          </div>
        </div>

        {/* Pipeline Progress Stages */}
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
                    transition: "width 0.4s ease"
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
                      transition: "all 0.24s var(--ease-out)"
                    }}
                  >
                    {circleState === "done" ? (
                      <CheckCircle2 size={16} color="#10b981" />
                    ) : circleState === "active" ? (
                      <Loader2 size={16} color="#10b981" className="animate-spin" />
                    ) : (
                      <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>{idx+1}</span>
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

      {/* Empty State when no analysis has run */}
      {!reportData && !analyzing && (
        <div className="glass-panel" style={{ padding: "64px 32px", textAlign: "center", marginBottom: "24px" }}>
          <Inbox size={42} color="var(--text-muted)" style={{ margin: "0 auto 12px" }} />
          <h3 style={{ fontSize: "17px", fontWeight: "700" }}>No Video Analyzed Yet</h3>
          <p style={{ fontSize: "13px", color: "var(--text-secondary)", marginTop: "6px", maxWidth: "520px", margin: "6px auto 0" }}>
            Select your target platforms, choose or drop a video above (vertical 9:16, portrait 4:5, square 1:1, or landscape 16:9), and click &quot;Run Deep Analysis&quot; to check safe zones, audio levels, and view predictions.
          </p>
        </div>
      )}

      {/* P4.3: History — every saved report, newest first; a row opens that report */}
      {!analyzing && (
        <div className="glass-panel" data-testid="history-card" style={{ padding: "22px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", marginBottom: "14px", flexWrap: "wrap" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
              <History size={18} color="var(--accent-pink)" />
              <h3 style={{ fontSize: "16px", fontWeight: "700" }}>History</h3>
              <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                {historyLoading ? "loading…" : `${historyJobs.length}${historyCursor ? "+" : ""} saved report${historyJobs.length === 1 && !historyCursor ? "" : "s"}`}
              </span>
            </div>
            <button
              onClick={loadHistory}
              style={{
                display: "flex", alignItems: "center", gap: "6px",
                padding: "6px 12px", borderRadius: "8px", fontSize: "11px", fontWeight: "700",
                background: "rgba(255,255,255,0.04)", border: "1px solid var(--border-subtle)",
                color: "var(--text-secondary)", cursor: "pointer",
              }}
            >
              <RefreshCw size={12} /> Refresh
            </button>
          </div>

          {historyError && (
            <p style={{ fontSize: "12px", color: "var(--must-fix)" }}>{historyError}</p>
          )}
          {!historyLoading && !historyError && historyJobs.length === 0 && (
            <p style={{ fontSize: "12px", color: "var(--text-muted)" }}>No saved reports yet.</p>
          )}

          {historyJobs.length > 0 && (
            <div data-testid="history-scroll" style={{ overflowX: "auto" }}>
              <table data-testid="history-table" className="history-table">
                <colgroup>
                  <col style={{ width: "140px" }} />
                  <col />
                  <col style={{ width: "120px" }} />
                  <col style={{ width: "112px" }} />
                  <col style={{ width: "164px" }} />
                  <col style={{ width: "88px" }} />
                  <col style={{ width: "150px" }} />
                </colgroup>
                <thead>
                  <tr>
                    {["DATE", "FILE", "BY", "STATUS", "VERDICT", "MUST-FIX", "PLATFORMS"].map((label) => (
                      <th key={label} scope="col" style={label === "MUST-FIX" ? { textAlign: "center" } : undefined}>
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {historyJobs.map((job) => {
                    const tone = verdictTone(job.verdictView.tone);
                    // Presentation only: the shared red (#ef4444) is 4.2:1 on its own
                    // tinted fill at 10px, just under WCAG AA. The same red family at
                    // a lighter step clears AA; every other tone already passes.
                    const toneColor = job.verdictView.tone === "fail" ? "#fca5a5" : tone.color;
                    const VerdictIcon = job.verdictView.tone === "pass"
                      ? CheckCircle2
                      : job.verdictView.tone === "warn"
                      ? CircleDashed
                      : job.verdictView.tone === "fail"
                      ? AlertCircle
                      : CircleHelp;
                    return (
                    <tr
                      key={job.id || job.jobId}
                      onClick={() => openSavedReport(job.jobId)}
                      style={{
                        cursor: job.jobId ? "pointer" : "default",
                        color: "var(--text-secondary)",
                      }}
                    >
                      <td className="history-num" style={{ whiteSpace: "nowrap" }}>{job.date}</td>
                      <td data-testid="history-file-cell" style={{ minWidth: 0 }}>
                        <span className="history-file-name" title={job.filename}>{job.filename}</span>
                        {!job.hasPdf && (
                          <span className="history-file-note">PDF not generated</span>
                        )}
                      </td>
                      <td
                        data-testid="history-by-cell"
                        title={job.createdByEmail || "unknown"}
                        style={{ minWidth: 0 }}
                      >
                        <span className="history-truncate">{startedByLabel(job.createdByEmail)}</span>
                      </td>
                      <td data-testid="history-status-cell">
                        <span className="history-status" data-status={job.status}>
                          <span
                            aria-hidden="true"
                            className="history-status-dot"
                            style={{
                              background: job.status === "completed"
                                ? "var(--pass)"
                                : job.status === "degraded"
                                ? "var(--recommended)"
                                : job.status === "failed"
                                ? "var(--must-fix)"
                                : "var(--text-muted)",
                            }}
                          />
                          <span style={{
                            color: job.status === "completed"
                              ? "var(--pass)"
                              : job.status === "degraded"
                              ? "var(--recommended)"
                              : job.status === "failed"
                              ? "var(--must-fix)"
                              : "var(--text-secondary)",
                          }}>
                            {job.status}
                          </span>
                        </span>
                      </td>
                      {/* P5 ISSUES fix: the stored verdict through the one helper. */}
                      <td>
                        <span
                          data-testid="history-verdict-badge"
                          className="history-verdict"
                          data-tone={job.verdictView.tone}
                          style={{
                            background: tone.background,
                            color: toneColor,
                            borderColor: tone.border,
                          }}
                        >
                          <VerdictIcon size={12} aria-hidden="true" style={{ flex: "0 0 auto" }} />
                          <span>{job.verdictView.label}</span>
                        </span>
                      </td>
                      <td style={{ textAlign: "center" }}>
                        <span
                          data-testid="history-mustfix-pill"
                          className="history-mustfix"
                          data-positive={job.mustFixCount > 0 ? "true" : "false"}
                          style={{
                            background: job.mustFixCount > 0 ? "rgba(239, 68, 68, 0.15)" : "rgba(148, 163, 184, 0.12)",
                            borderColor: job.mustFixCount > 0 ? "rgba(239, 68, 68, 0.35)" : "rgba(148, 163, 184, 0.25)",
                          }}
                        >
                          {job.mustFixCount}
                        </span>
                      </td>
                      <td style={{ minWidth: 0 }}>
                        <span
                          className="history-truncate"
                          title={job.platformsLabel || (job.platforms.length > 0 ? job.platforms.join(", ") : "unknown")}
                        >
                          {job.platformsLabel || (job.platforms.length > 0 ? job.platforms.join(", ") : "unknown")}
                        </span>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
          {!historyLoading && historyCursor && (
            <div style={{ display: "flex", justifyContent: "center", marginTop: "12px" }}>
              <button
                onClick={loadMoreHistory}
                disabled={historyLoadingMore}
                data-testid="history-load-more"
                style={{
                  padding: "7px 14px", borderRadius: "8px", fontSize: "11px", fontWeight: "700",
                  background: "rgba(255,255,255,0.04)", border: "1px solid var(--border-subtle)",
                  color: "var(--text-secondary)",
                  cursor: historyLoadingMore ? "wait" : "pointer",
                }}
              >
                {historyLoadingMore ? "Loading…" : "Load older"}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Analysis Results View */}
      {reportData && (
        <>
          {/* Top Verdict Overview Card */}
          <div className="glass-panel" data-testid="verdict-card" style={{ padding: "24px", marginTop: "24px", marginBottom: "24px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "16px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "16px", minWidth: 0, flex: "1 1 320px" }}>
                <div style={{
                  width: "48px", height: "48px", borderRadius: "12px",
                  background: verdictColors.background,
                  display: "flex", alignItems: "center", justifyContent: "center"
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
                    <span data-testid="verdict-tone-badge" style={{
                      fontSize: "11px", fontWeight: "700", padding: "3px 8px", borderRadius: "6px",
                      background: verdictColors.background,
                      color: verdictColors.color,
                      border: `1px solid ${verdictColors.border}`
                    }}>
                      {verdictView.label}
                    </span>
                    {reportData.classification && (
                      <span data-testid="classification-badge" style={{
                        fontSize: "11px", fontWeight: "700", padding: "3px 8px", borderRadius: "6px",
                        background: "rgba(6, 182, 212, 0.15)",
                        color: "var(--brand)",
                        border: "1px solid rgba(6, 182, 212, 0.3)"
                      }}>
                        {reportData.classification.contentType?.toUpperCase()}
                        {reportData.classification.confidence != null && ` (${reportData.classification.confidence}%)`}
                      </span>
                    )}
                  </div>
                  <p style={{ fontSize: "13px", color: "var(--text-secondary)", marginTop: "4px" }}>
                    {reportIsDegraded ? "Results below are partial." : reportData.summary}
                  </p>
                </div>
              </div>

              <div style={{ display: "flex", gap: "20px", alignItems: "flex-start", flexWrap: "wrap", justifyContent: "flex-end", minWidth: 0, rowGap: "10px" }}>
                {/* P5 STEP 3: must_fix shows as FIX, recommended as CHECK, and
                    strategic is not shown at all. The stored values are unchanged.
                    Every block uses the same label row and value row, so the four
                    stats share one baseline. */}
                <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "4px", textAlign: "center" }} data-testid="verdict-fix-block">
                  <span data-testid="verdict-fix-label" style={{ fontSize: "11px", lineHeight: "14px", color: "var(--text-muted)", fontWeight: "700" }}>FIX</span>
                  <p data-testid="verdict-fix-count" style={{ fontSize: "20px", lineHeight: "26px", fontWeight: "800", color: reportData.mustFixCount > 0 ? "var(--must-fix)" : "#fff" }}>
                    {reportData.mustFixCount}
                  </p>
                </div>
                <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "4px", textAlign: "center" }} data-testid="verdict-check-block">
                  <span data-testid="verdict-check-label" style={{ fontSize: "11px", lineHeight: "14px", color: "var(--text-muted)", fontWeight: "700" }}>CHECK</span>
                  <p data-testid="verdict-check-count" style={{
                    fontSize: "20px",
                    lineHeight: "26px",
                    fontWeight: "800",
                    color: reportIsDegraded && reportData.mustFixCount === 0 ? "var(--recommended)" : "var(--accent-pink)",
                  }}>
                    {reportData.recommendedCount}
                  </p>
                </div>
                <div data-testid="verdict-loudness" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "4px", textAlign: "center", borderLeft: "1px solid var(--border-subtle)", paddingLeft: "16px" }}>
                  <span data-testid="verdict-loudness-label" style={{ fontSize: "11px", lineHeight: "14px", color: "var(--text-muted)", fontWeight: "700" }}>LOUDNESS</span>
                  <p data-testid="verdict-loudness-value" style={{ fontSize: "14px", lineHeight: "26px", fontWeight: "700", color: "#fff" }}>
                    {reportData.audioLoudness !== null && reportData.audioLoudness !== undefined && !isNaN(reportData.audioLoudness)
                      ? `${reportData.audioLoudness} LUFS`
                      : "Not measured"}
                  </p>
                  {/* P5 ISSUES fix: the true peak is measured but never an issue
                      (true_peak_headroom is disabled), so it lives in the details. */}
                  {reportData.audioTruePeak !== null && reportData.audioTruePeak !== undefined && (
                    <p style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "600" }}>
                      {reportData.audioTruePeak} dBTP true peak
                    </p>
                  )}
                </div>
                {/* P4.3: Export PDF — a presigned GET URL from the server, or "PDF not generated". */}
                <div data-testid="verdict-export" style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: "4px", borderLeft: "1px solid var(--border-subtle)", paddingLeft: "16px" }}>
                  <span aria-hidden="true" data-testid="verdict-export-label" style={{ fontSize: "11px", lineHeight: "14px", fontWeight: "700", visibility: "hidden" }}>PDF</span>
                  <button
                    data-testid="verdict-export-button"
                    onClick={exportReportPdf}
                    disabled={pdfBusy}
                    style={{
                      display: "flex", alignItems: "center", gap: "8px",
                      padding: "9px 14px", borderRadius: "9px",
                      background: "rgba(244, 63, 94, 0.15)", border: "1px solid var(--accent-pink)",
                      color: "#fff", fontSize: "12px", fontWeight: "700",
                      cursor: pdfBusy ? "wait" : "pointer",
                    }}
                  >
                    <Download size={14} />
                    {pdfBusy ? "Preparing…" : "Export PDF"}
                  </button>
                  {pdfNotice && (
                    <span style={{ fontSize: "11px", color: "var(--recommended)" }}>{pdfNotice}</span>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Incomplete review notice: display mapping only, stored counts unchanged */}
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
                fontSize: "13px"
              }}
            >
              <AlertTriangle size={18} style={{ flexShrink: 0 }} />
              <div>
                {degradedCount === 1 ? "1 check did not run" : `${degradedCount} checks did not run`}
                {unavailableNames.length > 0 && (
                  <span data-testid="unavailable-check-names"> ({unavailableNames.join(", ")})</span>
                )}
                . Results below are partial.
                {/* RUN 5n / Step 3: the worker stores WHY a check could not
                    measure; show it instead of leaving the operator guessing. */}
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
                fontSize: "13px"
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
                  <div key={p.personId || idx} data-testid="presenter-repeat-item" style={{
                    display: "flex", alignItems: "center", gap: "14px",
                    padding: "12px 14px", borderRadius: "8px",
                    background: "rgba(251, 191, 36, 0.08)", border: "1px solid rgba(251, 191, 36, 0.25)",
                  }}>
                    {p.thumbnail && (
                      <img
                        src={p.thumbnail}
                        alt="Presenter"
                        width={56}
                        height={56}
                        style={{ width: "56px", height: "56px", borderRadius: "8px", objectFit: "cover", flexShrink: 0 }}
                      />
                    )}
                    <div style={{ display: "flex", flexDirection: "column", gap: "4px", minWidth: 0 }}>
                      <p style={{ fontSize: "13px", fontWeight: "600", color: "#fff", margin: 0 }}>{p.message}</p>
                      {p.detail && (
                        <p style={{ fontSize: "12px", color: "var(--text-secondary)", margin: 0 }}>{p.detail}</p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {reportData.aiSuggestions?.items?.length > 0 && (
            <div data-testid="ai-suggestions" className="glass-panel" style={{ padding: "24px", marginBottom: REPORT_CARD_GAP }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
                <h3 style={{ fontSize: "15px", fontWeight: "700" }}>AI suggestions</h3>
                <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                  {reportData.aiSuggestions.items.length} suggestion{reportData.aiSuggestions.items.length === 1 ? "" : "s"}
                </span>
              </div>
              <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginBottom: "14px" }}>
                These are AI-written suggestions, not measured checks. They do not change the verdict, the FIX/CHECK counts or the prediction lock.
              </p>
              <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
                {reportData.aiSuggestions.items.map(item => (
                  <div key={item.id} data-testid="ai-suggestion" style={{
                    padding: "16px 18px", borderRadius: "8px", background: "rgba(0,0,0,0.25)",
                    border: "1px dashed var(--border-subtle)",
                  }}>
                    <div style={{ display: "flex", gap: "10px", alignItems: "baseline", marginBottom: "4px", flexWrap: "wrap" }}>
                      <span style={{ fontSize: "11px", color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
                        {item.timestamp}
                      </span>
                      <span style={{ fontSize: "10px", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
                        {item.agentLabel || item.agent}
                      </span>
                      <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>{AI_SUGGESTION_LABEL}</span>
                    </div>
                    <h4 style={{ fontSize: "13px", fontWeight: "700", color: "#fff", marginBottom: "4px" }}>{item.title}</h4>
                    <p style={{ fontSize: "12px", color: "var(--text-secondary)" }}>{item.evidence}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Platform Report Tabs */}
          <div data-testid="platform-report-tabs" style={{ display: "flex", gap: "10px", marginBottom: "20px", flexWrap: "wrap", rowGap: "8px" }}>
            {(selectedPlatforms.length > 0 ? selectedPlatforms : platforms.map(p => p.id)).map(p => (
              <button
                key={p}
                onClick={() => setActiveTab(p)}
                style={{
                  padding: "8px 20px", borderRadius: "10px", fontSize: "13px", fontWeight: "700",
                  border: activeTab === p ? "1px solid var(--accent-pink)" : "1px solid var(--border-subtle)",
                  background: activeTab === p ? "rgba(244, 63, 94, 0.15)" : "rgba(0,0,0,0.2)",
                  color: activeTab === p ? "#fff" : "var(--text-secondary)",
                  cursor: "pointer", textTransform: "capitalize"
                }}
              >
                {p} Report
              </button>
            ))}
          </div>

          {/* Report Body */}
          <div className="report-body-grid" style={{ display: "grid", gap: REPORT_CARD_GAP }}>
            <div style={{ display: "flex", flexDirection: "column", gap: REPORT_CARD_GAP, minWidth: 0 }}>
            {/* Findings List */}
            <div className="glass-panel" data-testid="findings-card" style={{ padding: "24px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "20px" }}>
                <h3 style={{ fontSize: "16px", fontWeight: "700" }}>Quality Findings & Evidence</h3>
                <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                  {visibleIssues(reportData.findings).length} findings recorded
                </span>
              </div>

              {visibleIssues(reportData.findings).length === 0 ? (
                <div style={{ padding: "36px 20px", textAlign: "center" }}>
                  <CheckCircle2 size={32} color="var(--pass)" style={{ margin: "0 auto 8px" }} />
                  {/* P5 STEP 3: the same sentence the PDF shows. */}
                  <p style={{ fontSize: "14px", fontWeight: "700", color: "#fff" }}>{NO_ISSUES_TEXT}</p>
                  <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "4px" }}>
                    Safe zones, typography, voice loudness, and visual boundaries all passed inspection.
                  </p>
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
                  {visibleIssues(reportData.findings).map(f => (
                    <div key={f.id} data-testid="finding-card" style={{
                      padding: "16px 18px", borderRadius: "10px",
                      background: "rgba(0,0,0,0.3)", border: "1px solid var(--border-subtle)"
                    }}>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px", gap: "10px", flexWrap: "wrap", rowGap: "6px" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
                          <span className={`badge ${f.severity.toLowerCase().replace('_', '-')}`} style={{ lineHeight: 1.4 }}>
                            {f.severityLabel || f.severity}
                          </span>
                          <span style={{ fontSize: "12px", color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
                            {f.timestamp
                              || (String(f?.evidence?.status || "").toLowerCase() === "unknown" ? "unknown" : "Whole video")}
                          </span>
                        </div>
                        <span className={`badge ${f.category?.toLowerCase()}`} style={{ fontSize: "10px", padding: "2px 8px" }}>
                          {f.category}
                        </span>
                      </div>

                      <h4 data-testid="finding-title" style={{ fontSize: "14px", fontWeight: "700", marginBottom: "4px", color: "#fff" }}>{f.title}</h4>

                      {shouldShowCtaVerdict(f, reportData.ctaVerdict) && (
                        <div style={{
                          display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap",
                          margin: "6px 0 8px", fontSize: "11px", fontWeight: "700"
                        }}>
                          <span style={{
                            padding: "3px 8px", borderRadius: "6px",
                            background: reportData.ctaVerdict.verdict === "present"
                              ? "rgba(16, 185, 129, 0.15)" : "rgba(245, 158, 11, 0.12)",
                            border: `1px solid ${reportData.ctaVerdict.verdict === "present"
                              ? "rgba(16, 185, 129, 0.35)" : "rgba(245, 158, 11, 0.35)"}`,
                            color: reportData.ctaVerdict.verdict === "present" ? "var(--pass)" : "#fcd34d",
                            textTransform: "uppercase"
                          }}>
                            CTA verdict: {reportData.ctaVerdict.verdict}
                          </span>
                          {reportData.ctaVerdict.conflict && (
                            <span style={{ color: "var(--must-fix)", fontWeight: "600" }}>
                              sources disagree ({reportData.ctaVerdict.sources
                                .map(s => `${s.source}=${s.polarity}`).join(", ")})
                            </span>
                          )}
                          <span style={{ color: "var(--text-muted)", fontWeight: "600" }}>
                            confidence: {reportData.ctaVerdict.confidence ?? "unknown"}
                          </span>
                        </div>
                      )}
                      <p style={{ fontSize: "13px", color: "var(--text-secondary)", marginBottom: "8px" }}>{f.description}</p>

                      {f.recommendation && (
                        <div style={{
                          padding: "10px", borderRadius: "6px", background: "rgba(255,255,255,0.02)",
                          fontSize: "12px", color: "var(--text-muted)", borderLeft: "3px solid var(--border-subtle)"
                        }}>
                          <span style={{ fontWeight: "700", color: "#fff" }}>Action: </span>{f.recommendation}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Technical quality (P3.4): deterministic metrics, always visible. */}
            <div className="glass-panel" data-testid="technical-quality" style={{ padding: "24px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", marginBottom: "6px" }}>
                <h3 style={{ fontSize: "16px", fontWeight: "700" }}>Technical quality</h3>
                <span data-testid="technical-quality-count" style={{ fontSize: "12px", color: "var(--text-muted)", whiteSpace: "nowrap" }}>
                  {reportData.quality ? `${reportData.quality.metrics.length} metrics` : "Not measured"}
                </span>
              </div>
              <p data-testid="technical-quality-subtitle" style={{ fontSize: "12px", color: "var(--text-secondary)", marginBottom: "16px" }}>
                {reportData.quality ? (
                  <>
                    {reportData.quality.width && reportData.quality.height
                      ? `${reportData.quality.width}x${reportData.quality.height}`
                      : "resolution unknown"}
                    {reportData.quality.fps ? ` · ${Number(reportData.quality.fps).toFixed(2)} fps` : ""}
                    {reportData.quality.seconds !== null
                      ? ` · measured in ${reportData.quality.seconds.toFixed(1)}s`
                      : ""}
                    {" · ffprobe + OpenCV, no AI"}
                  </>
                ) : "The deterministic quality metrics were not measured for this report."}
              </p>
              {reportData.quality ? (
                <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                  {reportData.quality.metrics.map(metric => {
                    const pill = qualityMetricPill(metric);
                    return (
                      <div key={metric.id} data-testid="quality-metric" style={{
                        display: "grid",
                        gridTemplateColumns: "minmax(0, 1.3fr) minmax(0, 1fr) 112px",
                        columnGap: "12px", rowGap: "4px", alignItems: "baseline",
                        padding: "12px 14px", borderRadius: "10px",
                        background: "rgba(0,0,0,0.3)", border: "1px solid var(--border-subtle)",
                      }}>
                        <span data-testid="quality-metric-name" style={{ fontSize: "13px", fontWeight: "700", color: "#fff", minWidth: 0, overflowWrap: "anywhere" }}>
                          {metric.label}
                        </span>
                        <span data-testid="quality-metric-value" style={{ fontSize: "13px", color: "var(--text-secondary)", fontFamily: "var(--font-mono)", minWidth: 0, overflowWrap: "anywhere" }}>
                          {metric.value === null || metric.value === undefined
                            ? "not measured"
                            : `${metric.value}${metric.unit ? ` ${metric.unit}` : ""}`}
                        </span>
                        <span data-testid="quality-metric-pill-cell" style={{ justifySelf: "end", display: "flex", justifyContent: "flex-end", width: "100%" }}>
                          <span data-testid="quality-metric-pill" className={`badge ${pill.badge}`} style={{ fontSize: "10px", padding: "2px 8px", whiteSpace: "nowrap" }}>
                            {pill.text}
                          </span>
                        </span>
                        {metric.detail && (
                          <span data-testid="quality-metric-detail" style={{ gridColumn: "1 / -1", fontSize: "12px", color: "var(--text-secondary)", lineHeight: 1.5 }}>
                            {metric.detail}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div style={{ fontSize: "12px", color: "var(--text-secondary)" }}>Not measured</div>
              )}
            </div>

            <div className="glass-panel" data-testid="timeline-card" style={{ padding: "24px" }}>
              {/* Camera & Transition Timeline (P3.2 whole-video events) */}
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px" }}>
                  <h3 style={{ fontSize: "16px", fontWeight: "700" }}>Camera & Transition Timeline</h3>
                  <span style={{ fontSize: "12px", color: "var(--text-muted)" }} data-testid="video-events-count">
                    {/* Step 5: never "0 events" for a stage that did not run. */}
                    {eventsNotAnalysed
                      ? "Not analysed"
                      : `${reportData.videoEvents ? reportData.videoEvents.length : 0} events`}
                  </span>
                </div>
                {eventsNotAnalysed ? (
                  <p style={{ fontSize: "13px", color: "var(--text-secondary)" }} data-testid="video-events-not-analysed">
                    Not analysed{reportData.videoEventsSkipReason ? `: ${reportData.videoEventsSkipReason}` : "."}
                  </p>
                ) : (!reportData.videoEvents || reportData.videoEvents.length === 0) ? (
                  <p style={{ fontSize: "13px", color: "var(--text-secondary)" }}>
                    No camera movements or transitions were reported.
                  </p>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                    {reportData.videoEvents.map(e => (
                      <div key={e.id} data-testid="video-event-row" className="report-timeline-row" style={{
                        padding: "10px 12px", borderRadius: "8px",
                        background: "rgba(0,0,0,0.25)", border: "1px solid var(--border-subtle)"
                      }}>
                        <span data-testid="video-event-time" className="report-timeline-time" style={{ fontSize: "12px", color: "var(--text-muted)", fontFamily: "var(--font-mono)" }}>
                          {e.timestamp || "—"}
                        </span>
                        <span data-testid="video-event-badge" className={`badge report-timeline-badge ${e.category === "camera_motion" ? "recommended" : "strategic"}`} style={{ fontSize: "10px", padding: "2px 8px", textTransform: "capitalize" }}>
                          {e.type}
                        </span>
                        <div data-testid="video-event-description" className="report-timeline-desc" style={{ fontSize: "13px", color: "var(--text-secondary)" }}>
                          <span>{e.description}</span>
                          {e.source && (
                            <span style={{ marginLeft: "6px", fontSize: "10px", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.04em" }}>
                              {e.source}
                              {e.confirmedBy && e.confirmedBy.includes("gemini") ? " + gemini" : ""}
                            </span>
                          )}
                          {e.unconfirmed && (
                            <span title="Gemini saw this framing change but OpenCV could not measure it (for example across a cut)" style={{ marginLeft: "6px", fontSize: "10px", color: "#fcd34d" }}>
                              unconfirmed
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Run details (P3.3 B2, A8): one collapsed audit block, no new page */}
              {reportData.runAudit && (
                <details style={{
                  marginTop: "20px", padding: "12px 16px", borderRadius: "10px",
                  background: "rgba(0,0,0,0.25)", border: "1px solid var(--border-subtle)"
                }}>
                  <summary style={{ cursor: "pointer", fontSize: "13px", fontWeight: "700", color: "#fff" }}>
                    Run details
                  </summary>
                  <div style={{ marginTop: "10px", fontSize: "11px", color: "var(--text-muted)" }}>
                    <div>
                      started {reportData.runAudit.startedAt || "unknown"}
                      {" · "}finished {reportData.runAudit.finishedAt || "unknown"}
                      {" · "}git {reportData.runAudit.git || "unavailable"}
                    </div>
                    <div style={{ marginTop: "8px", display: "flex", flexDirection: "column", gap: "4px" }}>
                      {reportData.runAudit.stages.map(row => (
                        <div key={row.stage} style={{
                          display: "grid",
                          gridTemplateColumns: "minmax(0, 1.1fr) minmax(0, 1.6fr) minmax(0, 0.8fr) minmax(0, 0.7fr) minmax(0, 0.8fr)",
                          columnGap: "10px", padding: "3px 0", minWidth: 0, overflowWrap: "anywhere",
                          fontFamily: "var(--font-mono)"
                        }}>
                          <span style={{ color: "#fff" }}>{row.stage}</span>
                          <span title={`${row.provider} · ${row.endpoint}`}>
                            {/* RUN 5n / Part 3: "no model" for a deterministic
                                stage, "not run" for a skipped one, and amber
                                "unknown" only where a model was expected. */}
                            <span style={row.modelUncertain ? { color: "#fcd34d" } : undefined}>
                              {row.modelLabel}
                            </span>
                            {row.provider !== "unknown" && (
                              <span style={{ color: "var(--text-muted)" }}> · {row.provider}</span>
                            )}
                          </span>
                          <span>prompt {row.promptVersion}</span>
                          <span>{row.seconds !== null ? `${row.seconds.toFixed(1)}s` : "unknown"}</span>
                          {/* Step 5: a skipped stage reads "skipped", not "ok". */}
                          <span
                            title={row.skipReason || undefined}
                            style={{
                              color: row.status === "ok"
                                ? "var(--pass)"
                                : row.status === "skipped" ? "var(--text-muted)" : "#fcd34d",
                            }}
                          >
                            {row.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </details>
              )}

            </div>
            </div>

            {/* Prediction Panel */}
            <div>
              <div className="glass-panel" data-testid="performance-forecast-card" style={{ padding: "24px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "16px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                    <BarChart3 size={18} color="var(--accent-pink)" />
                    <h3 style={{ fontSize: "16px", fontWeight: "700" }}>Performance Forecast</h3>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", justifyContent: "flex-end" }}>
                    {forecastLocked ? (
                      <span className="badge must-fix" style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                        <Lock size={12} />
                        <span>LOCKED</span>
                      </span>
                    ) : (
                      <span className="badge pass" style={{ display: "flex", alignItems: "center", gap: "4px" }}>
                        <Unlock size={12} />
                        <span>UNLOCKED</span>
                      </span>
                    )}
                    {forecastState.fallbackPool && (
                      <span
                        data-testid="fallback-pool-label"
                        style={{
                          padding: "3px 8px", borderRadius: "6px",
                          background: "rgba(245, 158, 11, 0.14)", border: "1px solid rgba(245, 158, 11, 0.35)",
                          color: "#fcd34d", fontSize: "10px", fontWeight: "800",
                        }}
                      >
                        {FALLBACK_POOL_LABEL}
                      </span>
                    )}
                  </div>
                </div>

                {forecastLocked ? (
                  <div style={{
                    padding: "20px 14px", textAlign: "center", borderRadius: "10px",
                    background: "rgba(239, 68, 68, 0.08)", border: "1px dashed var(--must-fix)"
                  }}>
                    <Lock size={28} color="var(--must-fix)" style={{ margin: "0 auto 8px" }} />
                    <p style={{ fontSize: "13px", fontWeight: "700", color: "#fff" }}>
                      {forecastState.unavailable
                        ? "Prediction unavailable"
                        : forecastState.insufficient
                          ? "Not enough data to forecast"
                          : "Forecast Distribution Locked"}
                    </p>
                    <p data-testid="forecast-locked-reason" style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "6px", lineHeight: 1.4 }}>
                      {forecastLockedReason}
                    </p>
                  </div>
                ) : reportData.prediction ? (
                  <>
                    <div style={{ textAlign: "center", padding: "16px 0", borderBottom: "1px solid var(--border-subtle)" }}>
                      <p style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "700" }}>ESTIMATED 7-DAY VIEWS (p25 - p75)</p>
                      <p style={{ fontSize: "28px", fontWeight: "800", marginTop: "4px", letterSpacing: "-0.5px" }}>
                        {Number(reportData.prediction.p25 || 0).toLocaleString()} - {Number(reportData.prediction.p75 || 0).toLocaleString()}
                      </p>
                      <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "2px" }}>
                        Median ~{Number(reportData.prediction.p50 || 0).toLocaleString()} views
                      </p>
                    </div>

                    <div style={{ marginTop: "16px", display: "flex", flexDirection: "column", gap: "10px", fontSize: "12px" }}>
                      <div style={{ display: "flex", justifyContent: "space-between" }}>
                        <span style={{ color: "var(--text-muted)" }}>Confidence Score:</span>
                        <span style={{ fontWeight: "700", color: "#fff" }}>{reportData.prediction.confidence}%</span>
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between" }}>
                        <span style={{ color: "var(--text-muted)" }}>Repetition Risk:</span>
                        <span style={{ fontWeight: "700", color: "var(--pass)" }}>
                          {reportData.prediction.noveltyRisk || "LOW"}
                        </span>
                      </div>
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                        <span style={{ color: "var(--text-muted)" }}>Calibration Factor:</span>
                        <span style={{ fontWeight: "700", color: "var(--accent-cyan)" }}>
                          {Number(reportData.prediction.calibrationFactor || 1.0).toFixed(3)}x
                        </span>
                      </div>
                    </div>

                    <div style={{ marginTop: "14px", display: "flex", justifyContent: "flex-end" }}>
                      <button
                        onClick={() => setShowDiagnosticModal(true)}
                        style={{
                          fontSize: "11px", fontWeight: "600", color: "var(--accent-cyan)",
                          background: "rgba(6, 182, 212, 0.08)", border: "1px solid rgba(6, 182, 212, 0.2)",
                          padding: "4px 8px", borderRadius: "6px", cursor: "pointer", display: "flex", alignItems: "center", gap: "4px"
                        }}
                      >
                        <Eye size={12} /> View Accuracy Diagnostics
                      </button>
                    </div>

                    {/* Step 6: a real markdown render, so raw "###" cannot leak. */}
                    {reportData.prediction.narrative && (
                      <div
                        data-testid="forecast-narrative"
                        style={{
                          marginTop: "16px", padding: "10px", borderRadius: "8px",
                          background: "rgba(255,255,255,0.03)", fontSize: "12px",
                          color: "var(--text-secondary)", lineHeight: 1.5,
                        }}
                        dangerouslySetInnerHTML={{
                          __html: renderNarrativeMarkdown(reportData.prediction.narrative),
                        }}
                      />
                    )}
                    {/* Step 6: the only slot shown is one real timing fit measured. */}
                    <div style={{ marginTop: "10px", fontSize: "12px", color: "var(--text-muted)" }} data-testid="forecast-slot">
                      <span style={{ fontWeight: "700", color: "#fff" }}>Proposed window: </span>
                      {proposedSlot(reportData.prediction).available
                        ? proposedSlot(reportData.prediction).label
                        : proposedSlot(reportData.prediction).label}
                      {proposedSlot(reportData.prediction).note && (
                        <span> — {proposedSlot(reportData.prediction).note}</span>
                      )}
                    </div>
                  </>
                ) : (
                  <div style={{ textAlign: "center", padding: "24px 12px" }}>
                    <Sparkles size={24} color="var(--accent-purple)" style={{ margin: "0 auto 8px" }} />
                    <p style={{ fontSize: "13px", fontWeight: "700", color: "#fff" }}>Forecast Model Ready</p>
                    <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "4px" }}>
                      Predictions activate when post actuals are calibrated.
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Embedded What-If Simulator for Completed Video Analysis */}
          {!isLocked && reportData.prediction && (
            <WhatIfSimulator
              mode="video_linked"
              jobId={reportData.jobId}
              videoId={reportData.videoId}
              baseContext={reportData.prediction}
              genericBaseline={classificationMissing}
            />
          )}

          {/* Post Performance Linking & Checkpoint Tracking Panel */}
          {!isLocked && reportData.prediction && (
            <div style={{ marginTop: "24px" }}>
              <PostLinkingPanel
                key={reportData.prediction.id || reportData.jobId}
                predictionRunId={reportData.prediction.id}
                jobId={reportData.jobId}
                platform={reportData.prediction.platform}
                initialUrl={reportData.prediction.publishedPostUrl}
                initialPlatformPostId={reportData.prediction.publishedPlatformPostId}
                initialLinkedAt={reportData.prediction.postLinkedAt}
                predictedP50={reportData.prediction.p50}
                predictedP25={reportData.prediction.p25}
                predictedP75={reportData.prediction.p75}
              />
            </div>
          )}

          {/* 5-Way Diagnostic Breakdown Modal */}
          <DiagnosticBreakdownModal
            isOpen={showDiagnosticModal}
            onClose={() => setShowDiagnosticModal(false)}
          />
        </>
      )}
    </div>
  );
}
