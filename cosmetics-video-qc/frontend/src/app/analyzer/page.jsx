"use client";

import { useState, useEffect, useRef, useMemo } from "react";
import { AlertCircle, CheckCircle2, Inbox, Loader2, Sparkles } from "lucide-react";
import WhatIfSimulator from "../components/WhatIfSimulator";
import PostLinkingPanel from "../components/PostLinkingPanel";
import DiagnosticBreakdownModal from "../components/DiagnosticBreakdownModal";
import PageStatus from "../components/PageStatus";
import { mapStageNameToIndex, resolvePipelineDisplay, creepProgress, stageAlignedBarPct } from "@/lib/analyzerStages";
import { forecastDisplayState } from "@/lib/forecastDisplay";
import { mapHistoryRows } from "@/lib/historyList";
import { sameDisplayFilename } from "@/lib/duplicateJob";
import { OPTIONAL_CHECKS, OPTIONAL_CHECK_IDS } from "@/lib/optionalChecks";
import { canRecheck } from "@/lib/videoVersions";
import { isUuid } from "@/lib/ids";
import { renderNarrativeMarkdown } from "@/lib/forecastNarrative";
// RUN 11 / F-06: one rule for an expired session, shared with the other pages.
import { handleUnauthorized } from "@/lib/sessionFetch";
import { AI_SUGGESTION_LABEL, verdictDisplayForReport, degradedStageCount, unavailableCheckNames, unavailableCheckReasons, intelligenceWarningMessages, presenterWarningMessages, classificationIncomplete, verdictTone } from "@/lib/reportMapping";
import { ANALYZER_PLATFORMS, ANALYZER_STAGES, REPORT_CARD_GAP, defaultForecastPlatform, normalizeReportPredictions, startedByLabel, formatRunTime, formatRunElapsed } from "./analyzerHelpers";
import AiFindersCard from "./components/AiFindersCard";
import ActiveJobsBanner from "./components/ActiveJobsBanner";
import AnalyzerDialogs from "./components/AnalyzerDialogs";
import UploadAndStagePanel from "./components/UploadAndStagePanel";
import ReportHistoryTable from "./components/ReportHistoryTable";
import ReportVerdictSection from "./components/ReportVerdictSection";
import RecheckComparison from "./components/RecheckComparison";
import RecheckDialog from "./components/RecheckDialog";
import ReportFindingsSection from "./components/ReportFindingsSection";
import ReportForecastCard from "./components/ReportForecastCard";

