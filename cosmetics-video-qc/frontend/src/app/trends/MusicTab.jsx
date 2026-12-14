"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Loader2, RefreshCw } from "lucide-react";

import MusicCard, { MusicEmptyIcon } from "./MusicCard";
import MusicPlayerDialog from "./MusicPlayerDialog";
import PageNotice from "./PageNotice";
import { TR } from "./theme";
import { MUSIC_AUTO_REFRESH_MINUTES, MUSIC_SOURCE_REELS } from "@/lib/trends/constants.js";
import { buildMusicView, lastRefreshedAt, refreshedText } from "@/lib/trends/music.js";

// Sounds from our reels come first: they are what the team's own audience is watching.
/** A refresh that failed or stopped, in one calm sentence. */
function runProblem(run) {
  if (!run || run.status === "success" || run.status === "queued" || run.status === "running") return null;
  const raw = String(run.error_msg || "").trim();
  return raw ? `The last refresh did not finish: ${raw.slice(0, 160)}` : "The last refresh did not finish.";
}

/**
 * Latest Music: the songs used by the relevant reels we scan, best reel first. View-only. The data
 * comes from our own API; opening the tab asks the worker for one refresh (free YouTube
 * quota, no money) unless the last refresh was under MUSIC_AUTO_REFRESH_MINUTES ago.
 */
export default function MusicTab({ music, workerEnabled = true }) {
  const [playing, setPlaying] = useState(null);
  const autoRefreshed = useRef(false);

  const { rows, loaded, loading, error, refreshing, refreshError, run, load, refresh } = music;

  // One automatic refresh each time the tab is opened, unless a job is already running,
  // the last one was minutes ago, or it just failed (no retry loop).
  useEffect(() => {
    if (!loaded || autoRefreshed.current || !workerEnabled || refreshing) return;
    autoRefreshed.current = true;
    const lastRun = Date.parse(run?.finished_at || run?.started_at || "");
    const recent = Number.isFinite(lastRun) && Date.now() - lastRun < MUSIC_AUTO_REFRESH_MINUTES * 60_000;
    if (!recent) refresh();
  }, [loaded, run, refreshing, workerEnabled, refresh]);

  const view = useMemo(() => buildMusicView(rows, { source: MUSIC_SOURCE_REELS }), [rows]);
  const refreshed = lastRefreshedAt(rows);
  const problem = runProblem(run);
  const playingRow = playing ? rows.find((row) => row.video_id === playing.video_id) || playing : null;

  return (
    <section data-testid="music-tab">
      <div className={TR.toolbar} role="group" aria-label="Music filters">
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
          {refreshing ? "Refreshing..." : refreshedText(refreshed)}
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
            ? "Looking for songs in our reels..."
            : "No songs from our reels yet. They appear when a TikTok or Instagram scan finds a song in a relevant reel."}
        </div>
      ) : (
        <div className="tr-music-list" role="list" data-testid="music-grid">
          {view.map((row) => (
            <MusicCard
              key={row.video_id}
              row={row}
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
