"use client";

import { useMemo, useState } from "react";
import { AlertCircle } from "lucide-react";

import MusicCard, { MusicEmptyIcon } from "./MusicCard";
import MusicPlayerDialog from "./MusicPlayerDialog";
import { useTrendsDialog } from "./useTrendsDialog";
import { TR } from "./theme";
import { MUSIC_SOUND_TYPES } from "@/lib/trends/constants.js";
import { buildMusicShortlist, shortlistTypeCounts, songLabel } from "@/lib/trends/music.js";

/**
 * Shortlist > Music: the songs the team kept for later videos. Same rules as the reels
 * Shortlist: one click to add, Remove asks first. Songs stay until removed (there is no
 * saved file to expire) and the row itself is never deleted, only moved back to Latest Music.
 */
export default function MusicShortlist({ music }) {
  const [playing, setPlaying] = useState(null);
  const [removeTarget, setRemoveTarget] = useState(null);
  const [actionError, setActionError] = useState(null);
  const [type, setType] = useState("all");
  const list = useMemo(() => buildMusicShortlist(music.rows, type), [music.rows, type]);
  const typeCounts = useMemo(() => shortlistTypeCounts(music.rows), [music.rows]);
  const playingRow = playing ? music.rows.find((row) => row.video_id === playing.video_id) || playing : null;

  async function confirmRemove() {
    const target = removeTarget;
    setRemoveTarget(null);
    setActionError(null);
    try {
      await music.unshortlist(target);
    } catch (err) {
      setActionError(err.message || "Could not remove the song");
    }
  }

  if (music.loading && !music.loaded) {
    return <div className={TR.grid} data-testid="music-shortlist-loading"><div className={TR.skeleton} /><div className={TR.skeleton} /></div>;
  }
  if (music.error && !music.loaded) {
    return (
      <div className={TR.error} role="alert" data-testid="music-shortlist-error">
        <AlertCircle size={18} />
        <span>{music.error}</span>
        <button type="button" className={TR.smallButton} onClick={() => music.load()}>Retry</button>
      </div>
    );
  }

  return (
    <section data-testid="music-shortlist-list">
      {actionError ? (
        <div className={TR.error} role="alert" data-testid="music-shortlist-action-error">
          <AlertCircle size={18} /> <span>{actionError}</span>
        </div>
      ) : null}
      {typeCounts.all > 0 ? (
        <div className={TR.toolbar} role="group" aria-label="Sound type">
          <div className={TR.filterGroup}>
            <span className={TR.filterLabel}>USE AS</span>
            <div className="tr-segmented" role="group" aria-label="Filter by type" data-testid="music-type-filter">
              {[{ id: "all", label: "All" }, ...MUSIC_SOUND_TYPES].map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  aria-pressed={type === entry.id}
                  onClick={() => setType(entry.id)}
                  data-testid={`music-type-filter-${entry.id}`}
                >
                  {entry.label} ({typeCounts[entry.id]})
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : null}
      {list.length === 0 ? (
        <div className={TR.empty} data-testid="music-shortlist-empty">
          <MusicEmptyIcon />{" "}
          {typeCounts.all === 0
            ? "Nothing shortlisted yet. Shortlist a sound from Latest Music."
            : "No shortlisted sounds with this type. Open a sound and pick Background, Start or End."}
        </div>
      ) : (
        <div className="tr-music-list" role="list" data-testid="music-shortlist-grid">
          {list.map((row) => (
            <MusicCard
              key={row.video_id}
              row={row}
              mode="shortlist"
              busy={music.busyIds.has(row.video_id)}
              onPlay={setPlaying}
              onRemove={setRemoveTarget}
            />
          ))}
        </div>
      )}
      {playingRow ? (
        <MusicPlayerDialog row={playingRow} busy={music.busyIds.has(playingRow.video_id)} onShortlist={music.shortlist} onSaveSettings={music.saveSettings} onClose={() => setPlaying(null)} />
      ) : null}
      {removeTarget ? (
        <RemoveSongDialog row={removeTarget} onCancel={() => setRemoveTarget(null)} onConfirm={confirmRemove} />
      ) : null}
    </section>
  );
}

function RemoveSongDialog({ row, onCancel, onConfirm }) {
  const { panelRef, onOverlayClick } = useTrendsDialog(true, onCancel);
  return (
    <div className={TR.modalOverlay} role="presentation" onClick={onOverlayClick}>
      <div ref={panelRef} className="tr-confirm" role="dialog" aria-modal="true" aria-label="Remove song from Shortlist" tabIndex={-1}>
        <h2>Remove from Shortlist?</h2>
        <p>The song goes back to Latest Music. Nothing is deleted.</p>
        <p className="tr-confirm-caption" title={songLabel(row)}>{songLabel(row)}</p>
        <div className="tr-confirm-actions">
          <button type="button" className={TR.ghostButton} onClick={onCancel}>Cancel</button>
          <button type="button" className={TR.scanButton} onClick={onConfirm} data-testid="music-confirm-remove">
            Remove from Shortlist
          </button>
        </div>
      </div>
    </div>
  );
}