export default function AnalyzerPage() {
  // W8: optional QC checks the operator ticked for THIS job. Empty = none, which
  // is the same behaviour as before this feature existed.
  const [optionalCheckIds, setOptionalCheckIds] = useState([]);
  const [analyzing, setAnalyzing] = useState(false);
  const [stageIndex, setStageIndex] = useState(-1);
  const [selectedForecastPlatform, setSelectedForecastPlatform] = useState("tiktok");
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
  // A report opened by a link (/analyzer?report=<job id>, e.g. from the Dashboard).
  const [openingReport, setOpeningReport] = useState(false);
  const reportTopRef = useRef(null);
  const scrollToReportRef = useRef(false);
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
  // The shared list could not be read: keep the last good list and say so.
  const [activeJobsError, setActiveJobsError] = useState(false);
  const [stopTarget, setStopTarget] = useState(null);
  const [stoppingJobId, setStoppingJobId] = useState(null);
  // RUN 8: a duplicate warning names the running job before a second paid run.
  const [duplicatePrompt, setDuplicatePrompt] = useState(null);
  // The report whose fixed version is being uploaded (the popup is open).
  const [recheckJobId, setRecheckJobId] = useState(null);
  const activeJobIdsRef = useRef(new Set());
  // RUN 11 / F-06: at most one login redirect per page load.
  const redirectingRef = useRef(false);
  const pollJobStatusRef = useRef(null);
  const loadActiveJobsRef = useRef(null);
  const openSavedReportRef = useRef(null);

  // RUN 11 / F-13: the upload limit the SERVER enforces. /api/analyze/upload-url
  // returns maxUploadMb (MAX_UPLOAD_MB, default 300); until the first response we show
  // the same default, so the copy can never disagree with enforcement.
  const [maxUploadMb, setMaxUploadMb] = useState(300);

  const platforms = ANALYZER_PLATFORMS;
  const stages = ANALYZER_STAGES;

  const clearActiveJob = () => {
    if (pollIntervalRef.current) {
      clearInterval(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }
    setActiveJobId(null);
    try {
      localStorage.removeItem("qc_active_job");
    } catch {}
  };

  const pollJobStatus = (jobId) => {
    if (pollIntervalRef.current) {
      clearInterval(pollIntervalRef.current);
    }

    setActiveJobId(jobId);
    setAnalyzing(true);
    setJobStatus(null);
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
          setSelectedForecastPlatform(defaultForecastPlatform(reportJson));
          loadHistory();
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

  // Keep the refs on the newest closures. Declared before the mount-only
  // effects so they are filled before those effects read them.
  useEffect(() => {
    pollJobStatusRef.current = pollJobStatus;
    loadActiveJobsRef.current = loadActiveJobs;
    openSavedReportRef.current = openSavedReport;
  });

  useEffect(() => {
    try {
      const saved = localStorage.getItem("qc_active_job");
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed?.jobId) {
          pollJobStatusRef.current(parsed.jobId);
        }
      }
    } catch {}

    return () => {
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
      }
    };
  }, []);

  // Declared after the effect above, so a running job is restored first.
  useEffect(() => {
    const jobId = new URLSearchParams(window.location.search).get("report");
    if (isUuid(jobId)) openSavedReportRef.current(jobId, { fromLink: true });
  }, []);

  // History loads above the report and pushes it down, so scroll once both are ready.
  useEffect(() => {
    if (!scrollToReportRef.current || !reportData || historyLoading) return;
    scrollToReportRef.current = false;
    reportTopRef.current?.scrollIntoView?.({ block: "start" });
  }, [reportData, historyLoading]);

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
  // The mount-only effects below run once but must always call the newest
  // closures, so they go through these refs instead of capturing render 1.
  const loadActiveJobs = async ({ reloadHistoryOnRemoval = true } = {}) => {
    if (typeof document !== "undefined" && document.hidden) return [];
    try {
      const res = await fetch("/api/analyze/active", { cache: "no-store" });
      // RUN 11 / F-06: stop polling once the session is gone.
      if (handleUnauthorized(res, (path) => window.location.assign(path), redirectingRef)) return [];
      const payload = await res.json();
      if (!res.ok || payload.error) {
        setActiveJobsError(true);
        return [];
      }
      setActiveJobsError(false);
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
    } catch {
      setActiveJobsError(true);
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
    loadActiveJobsRef.current();
    const timer = setInterval(() => {
      if (!document.hidden) loadActiveJobsRef.current();
    }, 5000);
    const onVisibilityChange = () => {
      if (!document.hidden) loadActiveJobsRef.current();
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
  // The address bar must not keep naming a report the page no longer shows.
  const clearReportLink = () => {
    if (new URLSearchParams(window.location.search).has("report")) {
      window.history.replaceState(null, "", window.location.pathname);
    }
  };

  const openSavedReport = async (jobId, { fromLink = false } = {}) => {
    if (!jobId) return;
    if (fromLink) setOpeningReport(true);
    else clearReportLink();
    setErrorMessage(null);
    setNoticeMessage(null);
    setPdfNotice(null);
    try {
      const res = await fetch(`/api/analyze/${jobId}/report`, { cache: "no-store" });
      if (handleUnauthorized(res, (path) => window.location.assign(path), redirectingRef)) return;
      const payload = await res.json();
      if (!res.ok || payload.error) {
        throw new Error(payload.error || "Unable to open the saved report");
      }
      if (fromLink) scrollToReportRef.current = true;
      setReportData(payload);
      setSelectedForecastPlatform(defaultForecastPlatform(payload));
      // A link can arrive while a restored job is running: leave its progress alone.
      if (!pollIntervalRef.current) {
        setStageIndex(-1);
        setProgressPct(100);
      }
      if (!fromLink) window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (err) {
      setErrorMessage(err.message || "Unable to open the saved report");
    } finally {
      if (fromLink) setOpeningReport(false);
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

  // `recheck` ({ jobId, file, fileSha256, optionalChecks }) uploads a fixed version of an
  // earlier report through the same steps; without it this is an ordinary analysis.
  const startAnalysis = async ({ allowDuplicate = false, recheck = null } = {}) => {
    const file = recheck ? recheck.file : selectedFile;
    if (!file) {
      setErrorMessage("Please select or drop an MP4 or MOV video file first.");
      return;
    }

    // RUN 8: a fresh read before uploading. The server repeats this check, so a
    // stale client list can never silently start a second paid run.
    if (!allowDuplicate && !recheck) {
      const freshJobs = await loadActiveJobs({ reloadHistoryOnRemoval: false });
      const duplicate = freshJobs.find((job) => sameDisplayFilename(job.filename, file.name));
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
    const chosenChecks = recheck ? recheck.optionalChecks : optionalCheckIds;
    const optionalChecks = OPTIONAL_CHECK_IDS.filter((id) => chosenChecks.includes(id));

    clearReportLink();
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
      const targetPlatforms = platforms.map((p) => p.id);

      let jobId = null;
      let videoId = null;
      let filename = file.name;

      // RUN 11 / F-24: ONE upload path for every file size. The multipart branch used
      // to serve files <= 4 MB and made the server buffer the whole video in memory
      // before validating its size; the presigned PUT streams straight to storage and
      // the server only ever receives the key plus the declared size.
      if (!file) {
        throw new Error("Please select or drop an MP4 or MOV video file first.");
      }
      {
        const urlRes = await fetch("/api/analyze/upload-url", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            filename: file.name,
            contentType: file.type || "video/mp4",
            fileSize: file.size,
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
          xhr.setRequestHeader("Content-Type", urlData.contentType || file.type || "video/mp4");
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
          xhr.send(file);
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
            fileSize: file.size,
            platforms: targetPlatforms,
            // W8: only the allow-listed optional checks, and only when selected.
            optionalChecks,
            allowDuplicate,
            ...(recheck ? { recheckOfJobId: recheck.jobId, fileSha256: recheck.fileSha256 } : {}),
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
        if (jobRes.status === 409 && jobJson.error === "recheck_running") {
          throw new Error(`A fixed version of this video is already being checked by ${startedByLabel(jobJson.startedBy)}.`);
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
      } catch {}

      pollJobStatus(jobId);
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
    pollJobStatus(job.jobId);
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
  // Only the newest version of a video can get a fixed version.
  const reportVersions = reportData?.versions || [];
  const offerRecheck = Boolean(reportData?.jobId) && canRecheck(reportData?.verdict)
    && reportVersions.length > 0
    && reportVersions[reportVersions.length - 1].jobId === reportData.jobId;
  const classificationMissing = classificationIncomplete(reportData);
  const platformPredictions = useMemo(() => normalizeReportPredictions(reportData), [reportData]);
  const activePrediction = platformPredictions[selectedForecastPlatform] || null;
  const forecastState = forecastDisplayState({
    isLocked,
    classificationMissing,
    prediction: activePrediction,
    // RUN 11 / F-08: "the prediction stage raised" is not a lock and not a forecast.
    predictionStatus: reportData?.predictionStatus || null,
  });
  const forecastLocked = forecastState.locked;
  const forecastLockedReason = forecastState.reason;
  const hasAnyForecastForLinking = Object.values(platformPredictions).some(Boolean);
  const analysisCompleted = jobStatus === "completed";
  const pipelineActive = Boolean(activeJobId) || analysisCompleted;
  const shownProgress = pipelineActive ? displayPct : progressPct;
  const shownProgressPct = Math.max(0, Math.floor(shownProgress));
  // The bar fills only the active stage's slice of the rail; the % label above
  // it keeps showing the job's overall progress.
  const stageBarPct = stageAlignedBarPct({
    stageIndex,
    workerPct: displayPct,
    uploadPct: progressPct,
    completed: analysisCompleted,
    uploading: !pipelineActive,
  });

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
            background: showPreprodSimulator ? "rgba(var(--accent-rgb), 0.18)" : "rgba(255, 255, 255, 0.05)",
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

      {/* V1: team-wide AI finders switch — new analyses only */}
      <AiFindersCard
        aiFindersState={aiFindersState}
        aiFindersLoading={aiFindersLoading}
        aiFindersSaving={aiFindersSaving}
        aiFindersError={aiFindersError}
        showAiFindersConfirm={showAiFindersConfirm}
        onToggle={onAiFindersToggle}
        onCancelConfirm={() => setShowAiFindersConfirm(false)}
        onConfirmEnable={() => saveAiFinders("on")}
      />

      {activeJobsError && (
        <p
          role="status"
          data-testid="active-jobs-error"
          style={{ fontSize: "12px", color: "#fcd34d", margin: "0 0 12px" }}
        >
          Live job list unavailable. Retrying automatically.
        </p>
      )}

      {/* RUN 8: shared live view — anyone can watch or stop any running job. */}
      <ActiveJobsBanner
        bannerJobs={bannerJobs}
        visibleBannerJobs={visibleBannerJobs}
        stages={stages}
        stoppingJobId={stoppingJobId}
        onWatchJob={watchActiveJob}
        onRequestStopJob={requestStopActiveJob}
      />

      <AnalyzerDialogs
        stopTarget={stopTarget}
        stoppingJobId={stoppingJobId}
        onCancelStop={() => setStopTarget(null)}
        onConfirmStop={stopActiveJob}
        duplicatePrompt={duplicatePrompt}
        onCancelDuplicate={() => setDuplicatePrompt(null)}
        onRunDuplicateAnyway={runDuplicateAnyway}
        onWatchDuplicateJob={watchDuplicateJob}
      />

      {recheckJobId && (
        <RecheckDialog
          jobId={recheckJobId}
          maxUploadMb={maxUploadMb}
          onClose={() => setRecheckJobId(null)}
          onSubmit={(recheck) => {
            setRecheckJobId(null);
            startAnalysis({ recheck });
          }}
          onWatchJob={(job) => {
            setRecheckJobId(null);
            watchActiveJob(job);
          }}
        />
      )}

      {/* Upload & Controls */}
      <UploadAndStagePanel
        isDragging={isDragging}
        selectedFile={selectedFile}
        maxUploadMb={maxUploadMb}
        optionalChecksRow={(
          <div className="upload-checks-section" data-testid="optional-checks">
            <p className="upload-checks-heading">Extra checks (optional)</p>
            <div className="upload-checks-grid">
              {OPTIONAL_CHECKS.map((check) => {
                const isOn = optionalCheckIds.includes(check.id);
                return (
                  <button
                    key={check.id}
                    type="button"
                    className="upload-check-card"
                    title={check.hint}
                    aria-pressed={isOn}
                    data-testid={`optional-check-${check.id}`}
                    onClick={() => setOptionalCheckIds((prev) => (
                      prev.includes(check.id) ? prev.filter((id) => id !== check.id) : [...prev, check.id]
                    ))}
                  >
                    <span className="upload-check-circle" aria-hidden="true">
                      {isOn ? "✓" : ""}
                    </span>
                    <span className="upload-check-body">
                      <span className="upload-check-title">{check.label}</span>
                      <span
                        data-testid={`optional-check-hint-${check.id}`}
                        className="upload-check-desc"
                      >
                        {check.hint}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
        analyzing={analyzing}
        activeJobId={activeJobId}
        canceling={canceling}
        stages={stages}
        stageIndex={stageIndex}
        shownProgress={shownProgress}
        shownProgressPct={shownProgressPct}
        stageBarPct={stageBarPct}
        analysisCompleted={analysisCompleted}
        stopLabel="Stop Analysis"
        onSetIsDragging={setIsDragging}
        onSelectFile={(file) => {
          setSelectedFile(file);
          setErrorMessage(null);
          setNoticeMessage(null);
        }}
        onFileError={(msg) => setErrorMessage(msg)}
        onStartAnalysis={startAnalysis}
        onCancelAnalysis={cancelAnalysis}
      />

      {/* Empty State when no analysis has run */}
      {!reportData && openingReport && (
        <div className="glass-panel" role="status" data-testid="opening-report" style={{ padding: "64px 32px", textAlign: "center", marginBottom: "24px" }}>
          <Loader2 size={32} className="animate-spin" color="var(--accent-pink)" style={{ margin: "0 auto 12px" }} />
          <p style={{ fontSize: "14px", fontWeight: "700", color: "#fff" }}>Opening report…</p>
        </div>
      )}
      {!reportData && !analyzing && !openingReport && (
        <div className="glass-panel" style={{ padding: "64px 32px", textAlign: "center", marginBottom: "24px" }}>
          <Inbox size={42} color="var(--text-muted)" style={{ margin: "0 auto 12px" }} />
          <h3 style={{ fontSize: "17px", fontWeight: "700" }}>No Video Analyzed Yet</h3>
          <p style={{ fontSize: "13px", color: "var(--text-secondary)", marginTop: "6px", maxWidth: "520px", margin: "6px auto 0" }}>
            Choose or drop a video above (vertical 9:16, portrait 4:5, square 1:1, or landscape 16:9), and click &quot;Run Deep Analysis&quot; to check safe zones, audio levels, and view predictions for TikTok, Instagram, Facebook, and YouTube.
          </p>
        </div>
      )}

      {/* P4.3: History — every saved report, newest first; a row opens that report */}
      {!analyzing && (
        <ReportHistoryTable
          columns={["DATE", "FILE", "BY", "STATUS", "VERDICT", "MUST-FIX", "RE-CHECK"]}
          historyJobs={historyJobs}
          historyLoading={historyLoading}
          historyError={historyError}
          historyCursor={historyCursor}
          historyLoadingMore={historyLoadingMore}
          renderByCell={(job) => (
            <td
              data-testid="history-by-cell"
              title={job.createdByEmail || "unknown"}
              style={{ minWidth: 0 }}
            >
              <span className="history-truncate">{startedByLabel(job.createdByEmail)}</span>
            </td>
          )}
          onRefresh={loadHistory}
          onOpenReport={openSavedReport}
          onLoadMore={loadMoreHistory}
          onRecheck={setRecheckJobId}
        />
      )}

      {/* Analysis Results View */}
      {reportData && (
        <>
          <div ref={reportTopRef} data-testid="report-top" />
          {/* Top Verdict Overview Card */}
          <ReportVerdictSection
            reportData={reportData}
            verdictView={verdictView}
            verdictColors={verdictColors}
            classificationMissing={classificationMissing}
            reportIsDegraded={reportIsDegraded}
            degradedCount={degradedCount}
            unavailableNames={unavailableNames}
            unavailableReasons={unavailableReasons}
            intelligenceNotes={intelligenceNotes}
            presenterNotes={presenterNotes}
            repeatingPresenters={repeatingPresenters}
            pdfBusy={pdfBusy}
            pdfNotice={pdfNotice}
            onExportPdf={exportReportPdf}
            onRecheck={offerRecheck ? () => setRecheckJobId(reportData.jobId) : null}
            recheckDisabled={analyzing}
          />

          <RecheckComparison
            versions={reportData.versions || []}
            recheck={reportData.recheck || null}
            currentJobId={reportData.jobId}
            onOpenVersion={(jobId) => {
              clearReportLink();
              openSavedReport(jobId, { fromLink: true }); // stay at the report, not the page top
            }}
          />

          {/* Report Body */}
          <div className="report-body-grid" style={{ display: "grid", gap: REPORT_CARD_GAP }}>
            <div style={{ display: "flex", flexDirection: "column", gap: REPORT_CARD_GAP, minWidth: 0 }}>
            {/* Findings List & Technical quality */}
            <ReportFindingsSection
              reportData={reportData}
              reportIsDegraded={reportIsDegraded}
              degradedCount={degradedCount}
              unavailableNames={unavailableNames}
              aiSuggestionsSlot={reportData.aiSuggestions?.items?.length > 0 ? (
                <div data-testid="ai-suggestions" className="glass-panel" style={{ padding: "24px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
                    <h3 style={{ fontSize: "15px", fontWeight: "700" }}>AI suggestions</h3>
                    <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                      {reportData.aiSuggestions.items.length} suggestion{reportData.aiSuggestions.items.length === 1 ? "" : "s"}
                    </span>
                  </div>
                  <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginBottom: "14px" }}>
                    These are AI-written suggestions, not measured checks. They do not change the verdict, the Must fix / To check counts or the prediction lock.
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
              ) : null}
            />

            <div className="glass-panel" data-testid="timeline-card" style={{ padding: "24px" }}>
              {/* Camera & Transition Timeline (collapsed by default) */}
              <details data-testid="timeline-details" className="collapsible-card-details">
                <summary
                  data-testid="timeline-summary"
                  style={{
                    cursor: "pointer",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: "12px",
                    listStyle: "none",
                  }}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "8px", fontSize: "16px", fontWeight: "700", color: "#fff" }}>
                    <span className="collapsible-chevron" aria-hidden="true" data-testid="timeline-chevron">▸</span>
                    Camera &amp; Transition Timeline
                  </span>
                  <span style={{ fontSize: "12px", color: "var(--text-muted)" }} data-testid="video-events-count">
                    {/* Step 5: never "0 events" for a stage that did not run. */}
                    {eventsNotAnalysed
                      ? "Not analysed"
                      : `Show ${reportData.videoEvents ? reportData.videoEvents.length : 0} events`}
                  </span>
                </summary>
                <div style={{ marginTop: "14px" }}>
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
              </details>
            </div>

            {/* Run details (P3.3 B2, A8): separate collapsed card below the timeline */}
            {reportData.runAudit && (
              <div className="glass-panel" data-testid="run-details-card" style={{ padding: "20px 24px" }}>
                <details data-testid="run-details-details" className="collapsible-card-details">
                  <summary style={{ cursor: "pointer", fontSize: "14px", fontWeight: "700", color: "#fff", display: "flex", alignItems: "center", gap: "8px", listStyle: "none" }}>
                    <span className="collapsible-chevron" aria-hidden="true">▸</span>
                    Run details
                  </summary>
                  <div style={{ marginTop: "12px", fontSize: "11px", color: "var(--text-muted)" }}>
                    <div>
                      started {formatRunTime(reportData.runAudit.startedAt)}
                      {" · "}finished {formatRunTime(reportData.runAudit.finishedAt)}
                      {formatRunElapsed(reportData.runAudit.startedAt, reportData.runAudit.finishedAt) && (
                        <>{" · "}took {formatRunElapsed(reportData.runAudit.startedAt, reportData.runAudit.finishedAt)}</>
                      )}
                      {" · "}git {reportData.runAudit.git || "unavailable"}
                    </div>
                    <div style={{ marginTop: "8px", display: "flex", flexDirection: "column", gap: "4px" }}>
                      {reportData.runAudit.stages.map(row => {
                        const noPrompt = row.modelLabel === "no model" || row.modelLabel === "not run";
                        return (
                        <div key={row.stage} style={{
                          display: "grid",
                          gridTemplateColumns: "minmax(8.5em, 1.1fr) minmax(0, 1.6fr) minmax(0, 0.8fr) minmax(0, 0.7fr) minmax(0, 0.8fr)",
                          columnGap: "10px", padding: "3px 0", minWidth: 0, overflowWrap: "break-word",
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
                          <span data-testid={`run-detail-prompt-${row.stage}`}>
                            {noPrompt ? "-" : row.promptVersion === "unknown" ? "prompt not recorded" : `prompt ${row.promptVersion}`}
                          </span>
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
                        );
                      })}
                    </div>
                  </div>
                </details>
              </div>
            )}
            </div>

            {/* Prediction Panel */}
            <ReportForecastCard
              predictions={platformPredictions}
              selectedPlatform={selectedForecastPlatform}
              onSelectPlatform={setSelectedForecastPlatform}
              prediction={activePrediction}
              forecastState={forecastState}
              isLocked={isLocked}
              classificationMissing={classificationMissing}
              forecastLocked={forecastLocked}
              forecastLockedReason={forecastLockedReason}
              narrativeSlot={activePrediction?.narrative && (
                <div
                  data-testid="forecast-narrative"
                  style={{
                    marginTop: "16px", padding: "10px", borderRadius: "8px",
                    background: "rgba(255,255,255,0.03)", fontSize: "12px",
                    color: "var(--text-secondary)", lineHeight: 1.5,
                  }}
                  dangerouslySetInnerHTML={{
                    __html: renderNarrativeMarkdown(activePrediction.narrative),
                  }}
                />
              )}
              onOpenDiagnostics={() => setShowDiagnosticModal(true)}
            />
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

          {/* Single multi-select Video & Post Performance Linking Panel */}
          {!isLocked && hasAnyForecastForLinking && (
            <div style={{ marginTop: "24px" }}>
              <PostLinkingPanel
                key={reportData.jobId}
                jobId={reportData.jobId}
                predictions={platformPredictions}
              />
            </div>
          )}

          {/* How this forecast is calculated modal */}
          <DiagnosticBreakdownModal
            isOpen={showDiagnosticModal}
            onClose={() => setShowDiagnosticModal(false)}
            prediction={activePrediction}
            platform={selectedForecastPlatform}
          />
        </>
      )}
    </div>
  );
}
