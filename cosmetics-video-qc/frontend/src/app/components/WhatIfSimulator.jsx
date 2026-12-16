"use client";

import { useState, useEffect, useRef } from "react";
import {
  Sparkles,
  Sliders,
  TrendingUp,
  TrendingDown,
  User,
  Clock,
  Layers,
  Video,
  Check,
  Bookmark,
  RefreshCw,
  Info,
  Calendar,
  Zap,
} from "lucide-react";
import {
  BUILTIN_PRESENTER_OPTIONS,
  deriveDefaultPresenter,
  isSmallSample,
  NO_FORMAT_DATA_LABEL,
  NOT_ENOUGH_DATA_LABEL,
  SMALL_SAMPLE_LABEL,
} from "@/lib/whatIfEngine";
import { evaluateEstimateStrength } from "@/lib/forecastStrength";
import { BRAND } from "@/lib/brand";
import { formatUtcBucketToSriLanka } from "@/lib/timingBucket";
import { formatUsedPoolTier } from "../analyzer/analyzerHelpers";

const FORMAT_PLAIN_LABELS = {
  product: "Product showcase",
  educational: "Educational",
  testimonial: "Testimonial",
  trend: "Trend",
};

function formatContentTypeLabel(rawId, contentTypes = []) {
  const id = String(rawId || "").trim().toLowerCase();
  const match = (contentTypes || []).find((c) => String(c.id || "").toLowerCase() === id);
  if (match?.label) return match.label;
  if (FORMAT_PLAIN_LABELS[id]) return FORMAT_PLAIN_LABELS[id];
  return id.replace(/[_-]+/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export default function WhatIfSimulator({
  mode = "video_linked",
  jobId = null,
  videoId = null,
  baseContext = null,
  genericBaseline = false,
  onScenarioSaved = null,
}) {
  const [activeMode, setActiveMode] = useState(mode);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveSuccessId, setSaveSuccessId] = useState(null);

  // Metadata options from API
  const [options, setOptions] = useState({
    platforms: [
      { id: "tiktok", label: "TikTok" },
      { id: "instagram", label: "Instagram Reels" },
      { id: "youtube", label: "YouTube Shorts" },
      { id: "facebook", label: "Facebook Reels" },
    ],
    contentTypes: [
      { id: "product", label: "Product showcase" },
    ],
    formatNote: null,
    // Another company's list arrives with the options request.
    productCategories: BRAND.isDefault ? [
      { id: "skincare", label: "Skincare" },
      { id: "haircare", label: "Haircare" },
      { id: "makeup", label: "Makeup" },
      { id: "fragrance", label: "Fragrance" },
      { id: "bodycare", label: "Bodycare" },
    ] : [{ id: "general", label: "General" }],
    talentOptions: BUILTIN_PRESENTER_OPTIONS,
    timingWindows: [],
  });

  // Current Lever States
  const initialPresenter = deriveDefaultPresenter(baseContext, BUILTIN_PRESENTER_OPTIONS);
  const [platform, setPlatform] = useState(baseContext?.platform || "instagram");
  const [contentType, setContentType] = useState(baseContext?.contentType || "product");
  const [productCategory, setProductCategory] = useState(baseContext?.productCategory || (BRAND.isDefault ? "skincare" : "general"));
  const [selectedTalentId, setSelectedTalentId] = useState(initialPresenter.id);
  const [unmatchedPresenterNote, setUnmatchedPresenterNote] = useState(null);
  const [optionsLoaded, setOptionsLoaded] = useState(false);
  const userSelectedTalentRef = useRef(false);
  const [noveltyRisk, setNoveltyRisk] = useState(baseContext?.noveltyRisk || "LOW");

  // Simulation output
  const [simulationData, setSimulationData] = useState(null);

  // Fetch options
  useEffect(() => {
    let active = true;
    async function loadOptions() {
      try {
        const res = await fetch(`/api/what-if?platform=${platform}&contentType=${contentType}&productCategory=${productCategory}`);
        const data = await res.json();
        if (!active) return;
        if (data.success) {
          const loadedTalentOptions = Array.isArray(data.talentOptions) && data.talentOptions.length > 0
            ? data.talentOptions
            : BUILTIN_PRESENTER_OPTIONS;
          const loadedContentTypes = Array.isArray(data.contentTypes) && data.contentTypes.length > 0
            ? data.contentTypes
            : [{ id: "product", label: "Product showcase" }];
          setOptions((prev) => ({
            ...prev,
            talentOptions: loadedTalentOptions,
            timingWindows: data.timingWindows || [],
            contentTypes: loadedContentTypes,
            formatNote: data.formatNote || null,
            productCategories: !BRAND.isDefault && data.productCategories?.length
              ? data.productCategories
              : prev.productCategories,
          }));
          if (!BRAND.isDefault && data.productCategories?.length
            && !data.productCategories.some((cat) => cat.id === productCategory)) {
            setProductCategory(data.productCategories[0].id);
          }
          if (!loadedContentTypes.some((ct) => ct.id === contentType)) {
            setContentType(loadedContentTypes[0].id);
          }
          if (!userSelectedTalentRef.current) {
            const derived = deriveDefaultPresenter(baseContext, loadedTalentOptions);
            setSelectedTalentId(derived.id);
            if (derived.unmatched) {
              setUnmatchedPresenterNote(
                derived.unmatchedLabel
                  ? `Presenter "${derived.unmatchedLabel}" was not found; defaulted to New / Unvetted Presenter.`
                  : "Presenter could not be matched; defaulted to New / Unvetted Presenter.",
              );
            } else {
              setUnmatchedPresenterNote(null);
            }
          }
        }
      } catch (err) {
        console.error("Failed to load what-if options:", err);
      } finally {
        if (active) setOptionsLoaded(true);
      }
    }
    loadOptions();
    return () => { active = false; };
  }, [platform, contentType, productCategory, baseContext]);

  // Run simulation whenever levers change
  useEffect(() => {
    if (!optionsLoaded) return undefined;
    async function evaluateSimulation() {
      setLoading(true);
      try {
        const payload = {
          mode: activeMode,
          jobId,
          videoId,
          platform,
          contentType,
          productCategory,
          presenterSignature: { id: selectedTalentId },
          noveltyRisk,
          noveltyScore: noveltyRisk === "LOW" ? 90.0 : (noveltyRisk === "MODERATE" ? 50.0 : 25.0),
        };

        const res = await fetch("/api/what-if", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (data.success) {
          setSimulationData(data);
        }
      } catch (err) {
        console.error("Failed to run what-if simulation:", err);
      } finally {
        setLoading(false);
      }
    }

    const timer = setTimeout(evaluateSimulation, 250);
    return () => clearTimeout(timer);
  }, [optionsLoaded, activeMode, jobId, videoId, platform, contentType, productCategory, selectedTalentId, noveltyRisk]);

  const handleSaveScenario = async (scenario) => {
    setSaving(true);
    try {
      const payload = {
        mode: activeMode,
        jobId,
        videoId,
        platform,
        contentType,
        productCategory,
        presenterSignature: { id: selectedTalentId },
        noveltyRisk,
        noveltyScore: noveltyRisk === "LOW" ? 90.0 : 50.0,
        saveScenario: true,
        scenarioToSave: scenario,
      };

      const res = await fetch("/api/what-if", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (data.success && data.savedRunId) {
        setSaveSuccessId(data.savedRunId);
        if (onScenarioSaved) onScenarioSaved(data.savedRunId);
        setTimeout(() => setSaveSuccessId(null), 3000);
      }
    } catch (err) {
      console.error("Failed to save scenario:", err);
    } finally {
      setSaving(false);
    }
  };

  const baseline = simulationData?.baseline;
  const presenterApplied = simulationData?.presenter_applied || null;
  const allScenarios = simulationData?.scenarios || [];
  const skippedFormats = allScenarios.filter((sc) => sc.scenario_type === "format" && sc.data_status !== "ok");
  const scenarios = allScenarios.filter((sc) => !(sc.scenario_type === "format" && sc.data_status !== "ok"));
  const assumptions = simulationData?.assumptions || [];
  const baselineOk = baseline?.dataStatus === "ok";
  const baselineStrength = baseline && baselineOk
    ? evaluateEstimateStrength({
        selectedPool: baseline.selectedPool || (baseline.ownPoolSize >= (baseline.minSample || 10) ? "own" : "competitor"),
        selectedPoolSize: baseline.selectedPoolSize,
        ownMatchTier: baseline.ownMatchTier,
        competitorMatchTier: baseline.competitorMatchTier,
      })
    : null;
  const smallSample = baseline
    ? isSmallSample({
        ownMatchTier: baseline.ownMatchTier,
        competitorMatchTier: baseline.competitorMatchTier,
        ownPoolSize: baseline.ownPoolSize,
        competitorPoolSize: baseline.competitorPoolSize,
        selectedPoolSize: baseline.selectedPoolSize,
      })
    : false;
  const bestTimingLabel = options.timingWindows.length > 0
    ? (options.timingWindows[0].bucket_sri_lanka || formatUtcBucketToSriLanka(options.timingWindows[0].bucket) || options.timingWindows[0].bucket)
    : null;

  return (
    <div data-testid="what-if-container" className="what-if-container glass-panel" style={{ padding: "24px", marginTop: "24px" }}>
      {/* Header & Mode Switcher */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "20px", flexWrap: "wrap", gap: "12px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <div style={{ padding: "8px", borderRadius: "10px", background: "rgba(var(--accent-rgb), 0.15)", color: "var(--accent-pink)" }}>
            <Sparkles size={20} />
          </div>
          <div>
            <h3 style={{ fontSize: "17px", fontWeight: "800", letterSpacing: "-0.3px" }}>
              What-If Counterfactual Simulator
            </h3>
            <p style={{ fontSize: "12px", color: "var(--text-secondary)" }}>
              Simulate creative, talent, timing, and platform shifts against historical performance distributions.
            </p>
          </div>
        </div>

        {mode !== "video_linked" && (
          <div style={{ display: "flex", gap: "6px", background: "rgba(0,0,0,0.3)", padding: "4px", borderRadius: "10px", border: "1px solid var(--border-subtle)" }}>
            <span style={{ padding: "6px 14px", borderRadius: "8px", fontSize: "12px", fontWeight: "700", background: "var(--accent-pink)", color: "#fff" }}>
              Pre-Production Planner
            </span>
          </div>
        )}
      </div>

      {/* Control Levers Grid */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))", gap: "16px", padding: "18px", background: "rgba(0,0,0,0.25)", borderRadius: "12px", border: "1px solid var(--border-subtle)", marginBottom: "24px" }}>
        {/* Platform Selector */}
        <div>
          <label style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", display: "flex", alignItems: "center", gap: "6px", marginBottom: "6px" }}>
            <Layers size={13} /> TARGET PLATFORM
          </label>
          <select
            value={platform}
            onChange={(e) => setPlatform(e.target.value)}
            style={{ width: "100%", padding: "8px 12px", borderRadius: "8px", background: "var(--bg-card)", border: "1px solid var(--border-subtle)", color: "#fff", fontSize: "13px", fontWeight: "600", outline: "none" }}
          >
            {options.platforms.map((p) => (
              <option key={p.id} value={p.id}>{p.label}</option>
            ))}
          </select>
        </div>

        {/* Content Type Selector */}
        <div>
          <label style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", display: "flex", alignItems: "center", gap: "6px", marginBottom: "6px" }}>
            <Video size={13} /> FORMAT / STYLE
          </label>
          <select
            data-testid="whatif-format-select"
            value={contentType}
            onChange={(e) => setContentType(e.target.value)}
            style={{ width: "100%", padding: "8px 12px", borderRadius: "8px", background: "var(--bg-card)", border: "1px solid var(--border-subtle)", color: "#fff", fontSize: "13px", fontWeight: "600", outline: "none" }}
          >
            {options.contentTypes.map((c) => (
              <option key={c.id} value={c.id}>{c.label}</option>
            ))}
          </select>
          {options.formatNote && (
            <p data-testid="whatif-format-note" style={{ marginTop: "6px", fontSize: "11px", color: "var(--text-muted)", lineHeight: 1.4 }}>
              {options.formatNote}
            </p>
          )}
        </div>

        {/* Product Category */}
        <div>
          <label style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", display: "flex", alignItems: "center", gap: "6px", marginBottom: "6px" }}>
            <Sliders size={13} /> CATEGORY
          </label>
          <select
            value={productCategory}
            onChange={(e) => setProductCategory(e.target.value)}
            style={{ width: "100%", padding: "8px 12px", borderRadius: "8px", background: "var(--bg-card)", border: "1px solid var(--border-subtle)", color: "#fff", fontSize: "13px", fontWeight: "600", outline: "none" }}
          >
            {options.productCategories.map((cat) => (
              <option key={cat.id} value={cat.id}>{cat.label}</option>
            ))}
          </select>
        </div>

        {/* Presenter Talent Selector */}
        <div>
          <label style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", display: "flex", alignItems: "center", gap: "6px", marginBottom: "6px" }}>
            <User size={13} /> PRESENTER TALENT
          </label>
          <select
            data-testid="presenter-talent-select"
            value={selectedTalentId}
            onChange={(e) => {
              userSelectedTalentRef.current = true;
              setUnmatchedPresenterNote(null);
              setSelectedTalentId(e.target.value);
            }}
            style={{ width: "100%", padding: "8px 12px", borderRadius: "8px", background: "var(--bg-card)", border: "1px solid var(--border-subtle)", color: "#fff", fontSize: "13px", fontWeight: "600", outline: "none" }}
          >
            {options.talentOptions.map((t) => (
              <option key={t.id} value={t.id}>{t.label}</option>
            ))}
          </select>
          {presenterApplied && (
            <p
              data-testid="presenter-applied"
              style={{ marginTop: "6px", fontSize: "11px", color: "var(--text-secondary)" }}
            >
              Applied: {presenterApplied.label} (×{Number(presenterApplied.multiplier).toFixed(2)})
            </p>
          )}
          {unmatchedPresenterNote && (
            <p
              data-testid="presenter-unmatched-note"
              style={{ marginTop: "4px", fontSize: "11px", color: "#fcd34d", lineHeight: 1.4 }}
            >
              {unmatchedPresenterNote}
            </p>
          )}
        </div>

        {/* Creative Hook & Novelty */}
        <div>
          <label style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", display: "flex", alignItems: "center", gap: "6px", marginBottom: "6px" }}>
            <Zap size={13} /> CREATIVE HOOK
          </label>
          <div style={{ display: "flex", gap: "6px" }}>
            <button
              type="button"
              onClick={() => setNoveltyRisk("LOW")}
              style={{
                flex: 1,
                padding: "8px 4px",
                borderRadius: "8px",
                fontSize: "11px",
                fontWeight: "700",
                border: "1px solid var(--border-subtle)",
                cursor: "pointer",
                background: noveltyRisk === "LOW" ? "rgba(16, 185, 129, 0.2)" : "rgba(0,0,0,0.2)",
                color: noveltyRisk === "LOW" ? "var(--pass)" : "var(--text-secondary)",
              }}
            >
              Fresh (90+)
            </button>
            <button
              type="button"
              onClick={() => setNoveltyRisk("MODERATE")}
              style={{
                flex: 1,
                padding: "8px 4px",
                borderRadius: "8px",
                fontSize: "11px",
                fontWeight: "700",
                border: "1px solid var(--border-subtle)",
                cursor: "pointer",
                background: noveltyRisk === "MODERATE" ? "rgba(245, 158, 11, 0.2)" : "rgba(0,0,0,0.2)",
                color: noveltyRisk === "MODERATE" ? "var(--recommended)" : "var(--text-secondary)",
              }}
            >
              Overlap
            </button>
            <button
              type="button"
              onClick={() => setNoveltyRisk("HIGH")}
              style={{
                flex: 1,
                padding: "8px 4px",
                borderRadius: "8px",
                fontSize: "11px",
                fontWeight: "700",
                border: "1px solid var(--border-subtle)",
                cursor: "pointer",
                background: noveltyRisk === "HIGH" ? "rgba(239, 68, 68, 0.2)" : "rgba(0,0,0,0.2)",
                color: noveltyRisk === "HIGH" ? "var(--must-fix)" : "var(--text-secondary)",
              }}
            >
              Repetitive
            </button>
          </div>
        </div>

        {/* Timing Window: measured buckets only, no hard-coded uplift. */}
        <div>
          <label style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", display: "flex", alignItems: "center", gap: "6px", marginBottom: "6px" }}>
            <Clock size={13} /> PUBLISHING TIME
          </label>
          <p
            data-testid="timing-data-note"
            style={{ margin: 0, padding: "9px 10px", borderRadius: "8px", background: "rgba(0,0,0,0.2)", border: "1px solid var(--border-subtle)", fontSize: "11px", color: "var(--text-secondary)", lineHeight: 1.45 }}
          >
            Timing uses the strongest real day/hour bucket with at least 5 posts.
            {bestTimingLabel
              ? ` Best real bucket: ${bestTimingLabel} (${options.timingWindows[0].sample_size} posts).`
              : " No bucket has enough real posts for this platform and format."}
          </p>
        </div>
      </div>

      {/* Baseline Overview Strip */}
      {baseline && baselineOk && (
        <div data-testid="baseline-range" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "16px 20px", background: "rgba(var(--accent-rgb), 0.06)", borderRadius: "10px", border: "1px solid rgba(var(--accent-rgb), 0.2)", marginBottom: "20px", flexWrap: "wrap", gap: "12px" }}>
          <div>
            <span style={{ fontSize: "11px", fontWeight: "800", color: "var(--accent-pink)", letterSpacing: "0.5px" }}>
              {genericBaseline ? "GENERIC BASELINE" : "CURRENT BASELINE FORECAST"} ({baseline.platform.toUpperCase()})
            </span>
            {genericBaseline && (
              <span
                data-testid="generic-baseline"
                style={{
                  marginLeft: "8px", padding: "2px 7px", borderRadius: "5px",
                  background: "rgba(245, 158, 11, 0.14)", border: "1px solid rgba(245, 158, 11, 0.35)",
                  color: "#fcd34d", fontSize: "10px", fontWeight: "700",
                }}
              >
                Generic baseline
              </span>
            )}
            {smallSample && (
              <span
                data-testid="small-sample-label"
                title={`Selected real pool has ${baseline.selectedPoolSize} posts; the minimum is ${baseline.minSample}.`}
                style={{
                  marginLeft: "8px", padding: "2px 7px", borderRadius: "5px",
                  background: "rgba(245, 158, 11, 0.14)", border: "1px solid rgba(245, 158, 11, 0.35)",
                  color: "#fcd34d", fontSize: "10px", fontWeight: "700",
                }}
              >
                {SMALL_SAMPLE_LABEL}
              </span>
            )}
            <div style={{ display: "flex", alignItems: "baseline", gap: "10px", marginTop: "4px" }}>
              <span style={{ fontSize: "24px", fontWeight: "800", color: "#fff" }}>
                {Number(baseline.p25 || 0).toLocaleString()} – {Number(baseline.p75 || 0).toLocaleString()}
              </span>
              <span style={{ fontSize: "13px", color: "var(--text-secondary)" }}>
                Median ~{Number(baseline.p50 || 0).toLocaleString()} views
              </span>
            </div>
            <p style={{ marginTop: "4px", fontSize: "11px", color: "var(--text-muted)" }}>
              {baseline.sampleLabel}
            </p>
          </div>

          <div style={{ display: "flex", gap: "16px", alignItems: "center" }}>
            <div style={{ textAlign: "right" }}>
              <span style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "700" }}>ESTIMATE STRENGTH</span>
              <p data-testid="whatif-estimate-strength" style={{ fontSize: "14px", fontWeight: "800", color: "#fff" }}>
                {baselineStrength ? baselineStrength.level : "--"}
              </p>
              {baselineStrength?.reason && (
                <p style={{ fontSize: "10px", color: "var(--text-secondary)", marginTop: "2px" }}>
                  {baselineStrength.reason}
                </p>
              )}
            </div>
            <div style={{ textAlign: "right", borderLeft: "1px solid var(--border-subtle)", paddingLeft: "16px" }}>
              <span style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "700" }}>COMPARISON GROUP</span>
              <p data-testid="whatif-pool-tier" style={{ fontSize: "12px", fontWeight: "700", color: "var(--brand)" }}>
                {formatUsedPoolTier(baseline)}
              </p>
            </div>
          </div>
        </div>
      )}

      {baseline && !baselineOk && (
        <div
          data-testid="baseline-not-enough"
          style={{ padding: "18px 20px", background: "rgba(245, 158, 11, 0.07)", borderRadius: "10px", border: "1px solid rgba(245, 158, 11, 0.35)", marginBottom: "20px" }}
        >
          <span style={{ fontSize: "11px", fontWeight: "800", color: "#fcd34d", letterSpacing: "0.5px" }}>
            BASELINE
          </span>
          <h4 style={{ fontSize: "16px", fontWeight: "800", color: "#fff", marginTop: "4px" }}>
            {NOT_ENOUGH_DATA_LABEL}
          </h4>
          <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "6px", lineHeight: 1.5 }}>
            {baseline.reason}
          </p>
          <p style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "4px" }}>
            No range and no percentage are shown. This simulator never uses a built-in fallback pool.
          </p>
        </div>
      )}

      {/* Counterfactual Scenarios Grid */}
      <div>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px" }}>
          <h4 style={{ fontSize: "14px", fontWeight: "800", color: "var(--text-secondary)", letterSpacing: "0.5px" }}>
            COUNTERFACTUAL ALTERNATIVE OUTCOMES ({scenarios.length})
          </h4>
          {loading && (
            <span style={{ fontSize: "12px", color: "var(--accent-pink)", display: "flex", alignItems: "center", gap: "6px" }}>
              <RefreshCw size={12} className="spin" /> Recalculating...
            </span>
          )}
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: "16px" }}>
          {scenarios.map((sc, i) => {
            const ok = sc.data_status === "ok";
            if (!ok) {
              const isFormat = sc.scenario_type === "format";
              return (
                <div
                  key={i}
                  data-testid={`scenario-${sc.scenario_type}-not-enough`}
                  style={{
                    padding: "18px", borderRadius: "12px", background: "rgba(245, 158, 11, 0.06)",
                    border: "1px solid rgba(245, 158, 11, 0.3)", display: "flex", flexDirection: "column", gap: "10px",
                  }}
                >
                  <div>
                    <span style={{ fontSize: "10px", fontWeight: "800", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px" }}>
                      {sc.scenario_type} SHIFT
                    </span>
                    <h5 style={{ fontSize: "14px", fontWeight: "800", color: "#fff", marginTop: "2px" }}>
                      {sc.scenario_name}
                    </h5>
                    <p style={{ display: "inline-block", marginTop: "8px", padding: "3px 8px", borderRadius: "6px", background: "rgba(245, 158, 11, 0.14)", color: "#fcd34d", fontSize: "11px", fontWeight: "800" }}>
                      {isFormat ? NO_FORMAT_DATA_LABEL : NOT_ENOUGH_DATA_LABEL}
                    </p>
                    <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "8px", lineHeight: 1.5 }}>
                      {sc.reason}
                    </p>
                    <p style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "4px" }}>
                      No range and no percentage are shown.
                    </p>
                  </div>
                </div>
              );
            }

            if (sc.scenario_type === "platform") {
              const baseRange = sc.baseline_range || { p25: baseline?.p25, p50: baseline?.p50, p75: baseline?.p75 };
              const targetRange = sc.target_range;
              return (
                <div
                  key={i}
                  data-testid="scenario-platform-ok"
                  style={{
                    padding: "18px", borderRadius: "12px", background: "rgba(0, 0, 0, 0.35)",
                    border: "1px solid var(--border-subtle)", display: "flex", flexDirection: "column", gap: "14px",
                  }}
                >
                  <div>
                    <span style={{ fontSize: "10px", fontWeight: "800", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px" }}>
                      PLATFORM SHIFT
                    </span>
                    <h5 style={{ fontSize: "14px", fontWeight: "800", color: "#fff", marginTop: "2px" }}>
                      {sc.scenario_name}
                    </h5>
                    <p style={{ display: "inline-block", marginTop: "8px", padding: "3px 8px", borderRadius: "6px", background: "rgba(59, 130, 246, 0.14)", color: "#93c5fd", fontSize: "10px", fontWeight: "800" }}>
                      {sc.comparison_label}
                    </p>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "10px", marginTop: "10px" }}>
                      <div style={{ padding: "9px", borderRadius: "8px", background: "rgba(255,255,255,0.03)" }}>
                        <span style={{ fontSize: "10px", color: "var(--text-muted)", fontWeight: "700" }}>CURRENT PLATFORM</span>
                        <p style={{ fontSize: "15px", fontWeight: "800", color: "#fff", marginTop: "2px" }}>
                          {Number(baseRange.p25).toLocaleString()} – {Number(baseRange.p75).toLocaleString()}
                        </p>
                        <p style={{ fontSize: "11px", color: "var(--text-secondary)" }}>median {Number(baseRange.p50).toLocaleString()}</p>
                      </div>
                      <div style={{ padding: "9px", borderRadius: "8px", background: "rgba(255,255,255,0.03)" }}>
                        <span style={{ fontSize: "10px", color: "var(--text-muted)", fontWeight: "700" }}>TARGET PLATFORM</span>
                        <p style={{ fontSize: "15px", fontWeight: "800", color: "#fff", marginTop: "2px" }}>
                          {Number(targetRange?.p25).toLocaleString()} – {Number(targetRange?.p75).toLocaleString()}
                        </p>
                        <p style={{ fontSize: "11px", color: "var(--text-secondary)" }}>median {Number(targetRange?.p50).toLocaleString()}</p>
                      </div>
                    </div>
                    <p data-testid="platform-shift-note" style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "10px", lineHeight: 1.5 }}>
                      {sc.narrative || "Both ranges include the same adjustments, so they are directly comparable."}
                    </p>
                    <p style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "4px" }}>
                      Real pool: {sc.target_pool_size} target posts.
                    </p>
                  </div>
                  <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: "12px", display: "flex", justifyContent: "flex-end" }}>
                    <button
                      onClick={() => handleSaveScenario(sc)}
                      disabled={saving}
                      data-testid="save-platform-scenario"
                      style={{
                        display: "flex", alignItems: "center", gap: "6px", padding: "6px 14px", borderRadius: "8px",
                        fontSize: "11px", fontWeight: "700", background: "rgba(255,255,255,0.06)",
                        border: "1px solid var(--border-subtle)", color: "#fff", cursor: saving ? "not-allowed" : "pointer",
                      }}
                    >
                      <Bookmark size={12} /> Save Scenario
                    </button>
                  </div>
                </div>
              );
            }

            const isPositive = Number(sc.delta_p50_pct) >= 0;
            const maxRange = Math.max(baseline?.p75 || 100000, sc.p75_views || 100000) * 1.15;
            const p25Pct = (sc.p25_views / maxRange) * 100;
            const p50Pct = (sc.p50_views / maxRange) * 100;
            const p75Pct = (sc.p75_views / maxRange) * 100;

            return (
              <div
                key={i}
                data-testid={`scenario-${sc.scenario_type}-ok`}
                style={{
                  padding: "18px",
                  borderRadius: "12px",
                  background: "rgba(0, 0, 0, 0.35)",
                  border: "1px solid var(--border-subtle)",
                  display: "flex",
                  flexDirection: "column",
                  justifyContent: "space-between",
                  gap: "14px",
                  transition: "all var(--duration-fast) var(--ease-out)",
                }}
              >
                <div>
                  {/* Scenario Title & Delta Pill */}
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "8px", marginBottom: "8px" }}>
                    <div>
                      <span style={{ fontSize: "10px", fontWeight: "800", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px" }}>
                        {sc.scenario_type} SHIFT
                      </span>
                      <h5 style={{ fontSize: "14px", fontWeight: "800", color: "#fff", marginTop: "2px" }}>
                        {sc.scenario_name}
                      </h5>
                    </div>

                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: "4px",
                        padding: "4px 8px",
                        borderRadius: "8px",
                        background: isPositive ? "rgba(16, 185, 129, 0.15)" : "rgba(239, 68, 68, 0.15)",
                        border: isPositive ? "1px solid rgba(16, 185, 129, 0.3)" : "1px solid rgba(239, 68, 68, 0.3)",
                        color: isPositive ? "var(--pass)" : "var(--must-fix)",
                        fontSize: "12px",
                        fontWeight: "800",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {isPositive ? <TrendingUp size={13} /> : <TrendingDown size={13} />}
                      <span>{isPositive ? "+" : ""}{sc.delta_p50_pct}%</span>
                    </div>
                  </div>

                  {/* Views Range */}
                  <div style={{ margin: "10px 0" }}>
                    <p style={{ fontSize: "20px", fontWeight: "800", color: "#fff" }}>
                      {Number(sc.p25_views || 0).toLocaleString()} – {Number(sc.p75_views || 0).toLocaleString()}
                    </p>
                    <p style={{ fontSize: "12px", color: "var(--text-secondary)", marginTop: "2px" }}>
                      Median ~{Number(sc.p50_views || 0).toLocaleString()} views ({isPositive ? "+" : ""}{Number(sc.delta_p50_views || 0).toLocaleString()})
                    </p>
                  </div>

                  {/* Range Spread Visualizer Bar */}
                  <div style={{ margin: "14px 0 10px 0" }}>
                    <div style={{ position: "relative", height: "8px", background: "rgba(255, 255, 255, 0.06)", borderRadius: "4px", overflow: "hidden" }}>
                      {/* Spread Bar */}
                      <div
                        style={{
                          position: "absolute",
                          left: `${p25Pct}%`,
                          width: `${Math.max(4, p75Pct - p25Pct)}%`,
                          height: "100%",
                          background: isPositive ? "linear-gradient(90deg, #10b981, #06b6d4)" : "linear-gradient(90deg, #ef4444, #f59e0b)",
                          borderRadius: "4px",
                          opacity: 0.85,
                        }}
                      />
                    </div>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: "10px", color: "var(--text-muted)", marginTop: "4px", fontFamily: "var(--font-mono)" }}>
                      <span>p25: {Number(sc.p25_views).toLocaleString()}</span>
                      <span style={{ fontWeight: "700", color: "#fff" }}>p50: {Number(sc.p50_views).toLocaleString()}</span>
                      <span>p75: {Number(sc.p75_views).toLocaleString()}</span>
                    </div>
                  </div>

                  {/* Narrative summary */}
                  <p style={{ fontSize: "10px", color: "var(--text-muted)", marginTop: "6px" }}>
                    {sc.scenario_type === "timing"
                      ? `Real bucket sample: ${sc.sample_size} posts.`
                      : `Real format pool: ${sc.target_pool_size} posts.`}
                  </p>
                  <p style={{ fontSize: "12px", color: "var(--text-secondary)", lineHeight: 1.45, marginTop: "8px" }}>
                    {sc.narrative}
                  </p>
                </div>

                {/* Save Scenario Action */}
                <div style={{ borderTop: "1px solid var(--border-subtle)", paddingTop: "12px", display: "flex", justifyContent: "flex-end" }}>
                  <button
                    onClick={() => handleSaveScenario(sc)}
                    disabled={saving}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "6px",
                      padding: "6px 14px",
                      borderRadius: "8px",
                      fontSize: "11px",
                      fontWeight: "700",
                      background: saveSuccessId === sc.scenario_name ? "rgba(16, 185, 129, 0.2)" : "rgba(255,255,255,0.06)",
                      border: saveSuccessId === sc.scenario_name ? "1px solid var(--pass)" : "1px solid var(--border-subtle)",
                      color: saveSuccessId === sc.scenario_name ? "var(--pass)" : "#fff",
                      cursor: "pointer",
                      transition: "all var(--duration-fast) var(--ease-out)",
                    }}
                  >
                    {saveSuccessId === sc.scenario_name ? (
                      <>
                        <Check size={12} /> Saved to Audit Log
                      </>
                    ) : (
                      <>
                        <Bookmark size={12} /> Save Scenario
                      </>
                    )}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
        {skippedFormats.length > 0 && (
          <p
            data-testid="whatif-skipped-formats"
            style={{ marginTop: "14px", fontSize: "12px", color: "var(--text-muted)", lineHeight: 1.5 }}
          >
            Not enough real posts to compare:{" "}
            {skippedFormats.map((sc) => formatContentTypeLabel(sc.new_val, options.contentTypes)).join(", ")}.
          </p>
        )}
      </div>

      <details
        data-testid="assumptions-group"
        style={{ marginTop: "20px", padding: "14px 16px", borderRadius: "10px", background: "rgba(255,255,255,0.03)", border: "1px solid var(--border-subtle)" }}
      >
        <summary style={{ cursor: "pointer", fontSize: "13px", fontWeight: "800", color: "var(--text-secondary)" }}>
          Assumptions (not measured) ({assumptions.length}) — rule-of-thumb multipliers only, not forecasts
        </summary>
        <p style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "8px" }}>
          These are exact multipliers only. They are not forecasts, have no measured elasticity, and are not mixed into the outcome cards above.
        </p>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "10px", marginTop: "12px" }}>
          {assumptions.map((assumption, index) => (
            <div
              key={`${assumption.name}-${index}`}
              data-testid="assumption-card"
              style={{ padding: "12px", borderRadius: "8px", background: "rgba(0,0,0,0.28)", border: "1px solid var(--border-subtle)" }}
            >
              <h5 style={{ fontSize: "12px", fontWeight: "800", color: "#fff" }}>{assumption.name}</h5>
              <p style={{ fontSize: "11px", color: "var(--text-secondary)", marginTop: "4px", lineHeight: 1.45 }}>
                {assumption.detail}
              </p>
              <div style={{ display: "flex", gap: "10px", marginTop: "8px", fontFamily: "var(--font-mono)", fontSize: "11px" }}>
                <span style={{ color: "#fcd34d", fontWeight: "700" }}>{assumption.multiplier}</span>
                {assumption.median_multiplier && (
                  <span style={{ color: "var(--text-muted)" }}>median {assumption.median_multiplier}</span>
                )}
              </div>
            </div>
          ))}
        </div>
      </details>
    </div>
  );
}
