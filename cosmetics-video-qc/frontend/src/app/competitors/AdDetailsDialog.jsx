"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Check, ChevronDown, ChevronLeft, ChevronRight, Copy, ExternalLink, X,
} from "lucide-react";
import {
  adCallToAction,
  adPreview,
  adStatTiles,
  adTechnicalRows,
  adWhere,
  decodeLanguage,
  formatAdDate,
  formatDuration,
  googleFootnote,
  googleFormatLabel,
  googleDaysShown,
  googleSourceLabel,
  googleStatusLabel,
  googleTechnicalRows,
  GOOGLE_KEY_FACT_LABELS,
  withoutRawDuplicates,
  isUrlValue,
  platformChips,
  tiktokEngagement,
  tiktokFootnote,
  tiktokLinks,
  tiktokMatchNote,
  tiktokObjectiveIndustry,
  tiktokPerformance,
  tiktokRetention,
  tiktokSourceLabel,
  tiktokStatTiles,
  tiktokStatusLabel,
  tiktokTechnicalRows,
  tiktokWhere,
  truncateUrl,
} from "@/lib/adDetails";
import { useDialogBehaviour } from "./useDialogBehaviour";
import { Card, CopyButton, DIALOG_CSS, Hero, LinkRow, PlatformChip, StatTile, pillStyle } from "./AdDialogParts";

/**
 * The ad Details dialog (P4.2 STEP 4).
 *
 * Redesigned around what a media buyer actually checks: a sticky header with the brand,
 * status and platforms, the poster (never an MP4 in an <img>), four stat tiles, the ad
 * copy with a copy button and Show more, the CTA and landing link, where it runs, a
 * collapsed Technical details section, one muted "not provided for Sri Lanka" line, and a
 * sticky footer with Open in Ad Library, Copy ad id and Previous/Next.
 *
 * The behaviour (Esc, overlay click, Tab trap, focus return, page scroll lock) is the
 * existing useDialogBehaviour hook and is unchanged.
 */
