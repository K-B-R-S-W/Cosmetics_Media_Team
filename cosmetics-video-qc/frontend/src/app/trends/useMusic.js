"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Latest Music state for the Trends page: the stored songs, the newest refresh job,
 * and the three actions (refresh, shortlist, remove). It reads only from our own API,
 * never from YouTube. Nothing here downloads audio.
 *
 * While a refresh is queued or running the hook polls the list every few seconds and
 * stops by itself when the job ends (or after a ceiling, so a dead worker cannot make
 * it poll forever).
 */
const POLL_MS = 4000;
const POLL_CEILING_MS = 5 * 60_000;

function runIsActive(run) {
  return run && (run.status === "queued" || run.status === "running");
}

export default function useMusic() {
  const [rows, setRows] = useState([]);
  const [run, setRun] = useState(null);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [refreshError, setRefreshError] = useState(null);
  const [busyIds, setBusyIds] = useState(() => new Set());
  const pollStartedRef = useRef(null);
  const timerRef = useRef(null);

  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!quiet) setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/trends/music", { cache: "no-store" });
      if (!response.ok) throw new Error("Could not load the music");
      const body = await response.json();
      setRows(Array.isArray(body.items) ? body.items : []);
      setRun(body.run || null);
      setLoaded(true);
      return body;
    } catch (err) {
      setError(err.message || "Could not load the music");
      return null;
    } finally {
      if (!quiet) setLoading(false);
    }
  }, []);

  // Poll while a refresh is in flight.
  useEffect(() => {
    clearTimeout(timerRef.current);
    if (!runIsActive(run)) {
      pollStartedRef.current = null;
      return undefined;
    }
    if (pollStartedRef.current === null) pollStartedRef.current = Date.now();
    if (Date.now() - pollStartedRef.current > POLL_CEILING_MS) return undefined;
    timerRef.current = setTimeout(() => load({ quiet: true }), POLL_MS);
    return () => clearTimeout(timerRef.current);
  }, [run, rows, load]);

  const refresh = useCallback(async () => {
    setRefreshError(null);
    try {
      const response = await fetch("/api/trends/music/refresh", { method: "POST" });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not start the refresh");
      await load({ quiet: true });
      return body;
    } catch (err) {
      setRefreshError(err.message || "Could not start the refresh");
      return null;
    }
  }, [load]);

  const setBusy = (id, on) =>
    setBusyIds((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const patchRow = useCallback((videoId, updated) => {
    setRows((prev) => prev.map((entry) => (entry.video_id === videoId ? { ...entry, ...updated } : entry)));
  }, []);

  // Save the clip (seconds) and/or type of a song. Throws with a readable message.
  const saveSettings = useCallback(async (row, payload) => {
    setBusy(row.video_id, true);
    try {
      const response = await fetch("/api/trends/music/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoId: row.video_id, ...payload }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not save");
      const updated = body.item || {
        ...(("startSec" in payload || "endSec" in payload)
          ? { clip_start_sec: payload.startSec ?? null, clip_end_sec: payload.endSec ?? null }
          : {}),
        ...("soundType" in payload ? { sound_type: payload.soundType } : {}),
      };
      patchRow(row.video_id, updated);
      return updated;
    } finally {
      setBusy(row.video_id, false);
    }
  }, [patchRow]);

  const changeShortlist = useCallback(async (row, shortlisted) => {
    setBusy(row.video_id, true);
    try {
      const response = await fetch("/api/trends/music/shortlist", {
        method: shortlisted ? "POST" : "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoId: row.video_id }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || "Could not update the Shortlist");
      const updated = body.item || {
        ...row,
        status: shortlisted ? "shortlisted" : "new",
        shortlisted_at: shortlisted ? new Date().toISOString() : null,
      };
      setRows((prev) => prev.map((entry) => (entry.video_id === row.video_id ? { ...entry, ...updated } : entry)));
      return updated;
    } finally {
      setBusy(row.video_id, false);
    }
  }, []);

  return {
    rows,
    run,
    loaded,
    loading,
    error,
    refreshError,
    busyIds,
    refreshing: runIsActive(run),
    load,
    refresh,
    saveSettings,
    shortlist: (row) => changeShortlist(row, true),
    unshortlist: (row) => changeShortlist(row, false),
  };
}
