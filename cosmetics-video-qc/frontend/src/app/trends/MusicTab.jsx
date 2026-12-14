"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Loader2, RefreshCw } from "lucide-react";

import MusicCard, { MusicEmptyIcon } from "./MusicCard";
import MusicPlayerDialog from "./MusicPlayerDialog";
import PageNotice from "./PageNotice";
import { TR } from "./theme";
import {
  MUSIC_REGIONS,
  MUSIC_SOURCE_CHART,
  MUSIC_SOURCE_REELS,
} from "@/lib/trends/constants.js";
import {
  buildMusicView,
  isMusicStale,
  lastRefreshedAt,
  musicCounts,
  refreshedText,
} from "@/lib/trends/music.js";

// Sounds from our reels come first: they are what the team's own audience is watching.
const SOURCES = [
  { id: MUSIC_SOURCE_REELS, label: "From our reels" },
  { id: MUSIC_SOURCE_CHART, label: "Chart" },
];

/** A refresh that failed or stopped, in one calm sentence. */
function runProblem(run) {
  if (!run || run.status === "success" || run.status === "queued" || run.status === "running") return null;
  const raw = String(run.error_msg || "").trim();
  return raw ? `The last refresh did not finish: ${raw.slice(0, 160)}` : "The last refresh did not finish.";
}

/**
 * Latest Music: the YouTube Music chart for Sri Lanka and the USA, plus the songs our
 * scanned reels use. View-only. The data comes from our own API; opening the tab with
 * stale data asks the worker for one refresh (free YouTube quota, no money).
 */
export default function MusicTab({ music, workerEnabled = true }) {
  const [pickedSource, setSource] = useState(null);
  const [region, setRegion] = useState("lk");
  const [playing, setPlaying] = useState(null);
  const autoRefreshed = useRef(false);

  const { rows, loaded, loading, error, refreshing, refreshError, run, load, refresh } = music;

  // One automatic refresh per visit when the data is missing or older than 12 hours,
  // and only when no job is already in flight or just failed (no retry loop).
  useEffect(() => {
    if (!loaded || autoRefreshed.current || !workerEnabled || refreshing) return;
    autoRefreshed.current = true;
    const recentFailure = run && run.status !== "success"
      && Date.now() - Date.parse(run.finished_at || run.started_at || 0) < 10 * 60_000;
    if (isMusicStale(rows) && !recentFailure) refresh();
  }, [loaded, rows, run, refreshing, workerEnabled, refresh]);

  const counts = useMemo(() => musicCounts(rows), [rows]);
  // Open on the reel sounds when there are some, on the chart otherwise; a click wins.
  const source = pickedSource || (counts.reels > 0 ? MUSIC_SOURCE_REELS : MUSIC_SOURCE_CHART);
  const view = useMemo(() => buildMusicView(rows, { source, region }), [rows, source, region]);
  const refreshed = lastRefreshedAt(rows);
  const problem = runProblem(run);
  const playingRow = playing ? rows.find((row) => row.video_id === playing.video_id) || playing : null;

  return (
    <section data-testid="music-tab">
      <div className={TR.toolbar} role="group" aria-label="Music filters">
        <div className={TR.filterGroup}>
          <span className={TR.filterLabel}>LIST</span>
          <div className="tr-segmented" role="group" aria-label="Music list" data-testid="music-source">
            {SOURCES.map((entry) => (
              <button
                key={entry.id}
                type="button"
                aria-pressed={source === entry.id}
                onClick={() => setSource(entry.id)}
                data-testid={`music-source-${entry.id}`}
              >
                {entry.label}
                {entry.id === MUSIC_SOURCE_REELS ? ` (${counts.reels})` : ""}
              </button>
            ))}
          </div>
        </div>
        {source === MUSIC_SOURCE_CHART ? (
          <div className={TR.filterGroup}>
            <span className={TR.filterLabel}>REGION</span>
            <div className="tr-segmented" role="group" aria-label="Chart region" data-testid="music-region">
              {MUSIC_REGIONS.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  aria-pressed={region === entry.id}
                  onClick={() => setRegion(entry.id)}
                  data-testid={`music-region-${entry.id}`}
                >
                  {entry.label}
                </button>
              ))}
            </div>
          </div>
        ) : null}
        <button
          type="button"
          className={TR.ghostButton}
          onClick={refresh}
          disabled={refreshing || !workerEnabled}
          title={workerEnabled ? undefined : "Background jobs are not switched on in this deployment yet."}
          data-testid="music-refresh"
        >
          {refreshing ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
          {refreshing ? "Refreshing..." : "Refresh music"}
        </button>
        <span className="tr-music-updated" data-testid="music-updated">
          {refreshing ? "Refreshing from YouTube..." : refreshedText(refreshed)}
        </span>
      </div>

      {refreshError ? (
        <PageNotice tone="info" icon={AlertCircle} testId="music-refresh-error">{refreshError}</PageNotice>
      ) : problem && !refreshing ? (
        <PageNotice tone="info" icon={AlertCircle} testId="music-run-problem">{problem}</PageNotice>
      ) : null}

      {loading && !loaded ? (
        <div className="tr-music-list" data-testid="music-loading">
          {Array.from({ length: 8 }).map((_, index) => (
            <div key={index} className="tr-music-row-skeleton" />
          ))}
        </div>
      ) : error && !loaded ? (
        <div className={TR.error} role="alert" data-testid="music-error">
          <AlertCircle size={18} />
          <span>{error}</span>
          <button type="button" className={TR.smallButton} onClick={() => load()}>Retry</button>
        </div>
      ) : view.length === 0 ? (
        <div className={TR.empty} data-testid="music-empty">
          <MusicEmptyIcon />{" "}
          {refreshing
            ? "Loading the latest songs from YouTube..."
            : source === MUSIC_SOURCE_REELS
              ? "No sounds from our reels yet. They appear after the next TikTok or Instagram scan."
              : "No songs yet. Press Refresh music to load the chart."}
        </div>
      ) : (
        <div className="tr-music-list" role="list" data-testid="music-grid">
          {view.map((row) => (
            <MusicCard
              key={row.video_id}
              row={row}
              region={source === MUSIC_SOURCE_CHART ? region : null}
              busy={music.busyIds.has(row.video_id)}
              onPlay={setPlaying}
              onShortlist={(entry) => music.shortlist(entry).catch(() => {})}
            />
          ))}
        </div>
      )}

      {playingRow ? (
        <MusicPlayerDialog
          row={playingRow}
          busy={music.busyIds.has(playingRow.video_id)}
          onShortlist={music.shortlist}
          onSaveSettings={music.saveSettings}
          onClose={() => setPlaying(null)}
        />
      ) : null}
    </section>
  );
}