/** The main dialog. `siblings` is the competitor's ad list, for Previous/Next. */
export default function AdDetailsDialog({ ad, onClose, siblings = [], onNavigate, detailsLoading = false, detailsError = null, onRetryDetails }) {
  const { panelRef, onOverlayClick } = useDialogBehaviour(Boolean(ad), onClose);
  const [imageIndex, setImageIndex] = useState(0);
  const [copiedId, setCopiedId] = useState(false);
  const [showAllText, setShowAllText] = useState(false);
  const [technicalOpen, setTechnicalOpen] = useState(false);
  const copyTimer = useRef(null);

  const index = ad ? siblings.findIndex((item) => item.id === ad.id) : -1;
  const previousAd = index > 0 ? siblings[index - 1] : null;
  const nextAd = index >= 0 && index < siblings.length - 1 ? siblings[index + 1] : null;

  useEffect(() => {
    setImageIndex(0);
    setShowAllText(false);
    setTechnicalOpen(false);
    setCopiedId(false);
  }, [ad?.id]);

  useEffect(() => {
    if (!ad) return undefined;
    const onKeyDown = (event) => {
      if (event.key === "ArrowLeft" && previousAd && onNavigate) {
        event.preventDefault();
        onNavigate(previousAd);
      }
      if (event.key === "ArrowRight" && nextAd && onNavigate) {
        event.preventDefault();
        onNavigate(nextAd);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [ad, previousAd, nextAd, onNavigate]);

  useEffect(() => () => {
    if (copyTimer.current) clearTimeout(copyTimer.current);
  }, []);

  const details = ad?.details || { groups: [], notProvided: [], images: [] };
  const isTikTok = ad?.platform === "tiktok";
  const isGoogle = ad?.platform === "google";
  // P4.2 STEP 4: the API's own preview wins (it already applied the cached poster),
  // then the copy inside the details payload, then a local recomputation.
  const preview = useMemo(
    () => ad?.preview || details.preview || adPreview({}, ad || {}),
    [ad, details],
  );
  const metaTiles = useMemo(() => adStatTiles(ad || {}), [ad]);
  const chips = useMemo(() => platformChips(ad?.publisherPlatforms || []), [ad]);
  const technical = useMemo(() => adTechnicalRows(details), [details]);
  const where = useMemo(() => adWhere(details), [details]);
  const { cta, landingUrl } = useMemo(() => adCallToAction(ad || {}, details), [ad, details]);
  // P5.1: the TikTok view model is built from the stored metrics/raw_json, never from
  // a guess. Missing values are simply absent from the tiles and groups.
  const tiktokView = useMemo(() => {
    if (!isTikTok) return null;
    const data = ad?.tiktok || {};
    const tiles = [...tiktokStatTiles(ad || {})];
    for (const item of tiktokEngagement(ad || {})) {
      tiles.push({
        label: item.label,
        value: item.value,
        title: item.exact ? `${item.exact} ${item.label.toLowerCase()}` : undefined,
      });
    }
    const performance = tiktokPerformance(ad || {});
    if (performance.ctr) {
      tiles.push({
        label: "CTR rank",
        value: `Top ${performance.ctr.topPercent}% CTR`,
        title: performance.ctr.rank !== null
          ? `CTR rank ${performance.ctr.rank} · relative ranking, not actual CTR`
          : "Relative ranking, not actual CTR",
      });
    }
    if (performance.likesRank !== null) {
      tiles.push({ label: "Likes rank", value: String(performance.likesRank) });
    }
    return {
      tiles,
      performance,
      pills: tiktokObjectiveIndustry(ad || {}),
      bars: tiktokRetention(ad || {}),
      places: tiktokWhere(ad || {}),
      links: tiktokLinks(ad || {}),
      technical: tiktokTechnicalRows(ad || {}),
      language: decodeLanguage(data.adLanguage || (data.raw && data.raw.adLanguage)),
      matchNote: tiktokMatchNote(data.matchMethod),
      duration: formatDuration(data.durationSeconds),
    };
  }, [ad, isTikTok]);
  const tiles = isTikTok ? (tiktokView?.tiles || []) : metaTiles;
  const activeTiles = isGoogle ? [] : tiles;
  const adCopyText = isGoogle
    ? [ad?.headline, ad?.description].filter(Boolean).join("\n\n")
    : (ad?.adText || "");

  if (!ad) return null;

  const isActive = ad.isActive !== false;
  const tiktokBoosted = ad.source === "tiktok_spark";
  const tiktokStatus = tiktokStatusLabel(ad.source);
  const tiktokSource = tiktokSourceLabel(ad.source);
  const adId = String(ad.adArchiveId || ad.id || "");
  const copyAdId = async () => {
    try {
      await navigator?.clipboard?.writeText(adId);
    } catch (_) {
      // The Copy button is a convenience; the id is visible in Technical details.
    }
    setCopiedId(true);
    if (copyTimer.current) clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopiedId(false), 1500);
  };
  const running = metaTiles.find((tile) => tile.label === "Running");
  const placeRows = isTikTok ? (tiktokView?.places || []) : where;
  const techRows = isGoogle
    ? withoutRawDuplicates(googleTechnicalRows(ad || {}))
      .filter((row) => !GOOGLE_KEY_FACT_LABELS.has(row.label))
    : (isTikTok ? (tiktokView?.technical || []) : technical);
  const footerLink = isGoogle
    ? ((ad?.google?.raw?.adUrl) || ad?.adDetailUrl || null)
    : (isTikTok
      ? (tiktokView?.links?.postUrl || tiktokView?.links?.creativeCenterUrl || details.adLibraryUrl)
      : details.adLibraryUrl);
  const footerLabel = isGoogle
    ? "Open in Ads Transparency Center"
    : (isTikTok
      ? (tiktokBoosted ? "Open on TikTok" : "Open in TikTok Creative Center")
      : "Open in Ad Library");

  // P4.2 STEP 4: render into <body>, so `position: fixed` really means the viewport.
  // Inside .main-content the overlay was confined to the content column (the sidebar was
  // never dimmed and the 390px sheet was cut off at the sidebar edge).
  if (typeof document === "undefined") return null;
  return createPortal(
    <div onClick={onOverlayClick} style={{ position: "fixed", inset: 0, zIndex: 200 }} className="ad-dialog-overlay">
      <style>{DIALOG_CSS}</style>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ad-details-title"
        tabIndex={-1}
        className="ad-dialog-panel"
        style={{ maxWidth: "calc(100vw - 16px)", minWidth: 0, overflowX: "hidden" }}
      >
        <div className="ad-dialog-header" style={{
          padding: "14px 18px 12px", borderBottom: "1px solid var(--border-subtle)",
          background: "rgba(11,14,20,0.99)",
        }}>
          <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: "12px" }}>
            <div style={{ minWidth: 0 }}>
              <h2 id="ad-details-title" style={{ fontSize: "19px", fontWeight: "800", color: "#fff", lineHeight: 1.2 }}>
                {ad.competitor || "Ad"}
              </h2>
              <div style={{ display: "flex", alignItems: "center", gap: "7px", marginTop: "6px", flexWrap: "wrap" }}>
                {isGoogle ? (
                  <>
                    <span style={{
                      fontSize: "10px", fontWeight: "800", textTransform: "uppercase", padding: "3px 8px",
                      borderRadius: "999px",
                      background: "rgba(var(--accent-2-rgb),0.16)", color: "#c084fc",
                      border: "1px solid rgba(var(--accent-2-rgb),0.38)",
                    }}>
                      {googleStatusLabel(ad)}
                    </span>
                    <span style={{
                      fontSize: "10px", fontWeight: "700", padding: "3px 8px", borderRadius: "999px",
                      background: "rgba(255,255,255,0.05)", border: "1px solid var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }}>
                      {googleSourceLabel(ad)}
                    </span>
                    {ad.matchMethod && (
                      <span style={{ fontSize: "11px", fontWeight: "600", color: "var(--text-muted)" }}>
                        {`Matched by ${ad.matchMethod.replace("=", " ")}`}
                      </span>
                    )}
                  </>
                ) : isTikTok ? (
                  <>
                    <span style={{
                      fontSize: "10px", fontWeight: "800", textTransform: "uppercase", padding: "3px 8px",
                      borderRadius: "999px",
                      background: tiktokBoosted ? "rgba(var(--accent-2-rgb),0.16)" : "rgba(56,189,248,0.16)",
                      color: tiktokBoosted ? "#c084fc" : "#7dd3fc",
                      border: `1px solid ${tiktokBoosted ? "rgba(var(--accent-2-rgb),0.38)" : "rgba(56,189,248,0.38)"}`,
                    }}>
                      {tiktokStatus || "TikTok ad"}
                    </span>
                    <span style={{
                      fontSize: "10px", fontWeight: "700", padding: "3px 8px", borderRadius: "999px",
                      background: "rgba(255,255,255,0.05)", border: "1px solid var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }}>
                      {tiktokSource}
                    </span>
                    {tiktokView?.matchNote && (
                      <span style={{ fontSize: "11px", fontWeight: "600", color: "var(--text-muted)" }}>
                        {tiktokView.matchNote}
                      </span>
                    )}
                  </>
                ) : (
                  <>
                    <span style={{
                      fontSize: "10px", fontWeight: "800", textTransform: "uppercase", padding: "3px 8px",
                      borderRadius: "999px",
                      background: isActive ? "rgba(16,185,129,0.15)" : "rgba(107,114,128,0.18)",
                      color: isActive ? "#10b981" : "#9ca3af",
                      border: `1px solid ${isActive ? "rgba(16,185,129,0.35)" : "rgba(107,114,128,0.35)"}`,
                    }}>
                      {isActive ? "Active" : "Ended"}
                    </span>
                    {running && (
                      <span style={{ fontSize: "11px", fontWeight: "600", color: "var(--text-secondary)" }}>
                        {running.value} running
                      </span>
                    )}
                    {chips.map((chip) => <PlatformChip key={chip.key} chip={chip} />)}
                  </>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close details"
              style={{
                background: "transparent", border: "1px solid var(--border-subtle)", borderRadius: "8px",
                padding: "6px 8px", cursor: "pointer", color: "var(--text-secondary)", flex: "0 0 auto",
              }}
            >
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="ad-dialog-body" style={{ overflowX: "hidden", minWidth: 0, overflowWrap: "anywhere" }}>
          {isGoogle && (ad.surface === "search" || !preview.posterUrl) ? (
            <div style={{
              padding: "18px", marginBottom: "14px", borderRadius: "12px",
              background: "linear-gradient(135deg, rgba(56,189,248,0.09), rgba(var(--accent-2-rgb),0.09))",
              border: "1px solid var(--border-subtle)",
            }}>
              <span style={pillStyle}>{googleSourceLabel(ad)}</span>
              <h3 style={{ fontSize: "17px", fontWeight: "800", color: "#fff", margin: "10px 0 6px" }}>
                {isGoogle ? "Google Search ad" : (ad.headline || ad.adText || "Ad")}
              </h3>
              {isGoogle && (ad.advertiserName || ad.google?.raw?.advertiserName) && (
                <p style={{ fontSize: "12px", color: "var(--text-muted)", margin: "0 0 6px" }}>
                  {ad.advertiserName || ad.google?.raw?.advertiserName}
                </p>
              )}
              {ad.description && (
                <p style={{ fontSize: "13px", color: "var(--text-secondary)", lineHeight: 1.55, margin: 0 }}>
                  {ad.description}
                </p>
              )}
              <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", marginTop: "10px" }}>
                {ad.landingUrl && (
                  <a href={ad.landingUrl} target="_blank" rel="noreferrer" style={{ color: "#7dd3fc", fontSize: "12px", fontWeight: "700" }}>
                    {ad.landingUrl.replace(/^https?:\/\//, "").split("/")[0]}
                  </a>
                )}
                {ad.youtubeVideoId && (
                  <a href={`https://www.youtube.com/watch?v=${ad.youtubeVideoId}`} target="_blank" rel="noreferrer" style={{ color: "#f472b6", fontSize: "12px", fontWeight: "700" }}>
                    Open on YouTube
                  </a>
                )}
              </div>
            </div>
          ) : (
            <Hero
              preview={preview}
              videoUrl={(preview.videoUrls || [])[0] || null}
              adLibraryUrl={isGoogle
                ? (ad?.google?.raw?.adUrl || ad.adDetailUrl)
                : (isTikTok
                  ? (tiktokView?.links?.postUrl || tiktokView?.links?.creativeCenterUrl || details.adLibraryUrl)
                  : details.adLibraryUrl)}
              imageIndex={Math.min(imageIndex, Math.max((preview.imageUrls || []).length - 1, 0))}
              onImageIndex={setImageIndex}
              videoMode={isTikTok}
              fallbackUrl={isGoogle
                ? (ad?.google?.raw?.adUrl || ad.adDetailUrl)
                : (isTikTok
                  ? (tiktokView?.links?.postUrl || tiktokView?.links?.creativeCenterUrl || details.adLibraryUrl)
                  : undefined)}
              fallbackLinkLabel={isGoogle
                ? "Open in Ads Transparency Center"
                : (isTikTok ? (tiktokBoosted ? "Open on TikTok" : "Open in Creative Center") : undefined)}
              failureText={isGoogle ? "Image unavailable" : (isTikTok ? "Video ad" : undefined)}
              videoUnavailableText={isGoogle ? "YouTube ad" : (isTikTok ? "Video ad" : undefined)}
              durationLabel={isGoogle
                ? (ad.youtubeDurationSeconds ? formatDuration(ad.youtubeDurationSeconds) : null)
                : (isTikTok ? tiktokView?.duration : null)}
            />
          )}

          {isGoogle && (
            <section data-testid="google-timeline" style={{ borderRadius: "12px", marginBottom: "12px", padding: "14px", background: "rgba(255,255,255,0.02)", border: "1px solid var(--border-subtle)" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px", gap: "8px", flexWrap: "wrap" }}>
                <h3 style={{ margin: 0, fontSize: "13px", fontWeight: "800", color: "#fff" }}>Timeline</h3>
                <span style={{ fontSize: "10px", fontWeight: "800", padding: "3px 8px", borderRadius: "999px", background: ad.isActive ? "rgba(16,185,129,0.14)" : "rgba(148,163,184,0.14)", color: ad.isActive ? "#34d399" : "var(--text-muted)" }}>
                  {ad.isActive ? "Active" : "Not active"}
                </span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", color: "var(--text-secondary)", marginBottom: "6px", gap: "8px", flexWrap: "wrap" }}>
                <span>First shown: <strong style={{ color: "#fff" }}>{googleDaysShown(ad) === null ? "—" : (ad.firstShown || "—")}</strong></span>
                <span>Last shown: <strong style={{ color: "#fff" }}>{ad.lastShown || "—"}</strong></span>
                <span>Days shown: <strong style={{ color: "#fff" }}>{googleDaysShown(ad) ?? "—"}</strong></span>
              </div>
              <div style={{ height: "8px", borderRadius: "999px", background: "rgba(255,255,255,0.06)", overflow: "hidden" }}>
                <div style={{ height: "100%", width: `${Math.min(100, Math.max(6, Math.round(((googleDaysShown(ad) || 1) / 365) * 100)))}%`, background: "#38bdf8", borderRadius: "999px" }} />
              </div>
            </section>
          )}
          {isGoogle && (
            <div data-testid="google-info-tiles" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 200px), 1fr))", gap: "12px", marginBottom: "12px" }}>
              <section data-testid="google-tile-advertiser" style={{ borderRadius: "12px", padding: "14px", background: "rgba(255,255,255,0.02)", border: "1px solid var(--border-subtle)", minWidth: 0 }}>
                <h3 style={{ margin: "0 0 8px", fontSize: "12px", fontWeight: "800", color: "#fff" }}>Advertiser</h3>
                <p style={{ margin: 0, fontSize: "12px", color: "#fff", fontWeight: "700", overflowWrap: "anywhere" }}>{ad.advertiserName || ad.google?.raw?.advertiserName || "—"}</p>
                {(ad.google?.raw?.verified || ad.google?.raw?.isVerified) ? (
                  <span style={{ display: "inline-block", marginTop: "4px", fontSize: "10px", color: "#34d399", fontWeight: "700" }}>Verified</span>
                ) : null}
                <p style={{ margin: "6px 0 0", fontSize: "11px", color: "var(--text-muted)", overflowWrap: "anywhere" }}>ID: {ad.advertiserId || "—"}</p>
              </section>
              <section data-testid="google-tile-placement" style={{ borderRadius: "12px", padding: "14px", background: "rgba(255,255,255,0.02)", border: "1px solid var(--border-subtle)", minWidth: 0 }}>
                <h3 style={{ margin: "0 0 8px", fontSize: "12px", fontWeight: "800", color: "#fff" }}>Placement</h3>
                <p style={{ margin: 0, fontSize: "12px", color: "var(--text-secondary)", overflowWrap: "anywhere" }}>Surface: <strong style={{ color: "#fff" }}>{googleSourceLabel(ad) || "—"}</strong></p>
                <p style={{ margin: "4px 0 0", fontSize: "12px", color: "var(--text-secondary)", overflowWrap: "anywhere" }}>Format: <strong style={{ color: "#fff" }}>{googleFormatLabel(ad) || "—"}</strong></p>
                <p style={{ margin: "4px 0 0", fontSize: "12px", color: "var(--text-secondary)", overflowWrap: "anywhere" }}>Regions: <strong style={{ color: "#fff" }}>{Array.isArray(ad.regions) && ad.regions.length ? ad.regions.join(", ") : "—"}</strong></p>
              </section>
              <section data-testid="google-tile-landing" style={{ borderRadius: "12px", padding: "14px", background: "rgba(255,255,255,0.02)", border: "1px solid var(--border-subtle)", minWidth: 0 }}>
                <h3 style={{ margin: "0 0 8px", fontSize: "12px", fontWeight: "800", color: "#fff" }}>Landing</h3>
                <p style={{ margin: 0, fontSize: "12px", color: "#fff", fontWeight: "700", overflowWrap: "anywhere" }}>{ad.google?.raw?.landingDomain || (() => { try { return new URL(ad.landingUrl).host; } catch (_) { return "—"; } })()}</p>
                {ad.landingUrl && (
                  <a href={ad.landingUrl} target="_blank" rel="noreferrer" style={{ display: "inline-block", marginTop: "6px", fontSize: "11px", color: "#7dd3fc", overflowWrap: "anywhere" }}>{ad.landingUrl}</a>
                )}
              </section>
            </div>
          )}
          {isTikTok && tiktokBoosted && tiktokView?.links?.postUrl && (
            <a
              href={tiktokView.links.postUrl}
              target="_blank"
              rel="noreferrer"
              style={{
                display: "inline-flex", alignItems: "center", gap: "6px", marginBottom: "14px",
                padding: "8px 13px", borderRadius: "9px",
                background: "linear-gradient(135deg, #db2777, #7c3aed)",
                color: "#fff", fontSize: "12px", fontWeight: "700", textDecoration: "none",
              }}
            >
              Open on TikTok <ExternalLink size={12} />
            </a>
          )}

          {activeTiles.length > 0 && (
            <div style={{
              display: "grid", gridTemplateColumns: `repeat(${Math.min(activeTiles.length, 4)}, minmax(0, 1fr))`,
              gap: "8px", marginBottom: "10px",
            }}>
              {activeTiles.map((tile) => (
                <StatTile key={tile.label} label={tile.label} value={tile.value} title={tile.title} />
              ))}
            </div>
          )}

          {isTikTok && tiktokView?.performance?.ctr && (
            <p style={{ fontSize: "11px", color: "var(--text-muted)", margin: "0 0 12px" }}>
              CTR is a relative ranking, not actual CTR.
            </p>
          )}

          {isTikTok && (tiktokView?.performance?.budgetLevel || tiktokView?.pills?.objective || tiktokView?.pills?.industry) && (
            <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginBottom: "14px" }}>
              {tiktokView.performance?.budgetLevel && (
                <span style={pillStyle}>Budget tier: {tiktokView.performance.budgetLevel}</span>
              )}
              {tiktokView.pills?.objective && (
                <span style={pillStyle}>Objective: {tiktokView.pills.objective.label}</span>
              )}
              {tiktokView.pills?.industry && (
                <span style={pillStyle}>Industry: {tiktokView.pills.industry.label}</span>
              )}
            </div>
          )}

          {isTikTok && tiktokView?.bars?.length > 0 && (
            <Card title="Video retention">
              {tiktokView.bars.map((bar) => (
                <div key={bar.key} style={{ marginBottom: "9px" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: "11px", color: "var(--text-secondary)" }}>
                    <span>{bar.label}</span>
                    <span style={{ color: "#fff", fontWeight: "700" }}>{bar.percent}</span>
                  </div>
                  <div style={{
                    height: "6px", marginTop: "4px", borderRadius: "999px", overflow: "hidden",
                    background: "rgba(255,255,255,0.06)",
                  }}>
                    <div style={{
                      width: `${bar.width}%`, height: "100%",
                      background: "linear-gradient(90deg, #38bdf8, var(--accent-purple))",
                    }} />
                  </div>
                </div>
              ))}
              <p style={{ fontSize: "11px", color: "var(--text-muted)", margin: "4px 0 0" }}>
                Share of viewers still watching at each point.
              </p>
            </Card>
          )}

          {adCopyText && (
            <Card
              title="Ad copy"
              action={(
                <span style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}>
                  {isTikTok && tiktokView?.language && <span style={pillStyle}>{tiktokView.language}</span>}
                  {isGoogle && <span style={pillStyle}>{googleFormatLabel(ad)}</span>}
                  <CopyButton value={adCopyText} label="Copy AD" />
                </span>
              )}
            >
              <p
                className={`ad-copy-text${showAllText ? "" : " ad-copy-clamped"}`}
                style={{ fontSize: "13px", color: "var(--text-secondary)", margin: 0, whiteSpace: "pre-wrap" }}
              >
                {adCopyText}
              </p>
              {adCopyText.length > 220 && (
                <button
                  type="button"
                  onClick={() => setShowAllText((value) => !value)}
                  style={{
                    marginTop: "6px", background: "transparent", border: "none", color: "#38bdf8",
                    fontSize: "11px", fontWeight: "700", cursor: "pointer", padding: 0,
                  }}
                >
                  {showAllText ? "Show less" : "Show more"}
                </button>
              )}
            </Card>
          )}

          {isTikTok && (tiktokView?.links?.landingUrl || tiktokView?.links?.postUrl || tiktokView?.links?.creativeCenterUrl) && (
            <Card title="Links">
              <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                {tiktokView.links.landingUrl && (
                  <LinkRow label="Landing page" url={tiktokView.links.landingUrl} />
                )}
                {tiktokView.links.postUrl && (
                  <LinkRow label="TikTok post" url={tiktokView.links.postUrl} />
                )}
                {tiktokView.links.creativeCenterUrl && (
                  <LinkRow label="Creative Center" url={tiktokView.links.creativeCenterUrl} />
                )}
              </div>
            </Card>
          )}


          {!isTikTok && !isGoogle && (cta || landingUrl) && (
            <Card title="Call to action and landing link">
              <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                {cta && (
                  <span style={{
                    fontSize: "11px", fontWeight: "800", padding: "3px 9px", borderRadius: "999px",
                    background: "rgba(var(--accent-rgb),0.15)", color: "var(--accent-pink)",
                    border: "1px solid rgba(var(--accent-rgb),0.35)",
                  }}>
                    {cta}
                  </span>
                )}
                {landingUrl && (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", minWidth: 0 }}>
                    <span
                      title={landingUrl}
                      style={{ fontSize: "12px", color: "#fff", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                    >
                      {truncateUrl(landingUrl)}
                    </span>
                    <CopyButton value={landingUrl} label="Copy link" />
                    <a
                      href={landingUrl}
                      target="_blank"
                      rel="noreferrer"
                      aria-label="Open the landing link"
                      style={{ color: "#38bdf8", display: "inline-flex" }}
                    >
                      <ExternalLink size={12} />
                    </a>
                  </span>
                )}
              </div>
            </Card>
          )}

          {!isGoogle && placeRows.length > 0 && (
            <Card title="Where it runs">
              <div style={{ display: "flex", flexWrap: "wrap", gap: "6px" }}>
                {placeRows.map((row) => (
                  <span
                    key={row.label}
                    style={{
                      fontSize: "11px", padding: "2px 8px", borderRadius: "999px",
                      background: "rgba(255,255,255,0.04)", border: "1px solid var(--border-subtle)",
                      color: "var(--text-secondary)",
                    }}
                  >
                    <span style={{ color: "var(--text-muted)" }}>{row.label}: </span>
                    {row.value}
                  </span>
                ))}
              </div>
            </Card>
          )}

          {techRows.length > 0 && (
            <section style={{
              borderRadius: "12px", marginBottom: "12px",
              background: "rgba(255,255,255,0.02)", border: "1px solid var(--border-subtle)",
            }}>
              <button
                type="button"
                onClick={() => setTechnicalOpen((value) => !value)}
                aria-expanded={technicalOpen}
                style={{
                  width: "100%", display: "flex", alignItems: "center", justifyContent: "space-between",
                  padding: "12px 14px", background: "transparent", border: "none", cursor: "pointer",
                  color: "var(--text-muted)", fontSize: "10px", fontWeight: "800",
                  letterSpacing: "0.06em", textTransform: "uppercase",
                }}
              >
                Technical details
                <ChevronDown
                  size={14}
                  style={{ transform: technicalOpen ? "rotate(180deg)" : "none", transition: "transform 150ms ease" }}
                />
              </button>
              {technicalOpen && (
                detailsLoading ? (
                  <div data-testid="tech-loading" style={{ padding: "12px 14px", fontSize: "12px", color: "var(--text-muted)" }}>Loading full details…</div>
                ) : detailsError ? (
                  <div data-testid="tech-error" style={{ padding: "12px 14px", fontSize: "12px", color: "#fca5a5", display: "flex", gap: "10px", alignItems: "center", flexWrap: "wrap" }}>
                    <span>Could not load the technical details: {detailsError}</span>
                    <button type="button" onClick={onRetryDetails} style={{ padding: "5px 10px", borderRadius: "6px", background: "rgba(244,63,94,0.16)", border: "1px solid rgba(244,63,94,0.4)", color: "#fda4af", fontSize: "11px", fontWeight: "700", cursor: "pointer" }}>Retry</button>
                  </div>
                ) : (
                <dl style={{
                  margin: 0, padding: "0 14px 12px", display: "grid",
                  gridTemplateColumns: "minmax(96px, 140px) 1fr", gap: "5px 12px", fontSize: "12px",
                }}>
                  {techRows.map((row) => (
                    <div key={row.label} style={{ display: "contents" }}>
                      <dt style={{ color: "var(--text-muted)" }}>{row.label}</dt>
                      <dd style={{
                        margin: 0, color: "#fff", wordBreak: "break-word",
                        display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap",
                      }}>
                        <span>{row.kind === "url" || isUrlValue(row.value) ? truncateUrl(row.value) : row.value}</span>
                        {(isTikTok || isGoogle) && row.copy && (
                          <CopyButton value={row.full || row.value} label="Copy value" />
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
                )
              )}
            </section>
          )}

          <p data-testid="ad-footnote" style={{ fontSize: "11px", color: "var(--text-muted)", lineHeight: 1.6, margin: 0 }}>
            {isGoogle ? googleFootnote() : isTikTok ? tiktokFootnote() : (
              <>
                Not provided for Sri Lanka:{" "}
                {(details.notProvided || []).join(", ") || "spend, reach, impressions, likes, comments, shares"}.
              </>
            )}
          </p>
        </div>

        <div className="ad-dialog-footer" style={{
          padding: "10px 14px", display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap",
        }}>
          {footerLink ? (
            <a
              href={footerLink}
              target="_blank"
              rel="noreferrer"
              style={{
                display: "inline-flex", alignItems: "center", gap: "6px", padding: "8px 13px",
                borderRadius: "9px", background: "linear-gradient(135deg, #0284c7, #0369a1)",
                color: "#fff", fontSize: "12px", fontWeight: "700", textDecoration: "none",
              }}
            >
              {footerLabel} <ExternalLink size={12} />
            </a>
          ) : null}
          <button
            type="button"
            onClick={copyAdId}
            style={{
              display: "inline-flex", alignItems: "center", gap: "6px", padding: "8px 12px",
              borderRadius: "9px", border: "1px solid var(--border-subtle)", background: "rgba(255,255,255,0.05)",
              color: "#fff", fontSize: "12px", fontWeight: "700", cursor: "pointer",
            }}
          >
            {copiedId ? <Check size={12} color="#10b981" /> : <Copy size={12} />}
            {copiedId ? "Copied" : "Copy ad id"}
          </button>
          <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: "6px" }}>
            <button
              type="button"
              onClick={() => previousAd && onNavigate?.(previousAd)}
              disabled={!previousAd}
              aria-label="Previous ad"
              style={footerNavStyle(!previousAd)}
            >
              <ChevronLeft size={13} /> Previous
            </button>
            <button
              type="button"
              onClick={() => nextAd && onNavigate?.(nextAd)}
              disabled={!nextAd}
              aria-label="Next ad"
              style={footerNavStyle(!nextAd)}
            >
              Next <ChevronRight size={13} />
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function footerNavStyle(disabled) {
  return {
    display: "inline-flex", alignItems: "center", gap: "4px", padding: "8px 11px",
    borderRadius: "9px", border: "1px solid var(--border-subtle)",
    background: disabled ? "rgba(255,255,255,0.02)" : "rgba(255,255,255,0.06)",
    color: disabled ? "var(--text-muted)" : "#fff", fontSize: "11px", fontWeight: "700",
    cursor: disabled ? "not-allowed" : "pointer",
  };
}
