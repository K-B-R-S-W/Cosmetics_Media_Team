"use client";

import { useState, useEffect } from "react";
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
import { isSmallSample, SMALL_SAMPLE_LABEL } from "@/lib/whatIfEngine";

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
      { id: "product", label: "Product Review / Showcase" },
      { id: "tutorial", label: "Step-by-Step Tutorial" },
      { id: "ugc_review", label: "UGC Real Testimonial" },
      { id: "transformation", label: "Before & After Transformation" },
      { id: "routine", label: "Daily Routine / GRWM" },
    ],
    productCategories: [
      { id: "skincare", label: "Skincare" },
      { id: "haircare", label: "Haircare" },
      { id: "makeup", label: "Makeup" },
      { id: "fragrance", label: "Fragrance" },
      { id: "bodycare", label: "Bodycare" },
    ],
    talentOptions: [],
    timingWindows: [],
  });

  // Current Lever States
  const [platform, setPlatform] = useState(baseContext?.platform || "instagram");
  const [contentType, setContentType] = useState(baseContext?.contentType || "product");
  const [productCategory, setProductCategory] = useState(baseContext?.productCategory || "skincare");
  const [selectedTalentId, setSelectedTalentId] = useState(baseContext?.presenterClusterId || "talent_alpha");
  const [noveltyRisk, setNoveltyRisk] = useState(baseContext?.noveltyRisk || "LOW");
  const [timingScore, setTimingScore] = useState(baseContext?.timingScore || 1.0);
  const [selectedTimingBucket, setSelectedTimingBucket] = useState("Standard Cadence");

  // Simulation output
  const [simulationData, setSimulationData] = useState(null);

  // Fetch options
  useEffect(() => {
    async function loadOptions() {
      try {
        const res = await fetch(`/api/what-if?platform=${platform}&contentType=${contentType}`);
        const data = await res.json();
        if (data.success) {
          setOptions((prev) => ({
            ...prev,
            talentOptions: data.talentOptions || [],
            timingWindows: data.timingWindows || [],
          }));
        }
      } catch (err) {
        console.error("Failed to load what-if options:", err);
      }
    }
    loadOptions();
  }, [platform, contentType]);

  // Run simulation whenever levers change
  useEffect(() => {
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
          timingScore,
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
  }, [activeMode, jobId, videoId, platform, contentType, productCategory, selectedTalentId, noveltyRisk, timingScore]);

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
        timingScore,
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
  const scenarios = simulationData?.scenarios || [];
  const smallSample = baseline
    ? isSmallSample({
        ownMatchTier: baseline.ownMatchTier,
        competitorMatchTier: baseline.competitorMatchTier,
        ownPoolSize: baseline.ownPoolSize,
        competitorPoolSize: baseline.competitorPoolSize,
      })
    : false;

  return (
    <div className="what-if-container glass-panel" style={{ padding: "24px", marginTop: "24px" }}>
      {/* Header & Mode Switcher */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "20px", flexWrap: "wrap", gap: "12px" }}>
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <div style={{ padding: "8px", borderRadius: "10px", background: "rgba(244, 63, 94, 0.15)", color: "var(--accent-pink)" }}>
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

        {/* Mode Toggle */}
        <div style={{ display: "flex", gap: "6px", background: "rgba(0,0,0,0.3)", padding: "4px", borderRadius: "10px", border: "1px solid var(--border-subtle)" }}>
          {baseContext && (
            <button
              onClick={() => setActiveMode("video_linked")}
              style={{
                padding: "6px 14px",
                borderRadius: "8px",
                fontSize: "12px",
                fontWeight: "700",
                border: "none",
                cursor: "pointer",
                background: activeMode === "video_linked" ? "var(--accent-pink)" : "transparent",
                color: activeMode === "video_linked" ? "#fff" : "var(--text-secondary)",
                transition: "all var(--duration-fast) var(--ease-out)",
              }}
            >
              Video Levers
            </button>
          )}
          <button
            onClick={() => setActiveMode("pre_production")}
            style={{
              padding: "6px 14px",
              borderRadius: "8px",
              fontSize: "12px",
              fontWeight: "700",
              border: "none",
              cursor: "pointer",
              background: activeMode === "pre_production" ? "var(--accent-pink)" : "transparent",
              color: activeMode === "pre_production" ? "#fff" : "var(--text-secondary)",
              transition: "all var(--duration-fast) var(--ease-out)",
            }}
          >
            Pre-Production Planner
          </button>
        </div>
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
            value={contentType}
            onChange={(e) => setContentType(e.target.value)}
            style={{ width: "100%", padding: "8px 12px", borderRadius: "8px", background: "var(--bg-card)", border: "1px solid var(--border-subtle)", color: "#fff", fontSize: "13px", fontWeight: "600", outline: "none" }}
          >
            {options.contentTypes.map((c) => (
              <option key={c.id} value={c.id}>{c.label}</option>
            ))}
          </select>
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
            value={selectedTalentId}
            onChange={(e) => setSelectedTalentId(e.target.value)}
            style={{ width: "100%", padding: "8px 12px", borderRadius: "8px", background: "var(--bg-card)", border: "1px solid var(--border-subtle)", color: "#fff", fontSize: "13px", fontWeight: "600", outline: "none" }}
          >
            {options.talentOptions.map((t) => (
              <option key={t.id} value={t.id}>{t.label}</option>
            ))}
          </select>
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

        {/* Timing Window */}
        <div>
          <label style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", display: "flex", alignItems: "center", gap: "6px", marginBottom: "6px" }}>
            <Clock size={13} /> PUBLISHING TIME
          </label>
          <select
            value={timingScore}
            onChange={(e) => {
              const val = Number(e.target.value);
              setTimingScore(val);
              const found = options.timingWindows.find((w) => w.avg_engagement_rate === val);
              setSelectedTimingBucket(found?.bucket || (val > 1.0 ? "Peak Hour" : "Standard Hour"));
            }}
            style={{ width: "100%", padding: "8px 12px", borderRadius: "8px", background: "var(--bg-card)", border: "1px solid var(--border-subtle)", color: "#fff", fontSize: "13px", fontWeight: "600", outline: "none" }}
          >
            <option value="1.0">Standard Time Slot (Baseline)</option>
            {options.timingWindows.map((tw, idx) => (
              <option key={idx} value="1.15">
                {tw.bucket} {tw.is_industry_baseline ? "(Industry Peak)" : `(${Math.round(tw.avg_engagement_rate * 1000) / 10}% eng)`}
              </option>
            ))}
            <option value="0.92">Off-Peak / Late Night (-8%)</option>
          </select>
        </div>
      </div>

      {/* Baseline Overview Strip */}
      {baseline && (
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "16px 20px", background: "rgba(244, 63, 94, 0.06)", borderRadius: "10px", border: "1px solid rgba(244, 63, 94, 0.2)", marginBottom: "20px", flexWrap: "wrap", gap: "12px" }}>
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
                title="The comparison pool has fewer than 10 own posts or 3 competitor posts, or the retrieval fell back to the built-in pool."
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
          </div>

          <div style={{ display: "flex", gap: "16px", alignItems: "center" }}>
            <div style={{ textAlign: "right" }}>
              <span style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "700" }}>CONFIDENCE</span>
              <p style={{ fontSize: "14px", fontWeight: "800", color: "#fff" }}>{baseline.confidence}%</p>
            </div>
            <div style={{ textAlign: "right", borderLeft: "1px solid var(--border-subtle)", paddingLeft: "16px" }}>
              <span style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "700" }}>RETRIEVAL TIER</span>
              <p style={{ fontSize: "12px", fontWeight: "700", color: "var(--brand)", textTransform: "capitalize" }}>
                {baseline.ownMatchTier?.replace("+", " & ") || "Cascade Tier"}
              </p>
            </div>
          </div>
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
            const isPositive = Number(sc.delta_p50_pct) >= 0;
            const maxRange = Math.max(baseline?.p75 || 100000, sc.p75_views || 100000) * 1.15;
            const p25Pct = (sc.p25_views / maxRange) * 100;
            const p50Pct = (sc.p50_views / maxRange) * 100;
            const p75Pct = (sc.p75_views / maxRange) * 100;

            return (
              <div
                key={i}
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
      </div>
    </div>
  );
}
