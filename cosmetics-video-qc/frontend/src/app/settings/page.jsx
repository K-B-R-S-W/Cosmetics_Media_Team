"use client";

import { BRAND } from "@/lib/brand";
import { unlockOutcome } from "@/lib/adminUnlock";
import { useState, useEffect, useRef, useCallback } from "react";
import { Sliders, Shield, Key, DollarSign, Check, Lock, Eye, EyeOff, Plus, Trash2, ToggleLeft, ToggleRight, Download, Upload, Flame } from "lucide-react";
import { maskSavedKeyUpdates } from "@/lib/settingsKeyPolicy";
import TrendsSourcesCard from "./TrendsSourcesCard";
import CompetitorSwitches from "./CompetitorSwitches";
import CompetitorDeleteDialog from "./CompetitorDeleteDialog";
// CHECKPOINT 14 D14.6: the Password panel is no longer mounted. The component file
// and its API route are left in place and untouched, per the owner's instruction to
// remove only the tab entry and its panel from this page.
import PageStatus from "../components/PageStatus";
import {
  createHttpCompetitorStore,
  importCompetitors,
  normalizeDomain,
  normalizeSearchKeywords,
  reconcileCompetitors,
  validateProfileLink,
} from "@/lib/competitorStore";
import { MAX_OWN_BRANDS } from "@/lib/ownBrands";
import { displayReportFilename } from "@/lib/reportFilename";
// RUN 11 / F-06: an expired session signs out, shared with the other pages.
import { loginRedirectPath } from "@/lib/sessionFetch";
import { useAccess } from "../components/AccessContext";
import { can } from "@/lib/access";
import { DEFAULT_DURATION_LIMIT_TEXT } from "@/lib/durationLimit";

// P4.1 STEP 2: which platform a competitor row link field belongs to.
const LINK_FIELD_PLATFORMS = {
  instagram_handle: "instagram",
  tiktok_handle: "tiktok",
  facebook_url: "facebook",
  youtube_url: "youtube",
};


const DEFAULT_MODEL_ROUTING = {
  visionModel: "Not set (backend default)",
  transcribeModel: "Not set (uses the vision model)",
  fallbackPolicy: "Single key, retried with backoff; a 402/429 stops the batch",
  monthlyBudgetEnforced: false,
};

const EMPTY_KEYS = {
  gemini: {
    GEMINI_API_KEY_VIDEO: "",
  },
  supabase: {
    SUPABASE_URL: "",
    SUPABASE_SERVICE_ROLE_KEY: "",
    SUPABASE_ANON_KEY: "",
  },
  acrcloud: {
    ACRCLOUD_HOST: "",
    ACRCLOUD_ACCESS_KEY: "",
    ACRCLOUD_ACCESS_SECRET: "",
  },
  rapidapi: {
    RAPIDAPI_KEY: "",
  },
  youtube: {
    YOUTUBE_API_KEY: "",
  },
  apify: {
    APIFY_API_TOKEN_INSTAGRAM_1: "",
    APIFY_API_TOKEN_INSTAGRAM_2: "",
    APIFY_API_TOKEN_TIKTOK_1: "",
    APIFY_API_TOKEN_TIKTOK_2: "",
    APIFY_API_TOKEN_YOUTUBE_1: "",
    APIFY_API_TOKEN_YOUTUBE_2: "",
    APIFY_API_TOKEN_FACEBOOK_1: "",
    APIFY_API_TOKEN_FACEBOOK_2: "",
    APIFY_API_TOKEN_META_ADS_1: "",
    APIFY_API_TOKEN_META_ADS_2: "",
    APIFY_API_TOKEN_TIKTOK_ADS_1: "",
    APIFY_API_TOKEN_TIKTOK_ADS_2: "",
    APIFY_API_TOKEN_RESERVE_1: "",
    APIFY_API_TOKEN_RESERVE_2: "",
    APIFY_API_TOKEN_TRENDS_1: "",
    APIFY_API_TOKEN_TRENDS_2: "",
  },
};
/**
 * P5.2 STEP 1: what the "Search keywords" field shows.
 *
 * A saved list is joined for display, and a value the user is still typing is shown exactly
 * as typed (normalising on every keystroke would delete a word before it is finished).
 */
function searchKeywordsValue(value) {
  if (Array.isArray(value)) return value.join(", ");
  return String(value ?? "");
}



// RUN 11 / F-01: the page must never replace its state with an API body.
//
// It used to call setSettingsData(sData) wholesale and then read
// settingsData.brand.prohibitedClaims, so ANY partial or wrong-shaped response (a
// partial deploy, a new field, an RLS hiccup, a 200 with {}) threw a TypeError and the
// whole route fell to the error boundary. These defaults are the single source for a
// usable form; server values only ever overlay them.
export const DEFAULT_SETTINGS = {
  brand: {
    prohibitedClaims: "cure, permanent cure, 100% cure cystic acne, clinical medicine, instant overnight cure",
    mandatoryCta: `Shop at ${BRAND.domain}, Link in bio, Available in all stores`,
    transformationDisclaimer: "Individual results may vary. For external cosmetic use only.",
  },
  platforms: {
    hookWindowSec: 3.0,
    minSceneChanges: 2,
    targetLufs: "-14.0 LUFS",
    voiceMusicHeadroom: "+6.0 dB",
    tiktokMaxDuration: DEFAULT_DURATION_LIMIT_TEXT,
    reelsMaxDuration: DEFAULT_DURATION_LIMIT_TEXT,
    shortsMaxDuration: DEFAULT_DURATION_LIMIT_TEXT,
    facebookMaxDuration: DEFAULT_DURATION_LIMIT_TEXT,
  },
  cost: {
    dailySpendCap: 20.0,
    monthlyBudgetCeiling: 50.0,
    primaryVisionModel: "gemini-3.1-pro-preview",
    transcriptionProvider: "Gemini 3.1 Pro (GEMINI_MODEL_TRANSCRIBE)",
    fallbackPolicy: "Single GEMINI_API_KEY_VIDEO, retried with backoff",
  },
};

const isPlainObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/**
 * Overlay the server's sections on the defaults, one level deep.
 *
 * A section that is missing, null, an array or a scalar keeps its defaults, and an
 * individual field keeps its default when the server sends the wrong type. Returns
 * { data, shapeProblems } so the caller can show an honest banner instead of guessing.
 */
export function mergeSettings(serverValue) {
  const problems = [];
  if (!isPlainObject(serverValue)) {
    if (serverValue !== undefined && serverValue !== null) {
      problems.push("The settings response was not an object.");
    }
    return { data: DEFAULT_SETTINGS, shapeProblems: problems };
  }

  const merged = {};
  for (const [section, defaults] of Object.entries(DEFAULT_SETTINGS)) {
    const incoming = serverValue[section];
    if (incoming === undefined) {
      merged[section] = defaults;
      continue;
    }
    if (!isPlainObject(incoming)) {
      problems.push(`The "${section}" settings were not an object; defaults are shown.`);
      merged[section] = defaults;
      continue;
    }
    const sectionResult = { ...defaults };
    for (const [field, fallback] of Object.entries(defaults)) {
      const value = incoming[field];
      if (value === undefined) continue;
      const sameType = typeof value === typeof fallback;
      if (!sameType) {
        problems.push(`"${section}.${field}" had an unexpected type; the default is shown.`);
        continue;
      }
      sectionResult[field] = value;
    }
    merged[section] = sectionResult;
  }
  return { data: merged, shapeProblems: problems };
}

/**
 * RUN 11 / F-01 follow-up: the route also returns `modelRouting`, which is NOT part of
 * the editable sections. mergeSettings() only walks DEFAULT_SETTINGS, so it must be
 * carried through explicitly or the Cost tab would silently fall back to
 * "Not set (backend default)".
 */
export function mergeSettingsWithRouting(serverValue) {
  const { data, shapeProblems } = mergeSettings(serverValue);
  const routing = isPlainObject(serverValue) && isPlainObject(serverValue.modelRouting)
    ? serverValue.modelRouting
    : null;
  return {
    data: routing ? { ...data, modelRouting: routing } : data,
    shapeProblems,
  };
}

export default function SettingsPage() {
  // CHECKPOINT 14 D14.6: the section is always one that still exists. The page has
  // no ?tab= reader, so a stale deep link could only ever have selected a tab by a
  // future addition; this guard means any unknown id (including the removed
  // "password") falls back to the first tab instead of rendering an empty panel.
  const KNOWN_SECTIONS = ["brand", "platforms", "trends", "integrations", "cost"];
  const [activeSection, setActiveSection] = useState("brand");
  // API Keys & Secrets and Cost & Budget are IT-only once department access is on.
  const canAdminSettings = can(useAccess(), "settings_admin");
  const [isKeysUnlocked, setIsKeysUnlocked] = useState(false);
  const [adminPassword, setAdminPassword] = useState("");
  const [passwordInput, setPasswordInput] = useState("");
  const [passwordError, setPasswordError] = useState(null);
  const [isUnlocking, setIsUnlocking] = useState(false);
  const [showPasswordInput, setShowPasswordInput] = useState(false);
  const [failedAttempts, setFailedAttempts] = useState(0);
  const [lockedUntil, setLockedUntil] = useState(null);
  const [lockoutRemaining, setLockoutRemaining] = useState(0);
  const [showIntegrationsTab, setShowIntegrationsTab] = useState(false);

  const [savedNotice, setSavedNotice] = useState(false);
  const [saveError, setSaveError] = useState(null);
  const [isSaving, setIsSaving] = useState(false);
  // RUN 11 / F-01: complete defaults, never a bare API body. A partial or failed load
  // shows a banner and keeps every field usable.
  const [settingsData, setSettingsData] = useState(DEFAULT_SETTINGS);
  const [settingsLoadError, setSettingsLoadError] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [competitors, setCompetitors] = useState([]);
  // P20: Our brands are a separate block; they never enter the tracked state above.
  const [ownBrands, setOwnBrands] = useState([]);
  const [ownSaving, setOwnSaving] = useState(false);
  const [ownError, setOwnError] = useState(null);
  const [ownNotice, setOwnNotice] = useState(null);
  // P4.4: competitor rows save themselves (debounced, one row at a time); the
  // Save Changes button below only saves API keys and the other settings.
  const [competitorStatus, setCompetitorStatus] = useState({});
  const [competitorNotice, setCompetitorNotice] = useState(null);
  const competitorStoreRef = useRef(null);
  const competitorTimersRef = useRef(new Map());
  const competitorPendingRef = useRef(new Set());
  // P24: stable row identity and a ref per row so "already exists" can focus it.
  const competitorRefs = useRef(new Map());
  const rowKey = (row) => String(row?._key || row?.id || "");

  // P4.3: the Costs tab reads usage_events through /api/settings/costs.
  const [costSummary, setCostSummary] = useState(null);
  const [costError, setCostError] = useState(null);
  const importFileRef = useRef(null);

  const [revealed, setRevealed] = useState({});
  const [youtubeKeyTest, setYoutubeKeyTest] = useState(null);
  const [youtubeKeyTesting, setYoutubeKeyTesting] = useState(false);


  const [keysData, setKeysData] = useState(EMPTY_KEYS);
  const [dirtyKeys, setDirtyKeys] = useState(() => new Set());

  useEffect(() => {
    if (typeof window !== "undefined" && window.__qc_admin_unlocked) {
      setShowIntegrationsTab(true);
    }
    const onAdminUnlocked = () => setShowIntegrationsTab(true);
    window.addEventListener("qc-admin-unlocked", onAdminUnlocked);
    return () => {
      window.removeEventListener("qc-admin-unlocked", onAdminUnlocked);
      if (typeof window !== "undefined") {
        window.__qc_admin_unlocked = false;
      }
    };
  }, []);

  useEffect(() => {
    if (!lockedUntil) {
      setLockoutRemaining(0);
      return;
    }
    const updateCountdown = () => {
      const remaining = Math.max(0, Math.ceil((lockedUntil - Date.now()) / 1000));
      setLockoutRemaining(remaining);
      if (remaining === 0) {
        setLockedUntil(null);
      }
    };
    updateCountdown();
    const interval = setInterval(updateCountdown, 1000);
    return () => clearInterval(interval);
  }, [lockedUntil]);

  // RUN 15 / F2-03: a HARD-FAILED load (non-OK response, unparseable body, or a network
  // error) must not be saveable. Save posts the whole settings object and the API
  // spreads each section over the stored rules, so saving after a failed load replaced
  // the real brand rules with these hard-coded defaults. The PARTIAL-SHAPE case is
  // different and stays saveable: defaults only fill the fields the server omitted, and
  // the banner lists exactly which ones.
  const [settingsLoadFailed, setSettingsLoadFailed] = useState(false);
  const loadSettings = useCallback(async () => {
    setSettingsLoadFailed(false);
    let settingsRes;
    try {
      settingsRes = await fetch("/api/settings", { cache: "no-store" });
    } catch {
      // No response at all: nothing was read, so nothing may be written back.
      setSettingsData(DEFAULT_SETTINGS);
      setSettingsLoadFailed(true);
      setSettingsLoadError({
        message: "The settings could not be loaded. Reload them before saving, so a save cannot overwrite what is stored.",
        problems: [],
      });
      return;
    }
    if (settingsRes.status === 401) {
      // RUN 11 / F-06: an expired session signs out instead of showing a data error.
      window.location.assign(loginRedirectPath("/settings"));
      return;
    }
    if (!settingsRes.ok) {
      setSettingsData(DEFAULT_SETTINGS);
      setSettingsLoadFailed(true);
      setSettingsLoadError({
        message: "The settings could not be loaded. Reload them before saving, so a save cannot overwrite what is stored.",
        problems: [],
      });
      return;
    }
    // RUN 11 / F-01: parse defensively and merge over the defaults.
    let sData = null;
    try {
      sData = await settingsRes.json();
    } catch {
      sData = null;
    }
    if (sData === null) {
      setSettingsData(DEFAULT_SETTINGS);
      setSettingsLoadFailed(true);
      setSettingsLoadError({
        message: "The settings could not be read. Reload them before saving, so a save cannot overwrite what is stored.",
        problems: [],
      });
      return;
    }
    const { data, shapeProblems } = mergeSettingsWithRouting(sData);
    setSettingsData(data);
    setSettingsLoadError(
      shapeProblems.length
        ? {
          message: "Some settings were missing or the wrong shape. The defaults are shown for those fields.",
          problems: shapeProblems,
        }
        : null,
    );
  }, []);

  useEffect(() => {
    async function loadInitialData() {
      // The settings themselves first: its failure state decides whether Save works.
      await loadSettings();
      if (!canAdminSettings) return;
      try {
        const [compRes, ownRes] = await Promise.all([
          fetch("/api/settings/competitors"),
          fetch("/api/settings/competitors?scope=own", { cache: "no-store" }),
        ]);
        if (compRes.ok) {
          const cData = await compRes.json();
          if (Array.isArray(cData)) {
            // P24: each loaded row keeps its server id as the stable DOM key.
            setCompetitors(cData.map((row) => ({ ...row, _key: row._key || row.id })));
          }
        }
        if (ownRes.ok) {
          const ownData = await ownRes.json();
          if (Array.isArray(ownData)) setOwnBrands(ownData);
        }
        try {
          const costRes = await fetch("/api/settings/costs", { cache: "no-store" });
          const cData = await costRes.json();
          if (costRes.ok && !cData.error) setCostSummary(cData);
          else setCostError(cData.error || "Unable to load usage costs");
        } catch (costErr) {
          setCostError(costErr.message || "Unable to load usage costs");
        }
      } catch (err) {}
    }
    loadInitialData();
  }, [loadSettings, canAdminSettings]);

  const handleUnlock = async (e) => {
    if (e) e.preventDefault();
    if (lockedUntil && Date.now() < lockedUntil) {
      return;
    }
    if (!passwordInput.trim()) {
      setPasswordError("Please enter the admin password.");
      return;
    }

    setIsUnlocking(true);
    setPasswordError(null);

    try {
      const res = await fetch("/api/settings/keys", {
        headers: {
          "x-admin-key": passwordInput.trim(),
        },
      });
      let data = { unlocked: false };
      if (!res.ok) {
        const outcome = unlockOutcome(res.status, res.headers.get("Retry-After"));
        if (outcome.kind !== "wrong") throw new Error(outcome.message);
      } else {
        data = await res.json();
      }

      if (data.unlocked) {
        setKeysData({
          gemini: { ...EMPTY_KEYS.gemini, ...data.gemini },
          acrcloud: { ...EMPTY_KEYS.acrcloud, ...data.acrcloud },
          rapidapi: { ...EMPTY_KEYS.rapidapi, ...data.rapidapi },
          youtube: { ...EMPTY_KEYS.youtube, ...data.youtube },
          apify: { ...EMPTY_KEYS.apify, ...data.apify },
        });
        setIsKeysUnlocked(true);
        setDirtyKeys(new Set());
        // The key just verified is kept in memory for this unlocked session only, so a
        // save does not ask for it again. Lock, sign-out or leaving the page clears it.
        setAdminPassword(passwordInput.trim());
        setPasswordInput("");
        setPasswordError(null);
        setFailedAttempts(0);
        setLockedUntil(null);
      } else {
        const nextAttempts = failedAttempts + 1;
        setFailedAttempts(nextAttempts);
        if (nextAttempts >= 3) {
          setLockedUntil(Date.now() + 30000);
          setPasswordError("Too many failed attempts. Locked out for 30 seconds.");
        } else {
          setPasswordError(`Incorrect password. ${3 - nextAttempts} attempt(s) remaining.`);
        }
      }
    } catch (err) {
      setPasswordError(err.message || "Failed to authenticate.");
    } finally {
      setIsUnlocking(false);
    }
  };

  const handleLock = (nextSection = "brand") => {
    const targetSection = typeof nextSection === "string" ? nextSection : "brand";
    setIsKeysUnlocked(false);
    setAdminPassword("");
    setPasswordInput("");
    setPasswordError(null);
    setKeysData(EMPTY_KEYS);
    setDirtyKeys(new Set());
    setShowIntegrationsTab(false);
    if (typeof window !== "undefined") {
      window.__qc_admin_unlocked = false;
    }
    setActiveSection(KNOWN_SECTIONS.includes(targetSection) ? targetSection : "brand");
  };

  const handleExportCompetitors = () => {
    const exportData = competitors.map(({ id, cleared, ...rest }) => rest);
    const blob = new Blob([JSON.stringify(exportData, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${BRAND.isDefault ? "cosmetics" : BRAND.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-competitors-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const competitorStore = () => {
    if (!competitorStoreRef.current) {
      competitorStoreRef.current = createHttpCompetitorStore();
    }
    return competitorStoreRef.current;
  };

  const setCompetitorRowState = (id, state, message = null) => {
    setCompetitorStatus((prev) => ({ ...prev, [id]: { state, message } }));
  };

  const showCompetitorNotice = (message, isError = false) => {
    setCompetitorNotice({ message, isError });
    setTimeout(() => setCompetitorNotice(null), 5000);
  };

  const refreshCompetitors = async (protectedIds = []) => {
    const rows = await competitorStore().list();
    setCompetitors((current) => reconcileCompetitors(rows, current, new Set(protectedIds)));
    return rows;
  };

  const persistCompetitorRow = async (row) => {
    const id = rowKey(row);
    competitorPendingRef.current.add(id);
    setCompetitorRowState(id, "saving");
    try {
      const result = await competitorStore().save([row]);
      // P24: a named row with no links writes nothing; never claim "Saved".
      if (Number(result?.rowsWritten) === 0) {
        setCompetitorRowState(id, "error", "Not saved: add a website or at least one platform link. To remove this brand, use Delete.");
        return;
      }
      setCompetitorRowState(id, "saved");
      // Re-read the table so a row keeps its real Supabase id (needed by DELETE).
      await refreshCompetitors([id]);
    } catch (err) {
      setCompetitorRowState(id, "error", err.message || "Save failed");
    } finally {
      competitorPendingRef.current.delete(id);
    }
  };

  const scheduleCompetitorSave = (row) => {
    const id = rowKey(row);
    const timers = competitorTimersRef.current;
    if (timers.has(id)) clearTimeout(timers.get(id));
    if (!String(row.name || "").trim()) {
      setCompetitorRowState(id, "draft");
      return;
    }
    competitorPendingRef.current.add(id);
    setCompetitorRowState(id, "pending");
    timers.set(
      id,
      setTimeout(() => {
        timers.delete(id);
        competitorPendingRef.current.delete(id);
        persistCompetitorRow(row);
      }, 700),
    );
  };

  const updateCompetitorRow = (idx, patch) => {
    setCompetitors((prev) => {
      const next = [...prev];
      const merged = { ...next[idx], ...patch };
      // P24: a second row with the same brand name is not allowed; point at the existing
      // one instead of silently creating a duplicate.
      if (Object.prototype.hasOwnProperty.call(patch, "name")) {
        const wanted = String(patch.name ?? "").trim().replace(/\s+/g, " ").toLowerCase();
        const duplicate = wanted
          ? prev.find((entry, index) => index !== idx && String(entry?.name || "").trim().replace(/\s+/g, " ").toLowerCase() === wanted)
          : null;
        if (duplicate) {
          const message = `${String(patch.name).trim()} already exists`;
          setCompetitorRowState(rowKey(merged), "error", message);
          const target = competitorRefs.current.get(rowKey(duplicate));
          if (target) target.focus();
          return prev;
        }
      }
      next[idx] = merged;
      // P4.1 STEP 2: a link that belongs to another platform is refused here and
      // never reaches the route (which refuses it again server-side).
      const linkField = Object.keys(patch).find((key) => LINK_FIELD_PLATFORMS[key]);
      if (linkField) {
        const result = validateProfileLink(LINK_FIELD_PLATFORMS[linkField], patch[linkField]);
        if (!result.ok) {
          setCompetitorRowState(rowKey(merged), "error", result.error);
          return next;
        }
        // P6 STEP 1d: a bare YouTube @handle is stored as its canonical channel URL.
        if (linkField === "youtube_url") merged.youtube_url = result.url;
      }
      // P5 STEP 1: the website is its own field and is normalised before it is saved.
      if (Object.prototype.hasOwnProperty.call(patch, "website_domain")) {
        const raw = String(patch.website_domain ?? "").trim();
        if (raw && !normalizeDomain(raw)) {
          setCompetitorRowState(
            rowKey(merged),
            "error",
            "Enter a website domain like brand.lk (no https://, no /path)",
          );
          return next;
        }
        merged.website_domain = normalizeDomain(raw) || "";
      }
      // An emptied field is sent as an explicit removal; a field that is merely absent is not.
      const clearable = linkField || (Object.prototype.hasOwnProperty.call(patch, "website_domain") ? "website_domain" : null);
      if (clearable) {
        const cleared = new Set(merged.cleared || []);
        if (String(merged[clearable] ?? "").trim()) cleared.delete(clearable);
        else cleared.add(clearable);
        merged.cleared = [...cleared];
      }
      scheduleCompetitorSave(merged);
      return next;
    });
  };

  const reloadOwnBrands = async () => {
    const response = await fetch("/api/settings/competitors?scope=own", { cache: "no-store" });
    if (!response.ok) return;
    const rows = await response.json();
    if (Array.isArray(rows)) setOwnBrands(rows);
  };

  const addOwnBrand = () => {
    if (ownBrands.length >= MAX_OWN_BRANDS) return;
    setOwnBrands((prev) => [...prev, {
      id: crypto.randomUUID(), name: "", instagram_handle: "", tiktok_handle: "",
      facebook_url: "", youtube_url: "", website_domain: "", active: 1, is_own: true,
    }]);
  };

  const updateOwnBrand = (idx, patch) => {
    setOwnBrands((prev) => prev.map((row, index) => {
      if (index !== idx) return row;
      const merged = { ...row, ...patch };
      // Same rule as the competitor rows: an emptied field is an explicit removal.
      const field = Object.keys(patch).find((key) => key === "website_domain" || LINK_FIELD_PLATFORMS[key]);
      if (field) {
        const cleared = new Set(merged.cleared || []);
        if (String(merged[field] ?? "").trim()) cleared.delete(field);
        else cleared.add(field);
        merged.cleared = [...cleared];
      }
      return merged;
    }));
  };

  const saveOwnBrands = async () => {
    setOwnSaving(true);
    setOwnError(null);
    try {
      const response = await fetch("/api/settings/competitors", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope: "own", competitors: ownBrands }),
      });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || "Could not save Our brands");
      setOwnNotice("Our brands saved");
      setTimeout(() => setOwnNotice(null), 5000);
      await reloadOwnBrands();
    } catch (err) {
      setOwnError(err.message);
    } finally {
      setOwnSaving(false);
    }
  };

  // A saved competitor is deleted forever (with all its data), so the button only opens
  // the confirmation. An empty draft row has nothing to lose and goes straight away.
  const requestDeleteCompetitor = (idx) => {
    const row = competitors[idx];
    if (!row) return;
    if (!String(row.name || "").trim()) {
      handleDeleteCompetitor(idx);
      return;
    }
    setDeleteTarget({ idx, row });
  };

  const confirmDeleteCompetitor = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    try {
      const index = competitors.findIndex((entry) => entry.id === deleteTarget.row.id);
      await handleDeleteCompetitor(index >= 0 ? index : deleteTarget.idx);
    } finally {
      setDeleteBusy(false);
      setDeleteTarget(null);
    }
  };

  const handleDeleteCompetitor = async (idx) => {
    const row = competitors[idx];
    if (!row) return;
    const id = row.id;
    const timers = competitorTimersRef.current;
    if (timers.has(id)) {
      clearTimeout(timers.get(id));
      timers.delete(id);
    }
    setCompetitors((prev) => prev.filter((_, i) => i !== idx));
    if (!String(row.name || "").trim()) return;
    try {
      await competitorStore().remove(id);
      setCompetitorStatus((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    } catch (err) {
      showCompetitorNotice(`Delete failed: ${err.message}`, true);
      await refreshCompetitors().catch(() => {});
    }
  };

  const handleImportCompetitors = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async (ev) => {
      try {
        // P4.4: the import writes to Supabase immediately; no Save button needed.
        const result = await importCompetitors(competitorStore(), competitors, String(ev.target.result || ""));
        setCompetitors(result.competitors);
        showCompetitorNotice(result.message);
        setSaveError(null);
      } catch (err) {
        showCompetitorNotice(`Import failed: ${err.message}`, true);
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  const handleTabClick = (tabId) => {
    // A removed or unknown section can never leave the page on an empty panel.
    setActiveSection(KNOWN_SECTIONS.includes(tabId) ? tabId : "brand");
  };

  const testYoutubeKey = async () => {
    if (!adminPassword.trim()) {
      setYoutubeKeyTest({ ok: false, message: "Unlock API Keys first to test the key." });
      return;
    }
    setYoutubeKeyTesting(true);
    setYoutubeKeyTest(null);
    try {
      const res = await fetch("/api/settings/keys/test-youtube", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-key": adminPassword.trim() },
        body: JSON.stringify({ key: keysData.youtube?.YOUTUBE_API_KEY || "" }),
      });
      const json = await res.json().catch(() => ({}));
      setYoutubeKeyTest(res.ok ? json : { ok: false, message: json.error || "Test failed." });
    } catch {
      setYoutubeKeyTest({ ok: false, message: "Could not run the test. Try again." });
    } finally {
      setYoutubeKeyTesting(false);
    }
  };

  const toggleReveal = (field) => {
    setRevealed((prev) => ({ ...prev, [field]: !prev[field] }));
  };

  const updateSetting = (section, field, value) => {
    setSettingsData((prev) => ({
      ...prev,
      [section]: {
        ...prev[section],
        [field]: value,
      },
    }));
  };

  const updateKeyField = (group, field, value) => {
    setKeysData((prev) => ({
      ...prev,
      [group]: {
        ...prev[group],
        [field]: value,
      },
    }));
    setDirtyKeys((previous) => new Set(previous).add(`${group}.${field}`));
  };

  const handleSave = async () => {
    // F2-03: nothing was read, so nothing may be written back over the stored rules.
    if (settingsLoadFailed) {
      setSaveError("Reload the settings before saving.");
      return;
    }
    setIsSaving(true);
    setSaveError(null);
    try {
      const res = await fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(canAdminSettings
          ? settingsData
          : { brand: settingsData.brand, platforms: settingsData.platforms }),
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        const detail = errJson.requestId ? ` (request ${errJson.requestId})` : "";
        throw new Error(`${errJson.error || "Failed to save settings"}${detail}`);
      }

      if (isKeysUnlocked && dirtyKeys.size > 0) {
        const dirtyPayload = {};
        for (const entry of dirtyKeys) {
          const [group, field] = entry.split(".");
          dirtyPayload[group] ||= {};
          dirtyPayload[group][field] = keysData[group][field];
        }
        const keysRes = await fetch("/api/settings/keys", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-admin-key": adminPassword.trim(),
          },
          body: JSON.stringify(dirtyPayload),
        });
        if (!keysRes.ok) {
          const keysErr = await keysRes.json().catch(() => ({}));
          throw new Error(keysErr.error || "Failed to save API keys");
        }
        setKeysData((current) => maskSavedKeyUpdates(current, dirtyKeys));
        setRevealed({});
        setDirtyKeys(new Set());
      }

      // P4.4: competitors save themselves per row (see scheduleCompetitorSave),
      // so the Save button only covers settings and API keys.
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 3000);
    } catch (err) {
      setSaveError(err.message || "Failed to save changes");
      setTimeout(() => setSaveError(null), 5000);
    } finally {
      setIsSaving(false);
    }
  };

  const navItems = [
    { id: "brand", label: "Brand Safety Rules", icon: Shield },
    { id: "platforms", label: "Platform Thresholds", icon: Sliders },
    { id: "trends", label: "Trends Sources", icon: Flame },
    ...(showIntegrationsTab && canAdminSettings
      ? [{ id: "integrations", label: "API Keys & Secrets", icon: Key, badge: isKeysUnlocked ? "Admin (Unlocked)" : "Protected" }]
      : []),
    ...(canAdminSettings ? [{ id: "cost", label: "Cost & Budget Guardrails", icon: DollarSign }] : []),
    // CHECKPOINT 14 D14.6: the "Password" tab is removed. Nothing in the app links
    // to it, redirects into it, or forces a password change — see the report's
    // reference search. The panel component and its API route are untouched; only
    // the entry and its render are gone, so the password can now only be changed
    // from the Supabase dashboard.
  ];

  // P19: real, read-only routing values (never a stored preference).
  const modelRouting = settingsData.modelRouting || DEFAULT_MODEL_ROUTING;

  return (
    <div>
      {/* RUN 15 / F2-12: one always-present polite status line, fed by the states
          that already drive the saved/error notices below. */}
      <PageStatus
        message={
          settingsLoadFailed ? "Settings load failed"
            : saveError ? "Settings save failed"
              : savedNotice ? "Settings saved"
                : "Settings ready"
        }
      />
      {/* RUN 11 / F-01: a failed or partial load is visible and the page stays usable.
          role=alert so a screen reader announces it; never the raw server text. */}
      {settingsLoadError && (
        <div
          data-testid="settings-load-error"
          role="alert"
          style={{
            marginBottom: "20px",
            padding: "12px 14px",
            borderRadius: "10px",
            background: "rgba(245, 158, 11, 0.10)",
            border: "1px solid rgba(245, 158, 11, 0.40)",
            color: "var(--recommended)",
            fontSize: "13px",
            lineHeight: 1.5,
          }}
        >
          <strong style={{ display: "block", marginBottom: "2px" }}>
            {settingsLoadError.message}
          </strong>
          {settingsLoadError.problems?.length > 0 && (
            <ul style={{ margin: "6px 0 0 18px", padding: 0 }}>
              {settingsLoadError.problems.map((problem) => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          )}
          {/* F2-03: a hard-failed load has nothing safe to write back. Offer a way to
              re-read instead of leaving Save available over hard-coded defaults. */}
          {settingsLoadFailed && (
            <button
              type="button"
              onClick={() => loadSettings()}
              style={{
                marginTop: "10px",
                padding: "6px 14px",
                borderRadius: "7px",
                background: "rgba(255,255,255,0.06)",
                border: "1px solid rgba(245, 158, 11, 0.5)",
                color: "var(--recommended)",
                fontSize: "12px",
                fontWeight: "700",
                cursor: "pointer",
              }}
            >
              Retry
            </button>
          )}
        </div>
      )}
      <div style={{ marginBottom: "28px", display: "flex", flexWrap: "wrap", gap: "12px", justifyContent: "space-between", alignItems: "flex-start" }}>
        <div>
          <h1 style={{ fontSize: "28px", fontWeight: "800", letterSpacing: "-0.5px" }}>System & Brand Settings</h1>
          <p style={{ color: "var(--text-secondary)", fontSize: "14px", marginTop: "4px" }}>
            Central configuration for brand safety rules, platform guidelines, and spending caps.
          </p>
        </div>
        {isKeysUnlocked && (
          <button
            onClick={handleLock}
            style={{
              display: "flex",
              alignItems: "center",
              gap: "6px",
              padding: "8px 14px",
              borderRadius: "8px",
              background: "rgba(239, 68, 68, 0.1)",
              border: "1px solid rgba(239, 68, 68, 0.3)",
              color: "#ef4444",
              fontSize: "12px",
              fontWeight: "600",
              cursor: "pointer",
              transition: "all 0.2s ease",
            }}
          >
            <Lock size={14} />
            <span>Lock Admin Mode</span>
          </button>
        )}
      </div>

      <div className="settings-shell">
        <div style={{ display: "flex", flexDirection: "column", gap: "6px", minWidth: 0 }}>
          {navItems.map((sec) => {
            const Icon = sec.icon;
            const isCurrent = activeSection === sec.id;
            return (
              <button
                key={sec.id}
                onClick={() => handleTabClick(sec.id)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  padding: "12px 16px",
                  borderRadius: "10px",
                  fontSize: "13px",
                  fontWeight: "600",
                  background: isCurrent ? "rgba(255,255,255,0.06)" : "transparent",
                  color: isCurrent ? "#fff" : "var(--text-secondary)",
                  border: isCurrent ? "1px solid var(--border-subtle)" : "1px solid transparent",
                  textAlign: "left",
                  cursor: "pointer",
                  transition: "all 0.2s ease",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                  <Icon size={16} />
                  <span>{sec.label}</span>
                </div>
                {sec.badge && (
                  <span
                    style={{
                      fontSize: "10px",
                      padding: "2px 6px",
                      borderRadius: "4px",
                      background: "rgba(239, 68, 68, 0.15)",
                      color: "#ef4444",
                      fontWeight: "700",
                    }}
                  >
                    {sec.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="glass-panel" style={{ padding: "28px", minWidth: 0, overflowWrap: "anywhere" }}>
          {activeSection === "brand" && (
            <div>
              <h3 style={{ fontSize: "18px", fontWeight: "700", marginBottom: "6px" }}>Brand Safety & Claim Rules</h3>
              <p style={{ fontSize: "13px", color: "var(--text-muted)", marginBottom: "24px" }}>
                Violations trigger automatic MUST-FIX flags and block prediction until resolved. Saved in real-time.
              </p>

              <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
                <div>
                  <label htmlFor="settings-brand-prohibited-claims" style={{ display: "block", fontSize: "12px", fontWeight: "700", marginBottom: "8px", color: "var(--text-secondary)" }}>
                    PROHIBITED MEDICAL & ACNE CLAIMS
                  </label>
                  <textarea
                    id="settings-brand-prohibited-claims"
                    value={settingsData.brand.prohibitedClaims}
                    onChange={(e) => updateSetting("brand", "prohibitedClaims", e.target.value)}
                    rows={3}
                    style={{
                      width: "100%",
                      padding: "12px",
                      borderRadius: "8px",
                      background: "rgba(0,0,0,0.3)",
                      border: "1px solid var(--border-subtle)",
                      color: "#fff",
                      fontSize: "13px",
                      fontFamily: "var(--font-mono)",
                    }}
                  />
                </div>

                <div>
                  <label htmlFor="settings-brand-mandatory-cta" style={{ display: "block", fontSize: "12px", fontWeight: "700", marginBottom: "8px", color: "var(--text-secondary)" }}>
                    MANDATORY CALL TO ACTION (CTA) OPTIONS
                  </label>
                  <input
                    id="settings-brand-mandatory-cta"
                    type="text"
                    value={settingsData.brand.mandatoryCta}
                    onChange={(e) => updateSetting("brand", "mandatoryCta", e.target.value)}
                    style={{
                      width: "100%",
                      padding: "12px",
                      borderRadius: "8px",
                      background: "rgba(0,0,0,0.3)",
                      border: "1px solid var(--border-subtle)",
                      color: "#fff",
                      fontSize: "13px",
                    }}
                  />
                </div>

                <div>
                  <label htmlFor="settings-brand-transformation-disclaimer" style={{ display: "block", fontSize: "12px", fontWeight: "700", marginBottom: "8px", color: "var(--text-secondary)" }}>
                    TRANSFORMATION & RESULTS DISCLAIMER
                  </label>
                  <input
                    id="settings-brand-transformation-disclaimer"
                    type="text"
                    value={settingsData.brand.transformationDisclaimer}
                    onChange={(e) => updateSetting("brand", "transformationDisclaimer", e.target.value)}
                    style={{
                      width: "100%",
                      padding: "12px",
                      borderRadius: "8px",
                      background: "rgba(0,0,0,0.3)",
                      border: "1px solid var(--border-subtle)",
                      color: "#fff",
                      fontSize: "13px",
                    }}
                  />
                </div>
              </div>
            </div>
          )}

          {activeSection === "platforms" && (
            <div>
              <h3 style={{ fontSize: "18px", fontWeight: "700", marginBottom: "6px" }}>Platform Thresholds</h3>
              <p style={{ fontSize: "13px", color: "var(--text-muted)", marginBottom: "24px" }}>
                Quality control parameters enforced in real-time across TikTok, Instagram Reels, and YouTube Shorts.
              </p>

              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))", gap: "20px" }}>
                <div style={{ padding: "16px", borderRadius: "10px", background: "rgba(255,255,255,0.02)", border: "1px solid var(--border-subtle)" }}>
                  <div style={{ fontSize: "13px", fontWeight: "700", marginBottom: "12px", color: "#fff" }}>Hook Timing & Retention</div>
                  <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                    <div>
                      <label htmlFor="settings-platform-hook-window" style={{ display: "block", fontSize: "11px", fontWeight: "600", color: "var(--text-muted)", marginBottom: "4px" }}>
                        Hook Window Cutoff (seconds)
                      </label>
                      <input
                        id="settings-platform-hook-window"
                        type="number"
                        value={settingsData.platforms.hookWindowSec}
                        step={0.5}
                        onChange={(e) => updateSetting("platforms", "hookWindowSec", parseFloat(e.target.value) || 0)}
                        style={{
                          width: "100%",
                          padding: "8px 12px",
                          borderRadius: "6px",
                          background: "rgba(0,0,0,0.3)",
                          border: "1px solid var(--border-subtle)",
                          color: "#fff",
                          fontSize: "13px",
                        }}
                      />
                    </div>
                    <div>
                      <label htmlFor="settings-platform-min-scene-changes" style={{ display: "block", fontSize: "11px", fontWeight: "600", color: "var(--text-muted)", marginBottom: "4px" }}>
                        Min Pacing Scene Changes / 10s
                      </label>
                      <input
                        id="settings-platform-min-scene-changes"
                        type="number"
                        value={settingsData.platforms.minSceneChanges}
                        onChange={(e) => updateSetting("platforms", "minSceneChanges", parseInt(e.target.value, 10) || 0)}
                        style={{
                          width: "100%",
                          padding: "8px 12px",
                          borderRadius: "6px",
                          background: "rgba(0,0,0,0.3)",
                          border: "1px solid var(--border-subtle)",
                          color: "#fff",
                          fontSize: "13px",
                        }}
                      />
                    </div>
                  </div>
                </div>

                <div style={{ padding: "16px", borderRadius: "10px", background: "rgba(255,255,255,0.02)", border: "1px solid var(--border-subtle)" }}>
                  <div style={{ fontSize: "13px", fontWeight: "700", marginBottom: "12px", color: "#fff" }}>Audio & Loudness Targets</div>
                  <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                    <div>
                      <label htmlFor="settings-platform-target-lufs" style={{ display: "block", fontSize: "11px", fontWeight: "600", color: "var(--text-muted)", marginBottom: "4px" }}>
                        Target Integrated Loudness (LUFS)
                      </label>
                      <input
                        id="settings-platform-target-lufs"
                        type="text"
                        value={settingsData.platforms.targetLufs}
                        onChange={(e) => updateSetting("platforms", "targetLufs", e.target.value)}
                        style={{
                          width: "100%",
                          padding: "8px 12px",
                          borderRadius: "6px",
                          background: "rgba(0,0,0,0.3)",
                          border: "1px solid var(--border-subtle)",
                          color: "#fff",
                          fontSize: "13px",
                        }}
                      />
                    </div>
                    <div>
                      <label htmlFor="settings-platform-voice-music-headroom" style={{ display: "block", fontSize: "11px", fontWeight: "600", color: "var(--text-muted)", marginBottom: "4px" }}>
                        Voice vs Music Min Headroom
                      </label>
                      <input
                        id="settings-platform-voice-music-headroom"
                        type="text"
                        value={settingsData.platforms.voiceMusicHeadroom}
                        onChange={(e) => updateSetting("platforms", "voiceMusicHeadroom", e.target.value)}
                        style={{
                          width: "100%",
                          padding: "8px 12px",
                          borderRadius: "6px",
                          background: "rgba(0,0,0,0.3)",
                          border: "1px solid var(--border-subtle)",
                          color: "#fff",
                          fontSize: "13px",
                        }}
                      />
                    </div>
                  </div>
                </div>

                <div style={{ padding: "16px", borderRadius: "10px", background: "rgba(255,255,255,0.02)", border: "1px solid var(--border-subtle)", gridColumn: "1 / -1" }}>
                  <div style={{ fontSize: "13px", fontWeight: "700", marginBottom: "4px", color: "#fff" }}>Maximum Recommended Reel Duration</div>
                  <p style={{ fontSize: "11px", color: "var(--text-muted)", margin: "0 0 12px" }}>Seconds or minutes, for example 180 or 3 min.</p>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 180px), 1fr))", gap: "12px" }}>
                    <div>
                      <label htmlFor="settings-platform-tiktok-duration" style={{ display: "block", fontSize: "11px", fontWeight: "600", color: "var(--text-muted)", marginBottom: "4px" }}>
                        TikTok (optimal 15-30s)
                      </label>
                      <input
                        id="settings-platform-tiktok-duration"
                        type="text"
                        value={settingsData.platforms.tiktokMaxDuration}
                        onChange={(e) => updateSetting("platforms", "tiktokMaxDuration", e.target.value)}
                        style={{
                          width: "100%",
                          padding: "8px 12px",
                          borderRadius: "6px",
                          background: "rgba(0,0,0,0.3)",
                          border: "1px solid var(--border-subtle)",
                          color: "#fff",
                          fontSize: "13px",
                        }}
                      />
                    </div>
                    <div>
                      <label htmlFor="settings-platform-reels-duration" style={{ display: "block", fontSize: "11px", fontWeight: "600", color: "var(--text-muted)", marginBottom: "4px" }}>
                        Instagram Reels
                      </label>
                      <input
                        id="settings-platform-reels-duration"
                        type="text"
                        value={settingsData.platforms.reelsMaxDuration}
                        onChange={(e) => updateSetting("platforms", "reelsMaxDuration", e.target.value)}
                        style={{
                          width: "100%",
                          padding: "8px 12px",
                          borderRadius: "6px",
                          background: "rgba(0,0,0,0.3)",
                          border: "1px solid var(--border-subtle)",
                          color: "#fff",
                          fontSize: "13px",
                        }}
                      />
                    </div>
                    <div>
                      <label htmlFor="settings-platform-shorts-duration" style={{ display: "block", fontSize: "11px", fontWeight: "600", color: "var(--text-muted)", marginBottom: "4px" }}>
                        YouTube Shorts
                      </label>
                      <input
                        id="settings-platform-shorts-duration"
                        type="text"
                        value={settingsData.platforms.shortsMaxDuration}
                        onChange={(e) => updateSetting("platforms", "shortsMaxDuration", e.target.value)}
                        style={{
                          width: "100%",
                          padding: "8px 12px",
                          borderRadius: "6px",
                          background: "rgba(0,0,0,0.3)",
                          border: "1px solid var(--border-subtle)",
                          color: "#fff",
                          fontSize: "13px",
                        }}
                      />
                    </div>
                    <div>
                      <label htmlFor="settings-platform-facebook-duration" style={{ display: "block", fontSize: "11px", fontWeight: "600", color: "var(--text-muted)", marginBottom: "4px" }}>
                        Facebook Reels
                      </label>
                      <input
                        id="settings-platform-facebook-duration"
                        type="text"
                        value={settingsData.platforms.facebookMaxDuration}
                        onChange={(e) => updateSetting("platforms", "facebookMaxDuration", e.target.value)}
                        style={{
                          width: "100%",
                          padding: "8px 12px",
                          borderRadius: "6px",
                          background: "rgba(0,0,0,0.3)",
                          border: "1px solid var(--border-subtle)",
                          color: "#fff",
                          fontSize: "13px",
                        }}
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeSection === "trends" && (
            <div>
              <h3 style={{ fontSize: "18px", fontWeight: "700", marginBottom: "6px" }}>Trends Sources</h3>
              <p style={{ fontSize: "13px", color: "var(--text-muted)", marginBottom: "24px" }}>
                The searches and charts the Trends page runs, per platform. Switch a source off to pause it, or
                delete it to remove it. Reels already found stay.
              </p>
              <TrendsSourcesCard />
            </div>
          )}

          {activeSection === "cost" && (
            <div>
              <h3 style={{ fontSize: "18px", fontWeight: "700", marginBottom: "6px" }}>Cost & Budget Guardrails</h3>
              <p style={{ fontSize: "13px", color: "var(--text-muted)", marginBottom: "24px" }}>
                Real-time API budget limits and automated cost protection safeguards.
              </p>

              {/* P4.3: live spend from the existing usage_events ledger */}
              <div style={{ padding: "16px", borderRadius: "10px", background: "rgba(255,255,255,0.02)", border: "1px solid var(--border-subtle)", marginBottom: "20px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px", flexWrap: "wrap", gap: "8px" }}>
                  <div style={{ fontSize: "12px", fontWeight: "700", color: "var(--text-muted)" }}>LIVE USAGE (usage_events)</div>
                  {costSummary?.budgetReached && (
                    <span style={{ fontSize: "11px", fontWeight: "700", padding: "3px 9px", borderRadius: "999px", background: "rgba(239, 68, 68, 0.15)", border: "1px solid rgba(239, 68, 68, 0.4)", color: "var(--must-fix)" }}>
                      Budget reached — new analyses are blocked
                    </span>
                  )}
                </div>

                {costError && (
                  <p style={{ fontSize: "12px", color: "var(--must-fix)" }}>{costError}</p>
                )}

                {!costSummary && !costError && (
                  <p style={{ fontSize: "12px", color: "var(--text-muted)" }}>Loading usage…</p>
                )}

                {costSummary && (
                  <>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "12px" }}>
                      <div>
                        <div style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "700" }}>TODAY</div>
                        <div style={{ fontSize: "18px", fontWeight: "800", color: "#fff" }}>${Number(costSummary.todayTotalUsd).toFixed(4)}</div>
                      </div>
                      <div>
                        <div style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "700" }}>THIS MONTH</div>
                        <div style={{ fontSize: "18px", fontWeight: "800", color: "#fff" }}>${Number(costSummary.monthTotalUsd).toFixed(4)}</div>
                      </div>
                      <div>
                        <div style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "700" }}>DAILY BUDGET</div>
                        <div style={{ fontSize: "18px", fontWeight: "800", color: costSummary.budgetReached ? "var(--must-fix)" : "#fff" }}>
                          ${Number(costSummary.dailyBudgetUsd).toFixed(2)}
                        </div>
                      </div>
                      <div>
                        <div style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "700" }}>REMAINING TODAY</div>
                        <div style={{ fontSize: "18px", fontWeight: "800", color: "#fff" }}>${Number(costSummary.remainingUsd).toFixed(4)}</div>
                      </div>
                    </div>

                    <div style={{ marginTop: "16px" }}>
                      <div style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", marginBottom: "8px" }}>PER VIDEO (THIS MONTH)</div>
                      {(costSummary.perVideo || []).length === 0 ? (
                        <p style={{ fontSize: "12px", color: "var(--text-muted)" }}>No usage recorded this month.</p>
                      ) : (
                        <div style={{ overflowX: "auto" }}>
                          {/* tableLayout: fixed + a colgroup keeps JOB/CALLS/COST at a
                              predictable width: auto layout let a long, unbreakable
                              filename take the space and wrapped "$0.5261" onto two
                              lines. minWidth makes a narrow screen scroll this box
                              instead of crushing the numeric columns. */}
                          <table style={{ width: "100%", minWidth: "560px", tableLayout: "fixed", borderCollapse: "collapse", fontSize: "12px" }}>
                            <colgroup>
                              <col />
                              <col style={{ width: "96px" }} />
                              <col style={{ width: "72px" }} />
                              <col style={{ width: "96px" }} />
                            </colgroup>
                            <thead>
                              <tr>
                                {["VIDEO", "JOB", "CALLS", "COST"].map((label) => (
                                  <th
                                    key={label}
                                    style={{
                                      textAlign: label === "CALLS" || label === "COST" ? "right" : "left",
                                      padding: "6px 12px", fontSize: "10px", letterSpacing: "0.06em", color: "var(--text-muted)",
                                      whiteSpace: "nowrap",
                                    }}
                                  >{label}</th>
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {(costSummary.perVideo || []).slice(0, 10).map((row) => (
                                <tr key={row.jobId} style={{ borderTop: "1px solid var(--border-subtle)" }}>
                                  {/* The stored name carries the upload UUID as a prefix;
                                      only the display name is cleaned here. */}
                                  <td
                                    title={displayReportFilename(row.filename)}
                                    style={{ padding: "7px 12px", color: "#fff", fontWeight: "600", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                                  >{displayReportFilename(row.filename)}</td>
                                  <td style={{ padding: "7px 12px", color: "var(--text-muted)", fontFamily: "monospace", fontSize: "11px", whiteSpace: "nowrap" }}>{String(row.jobId).slice(0, 8)}</td>
                                  <td style={{ padding: "7px 12px", color: "var(--text-secondary)", whiteSpace: "nowrap", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>{row.calls}</td>
                                  <td style={{ padding: "7px 12px", color: "var(--text-secondary)", whiteSpace: "nowrap", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>${Number(row.costUsd).toFixed(4)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>

              <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))", gap: "16px" }}>
                  <div style={{ padding: "16px", borderRadius: "10px", background: "rgba(255,255,255,0.02)", border: "1px solid var(--border-subtle)" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
                      <div style={{ fontSize: "12px", fontWeight: "700", color: "var(--text-muted)" }}>DAILY HARD SPEND CAP</div>
                      <span style={{ fontSize: "11px", color: "#10b981", fontWeight: "600" }}>Live Synced</span>
                    </div>
                    <div style={{ display: "flex", alignItems: "baseline", gap: "6px", marginBottom: "10px" }}>
                      <span style={{ fontSize: "24px", fontWeight: "800", color: "#10b981" }}>
                        ${Number(settingsData.cost.dailySpendCap || 0).toFixed(2)}
                      </span>
                      <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>/ day</span>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                      <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>Limit ($):</span>
                      <input
                        aria-label="Daily hard spend cap in US dollars"
                        type="number"
                        step="0.5"
                        min="1"
                        value={settingsData.cost.dailySpendCap}
                        onChange={(e) => updateSetting("cost", "dailySpendCap", parseFloat(e.target.value) || 0)}
                        style={{
                          width: "110px",
                          padding: "6px 10px",
                          borderRadius: "6px",
                          background: "rgba(0,0,0,0.3)",
                          border: "1px solid var(--border-subtle)",
                          color: "#fff",
                          fontSize: "13px",
                          fontWeight: "600",
                        }}
                      />
                    </div>
                    <p style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "10px" }}>
                      Processing automatically pauses when daily spending reaches 90% of cap to prevent overages.
                    </p>
                  </div>

                  <div style={{ padding: "16px", borderRadius: "10px", background: "rgba(255,255,255,0.02)", border: "1px solid var(--border-subtle)" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
                      <div style={{ fontSize: "12px", fontWeight: "700", color: "var(--text-muted)" }}>MONTHLY BUDGET CEILING</div>
                      <span
                        data-testid="monthly-budget-status"
                        style={{ fontSize: "11px", color: "#fbbf24", fontWeight: "700" }}
                      >
                        Not enforced
                      </span>
                    </div>
                    <div style={{ display: "flex", alignItems: "baseline", gap: "6px", marginBottom: "10px" }}>
                      <span style={{ fontSize: "24px", fontWeight: "800", color: "#38bdf8" }}>
                        ${Number(settingsData.cost.monthlyBudgetCeiling || 0).toFixed(2)}
                      </span>
                      <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>/ month</span>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                      <span style={{ fontSize: "12px", color: "var(--text-muted)" }}>Ceiling ($):</span>
                      <input
                        aria-label="Monthly budget ceiling in US dollars"
                        type="number"
                        step="0.5"
                        min="0"
                        value={settingsData.cost.monthlyBudgetCeiling}
                        onChange={(e) => updateSetting("cost", "monthlyBudgetCeiling", parseFloat(e.target.value) || 0)}
                        style={{
                          width: "110px",
                          padding: "6px 10px",
                          borderRadius: "6px",
                          background: "rgba(0,0,0,0.3)",
                          border: "1px solid var(--border-subtle)",
                          color: "#fff",
                          fontSize: "13px",
                          fontWeight: "600",
                        }}
                      />
                    </div>
                    <p style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "10px" }}>
                      Stored only. No backend job reads this ceiling, so it does not pause or block spending;
                      the daily cap and per-run caps are the enforced limits.
                    </p>
                  </div>
                </div>

                <div style={{ padding: "18px", borderRadius: "10px", background: "rgba(255,255,255,0.02)", border: "1px solid var(--border-subtle)", minWidth: 0 }}>
                  <div style={{ fontSize: "13px", fontWeight: "700", marginBottom: "4px", color: "#fff" }}>Automated Model Fallback Routing</div>
                  <p style={{ fontSize: "11px", color: "var(--text-muted)", margin: "0 0 12px", overflowWrap: "anywhere" }}>
                    Read-only: these are the values in backend/.env that the analyzer and transcription
                    actually read. Change them in the environment file, not here.
                  </p>
                  <div style={{ display: "flex", flexDirection: "column", gap: "10px", fontSize: "12px" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", flexWrap: "wrap", padding: "10px 12px", borderRadius: "6px", background: "rgba(0,0,0,0.2)" }}>
                      <span>Primary Multimodal Vision Model</span>
                      <code
                        data-testid="settings-vision-model"
                        style={{ color: "#38bdf8", fontWeight: "700", fontFamily: "var(--font-mono)", overflowWrap: "anywhere", textAlign: "right" }}
                      >
                        {modelRouting.visionModel}
                      </code>
                    </div>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", flexWrap: "wrap", padding: "10px 12px", borderRadius: "6px", background: "rgba(0,0,0,0.2)" }}>
                      <span>Transcription Model</span>
                      <code
                        data-testid="settings-transcribe-model"
                        style={{ color: "#38bdf8", fontWeight: "700", fontFamily: "var(--font-mono)", overflowWrap: "anywhere", textAlign: "right" }}
                      >
                        {modelRouting.transcribeModel}
                      </code>
                    </div>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px", flexWrap: "wrap", padding: "10px 12px", borderRadius: "6px", background: "rgba(0,0,0,0.2)" }}>
                      <span>Fallback Policy on Rate Limit (429)</span>
                      <span style={{ color: "#10b981", fontWeight: "600", overflowWrap: "anywhere" }}>{modelRouting.fallbackPolicy}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeSection === "integrations" && (
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "6px" }}>
                <h3 style={{ fontSize: "18px", fontWeight: "700" }}>API Keys & Secrets</h3>
                <span
                  style={{
                    fontSize: "10px",
                    padding: "2px 6px",
                    borderRadius: "4px",
                    background: isKeysUnlocked ? "rgba(16, 185, 129, 0.15)" : "rgba(239, 68, 68, 0.15)",
                    color: isKeysUnlocked ? "#10b981" : "#ef4444",
                    fontWeight: "700",
                  }}
                >
                  {isKeysUnlocked ? "Admin Unlocked" : "Admin Restricted"}
                </span>
              </div>
              <p style={{ fontSize: "13px", color: "var(--text-muted)", marginBottom: "24px" }}>
                Confidential integration keys and credentials. Hidden from unauthorized team members.
              </p>

              <div style={{ position: "relative", marginBottom: "22px" }}>
                <div
                  style={{
                    filter: isKeysUnlocked ? "none" : "blur(14px)",
                    opacity: isKeysUnlocked ? 1 : 0.15,
                    pointerEvents: isKeysUnlocked ? "auto" : "none",
                    userSelect: isKeysUnlocked ? "auto" : "none",
                    transition: "filter 0.35s ease, opacity 0.35s ease",
                    display: "flex",
                    flexDirection: "column",
                    gap: "22px",
                  }}
                >
                <div style={{ padding: "18px", borderRadius: "10px", background: "rgba(255,255,255,0.02)", border: "1px solid var(--border-subtle)" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "10px" }}>
                    <label htmlFor="settings-key-gemini-video" style={{ fontSize: "13px", fontWeight: "700", color: "#fff" }}>
                      GEMINI API KEY (VIDEO STAGES)
                    </label>
                    <span style={{ fontSize: "11px", color: keysData.gemini.GEMINI_API_KEY_VIDEO ? "#10b981" : "var(--text-muted)", fontWeight: "600" }}>
                      {keysData.gemini.GEMINI_API_KEY_VIDEO ? "Configured" : "Not configured"}
                    </span>
                  </div>
                  <p style={{ margin: "0 0 12px", fontSize: "11px", lineHeight: 1.6, color: "var(--text-muted)" }}>
                    One key for every video-analysis stage (vision, events, judge, transcription, embeddings and on-screen text).
                    The old 1..5 account pool is gone.
                  </p>

                  <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
                    <input
                      id="settings-key-gemini-video"
                      type={revealed.GEMINI_API_KEY_VIDEO ? "text" : "password"}
                      value={keysData.gemini.GEMINI_API_KEY_VIDEO || ""}
                      onChange={(e) => updateKeyField("gemini", "GEMINI_API_KEY_VIDEO", e.target.value)}
                      placeholder="Enter GEMINI_API_KEY_VIDEO"
                      style={{
                        width: "100%",
                        padding: "12px 42px 12px 14px",
                        borderRadius: "8px",
                        background: "rgba(0,0,0,0.3)",
                        border: "1px solid var(--border-subtle)",
                        color: "#fff",
                        fontSize: "13px",
                        fontFamily: revealed.GEMINI_API_KEY_VIDEO ? "var(--font-mono)" : "inherit",
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => toggleReveal("GEMINI_API_KEY_VIDEO")}
                      style={{
                        position: "absolute",
                        right: "12px",
                        background: "transparent",
                        border: "none",
                        color: "var(--text-muted)",
                        cursor: "pointer",
                        display: "flex",
                        alignItems: "center",
                        padding: "4px",
                      }}
                    >
                      {revealed.GEMINI_API_KEY_VIDEO ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>

                <div style={{ padding: "18px", borderRadius: "10px", background: "rgba(255,255,255,0.02)", border: "1px solid var(--border-subtle)" }}>
                  <div role="heading" aria-level="3" style={{ display: "block", fontSize: "13px", fontWeight: "700", marginBottom: "8px", color: "#fff" }}>
                    CLOUD STORAGE & DATABASE
                  </div>
                  <p style={{ margin: 0, fontSize: "12px", lineHeight: 1.6, color: "var(--text-secondary)" }}>
                    Supabase URL and credentials are environment-managed infrastructure settings. Update them in the local backend .env (or the host secret store once hosting is added), then restart or redeploy the affected service.
                  </p>
                </div>

                <div style={{ padding: "18px", borderRadius: "10px", background: "rgba(255,255,255,0.02)", border: "1px solid var(--border-subtle)" }}>
                  <div role="heading" aria-level="3" style={{ display: "block", fontSize: "13px", fontWeight: "700", marginBottom: "12px", color: "#fff" }}>
                    ACRCLOUD & MUSIC RECOGNITION
                  </div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))", gap: "12px" }}>
                    <div style={{ gridColumn: "1 / -1" }}>
                      <label htmlFor="settings-key-acrcloud-host" style={{ display: "block", fontSize: "11px", fontWeight: "600", color: "var(--text-muted)", marginBottom: "4px" }}>
                        ACRCLOUD HOST
                      </label>
                      <input
                        id="settings-key-acrcloud-host"
                        type="text"
                        value={keysData.acrcloud.ACRCLOUD_HOST || ""}
                        onChange={(e) => updateKeyField("acrcloud", "ACRCLOUD_HOST", e.target.value)}
                        placeholder="identify-ap-southeast-1.acrcloud.com"
                        style={{
                          width: "100%",
                          padding: "10px 14px",
                          borderRadius: "8px",
                          background: "rgba(0,0,0,0.3)",
                          border: "1px solid var(--border-subtle)",
                          color: "#fff",
                          fontSize: "13px",
                        }}
                      />
                    </div>
                    <div>
                      <label htmlFor="settings-key-acrcloud-access-key" style={{ display: "block", fontSize: "11px", fontWeight: "600", color: "var(--text-muted)", marginBottom: "4px" }}>
                        ACCESS KEY
                      </label>
                      <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
                        <input
                          id="settings-key-acrcloud-access-key"
                          type={revealed.ACRCLOUD_ACCESS_KEY ? "text" : "password"}
                          value={keysData.acrcloud.ACRCLOUD_ACCESS_KEY || ""}
                          onChange={(e) => updateKeyField("acrcloud", "ACRCLOUD_ACCESS_KEY", e.target.value)}
                          placeholder="Optional"
                          style={{
                            width: "100%",
                            padding: "10px 42px 10px 14px",
                            borderRadius: "8px",
                            background: "rgba(0,0,0,0.3)",
                            border: "1px solid var(--border-subtle)",
                            color: "#fff",
                            fontSize: "13px",
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => toggleReveal("ACRCLOUD_ACCESS_KEY")}
                          style={{
                            position: "absolute",
                            right: "12px",
                            background: "transparent",
                            border: "none",
                            color: "var(--text-muted)",
                            cursor: "pointer",
                            display: "flex",
                            alignItems: "center",
                            padding: "4px",
                          }}
                        >
                          {revealed.ACRCLOUD_ACCESS_KEY ? <EyeOff size={16} /> : <Eye size={16} />}
                        </button>
                      </div>
                    </div>
                    <div>
                      <label htmlFor="settings-key-acrcloud-access-secret" style={{ display: "block", fontSize: "11px", fontWeight: "600", color: "var(--text-muted)", marginBottom: "4px" }}>
                        ACCESS SECRET
                      </label>
                      <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
                        <input
                          id="settings-key-acrcloud-access-secret"
                          type={revealed.ACRCLOUD_ACCESS_SECRET ? "text" : "password"}
                          value={keysData.acrcloud.ACRCLOUD_ACCESS_SECRET || ""}
                          onChange={(e) => updateKeyField("acrcloud", "ACRCLOUD_ACCESS_SECRET", e.target.value)}
                          placeholder="Optional"
                          style={{
                            width: "100%",
                            padding: "10px 42px 10px 14px",
                            borderRadius: "8px",
                            background: "rgba(0,0,0,0.3)",
                            border: "1px solid var(--border-subtle)",
                            color: "#fff",
                            fontSize: "13px",
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => toggleReveal("ACRCLOUD_ACCESS_SECRET")}
                          style={{
                            position: "absolute",
                            right: "12px",
                            background: "transparent",
                            border: "none",
                            color: "var(--text-muted)",
                            cursor: "pointer",
                            display: "flex",
                            alignItems: "center",
                            padding: "4px",
                          }}
                        >
                          {revealed.ACRCLOUD_ACCESS_SECRET ? <EyeOff size={16} /> : <Eye size={16} />}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                <div style={{ padding: "18px", borderRadius: "10px", background: "rgba(255,255,255,0.02)", border: "1px solid var(--border-subtle)" }}>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))", gap: "16px" }}>
                    <div>
                      <label htmlFor="settings-key-rapidapi" style={{ display: "block", fontSize: "13px", fontWeight: "700", marginBottom: "4px", color: "#fff" }}>
                        RAPIDAPI / SONGFINDER
                      </label>
                      <span style={{ fontSize: "11px", color: "var(--text-muted)", marginBottom: "10px", display: "block" }}>
                        Secondary music fingerprinting fallback.
                      </span>
                      <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
                        <input
                          id="settings-key-rapidapi"
                          type={revealed.RAPIDAPI_KEY ? "text" : "password"}
                          value={keysData.rapidapi?.RAPIDAPI_KEY || ""}
                          onChange={(e) => updateKeyField("rapidapi", "RAPIDAPI_KEY", e.target.value)}
                          placeholder="RapidAPI Secret Key"
                          style={{
                            width: "100%",
                            padding: "10px 42px 10px 14px",
                            borderRadius: "8px",
                            background: "rgba(0,0,0,0.3)",
                            border: "1px solid var(--border-subtle)",
                            color: "#fff",
                            fontSize: "13px",
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => toggleReveal("RAPIDAPI_KEY")}
                          style={{
                            position: "absolute",
                            right: "12px",
                            background: "transparent",
                            border: "none",
                            color: "var(--text-muted)",
                            cursor: "pointer",
                            display: "flex",
                            alignItems: "center",
                            padding: "4px",
                          }}
                        >
                          {revealed.RAPIDAPI_KEY ? <EyeOff size={16} /> : <Eye size={16} />}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>

                <div data-testid="youtube-api-card" style={{ padding: "18px", borderRadius: "10px", background: "rgba(255,255,255,0.02)", border: "1px solid var(--border-subtle)" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", marginBottom: "10px", flexWrap: "wrap" }}>
                    <label htmlFor="settings-key-youtube" style={{ fontSize: "13px", fontWeight: "700", color: "#fff" }}>
                      YOUTUBE DATA API V3
                    </label>
                    <span data-testid="youtube-key-status" style={{ fontSize: "11px", color: keysData.youtube?.YOUTUBE_API_KEY ? "#10b981" : "var(--text-muted)", fontWeight: "600" }}>
                      {keysData.youtube?.YOUTUBE_API_KEY ? "Configured" : "Not configured"}
                    </span>
                  </div>
                  <p style={{ margin: "0 0 12px", fontSize: "11px", lineHeight: 1.6, color: "var(--text-muted)" }}>
                    Official Google Cloud key used for the daily YouTube subscriber count (subscriber-drop alerts on Social KPI).
                    Free quota of 10,000 units per day; each channel check costs 1 unit, so no Apify spend. Apify is only the fallback if this call fails.
                  </p>
                  <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
                    <input
                      id="settings-key-youtube"
                      type={revealed.YOUTUBE_API_KEY ? "text" : "password"}
                      value={keysData.youtube?.YOUTUBE_API_KEY || ""}
                      onChange={(e) => { updateKeyField("youtube", "YOUTUBE_API_KEY", e.target.value); setYoutubeKeyTest(null); }}
                      placeholder="Google Cloud API Key (YouTube Data API v3)"
                      style={{
                        width: "100%",
                        padding: "12px 42px 12px 14px",
                        borderRadius: "8px",
                        background: "rgba(0,0,0,0.3)",
                        border: "1px solid var(--border-subtle)",
                        color: "#fff",
                        fontSize: "13px",
                        fontFamily: revealed.YOUTUBE_API_KEY ? "var(--font-mono)" : "inherit",
                      }}
                    />
                    <button
                      type="button"
                      aria-label={revealed.YOUTUBE_API_KEY ? "Hide YouTube API key" : "Show YouTube API key"}
                      onClick={() => toggleReveal("YOUTUBE_API_KEY")}
                      style={{ position: "absolute", right: "12px", background: "transparent", border: "none", color: "var(--text-muted)", cursor: "pointer", display: "flex", alignItems: "center", padding: "4px" }}
                    >
                      {revealed.YOUTUBE_API_KEY ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "12px", marginTop: "12px", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      data-testid="youtube-key-test"
                      onClick={testYoutubeKey}
                      disabled={youtubeKeyTesting}
                      style={{ fontSize: "12px", fontWeight: "700", padding: "8px 14px", borderRadius: "8px", cursor: youtubeKeyTesting ? "wait" : "pointer", background: "rgba(34,211,238,0.12)", border: "1px solid rgba(34,211,238,0.35)", color: "#a5f3fc" }}
                    >
                      {youtubeKeyTesting ? "Testing..." : "Test key"}
                    </button>
                    {youtubeKeyTest && (
                      <span data-testid="youtube-key-result" role="status" style={{ fontSize: "12px", fontWeight: "600", color: youtubeKeyTest.ok ? "#10b981" : "#fca5a5" }}>
                        {youtubeKeyTest.message}
                      </span>
                    )}
                  </div>
                </div>

                <div style={{ padding: "18px", borderRadius: "10px", background: "rgba(255,255,255,0.02)", border: "1px solid var(--border-subtle)" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "16px" }}>
                    <div>
                      <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                        <div role="heading" aria-level="3" style={{ fontSize: "13px", fontWeight: "700", color: "#fff" }}>
                          APIFY 14-ACCOUNT MULTI-TOKEN POOL (ORGANIC & ADS)
                        </div>
                        <span style={{ fontSize: "11px", color: "#10b981", fontWeight: "600" }}>
                          {Object.values(keysData.apify || {}).filter(Boolean).length}/14 Configured
                        </span>
                      </div>
                      <span style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "2px", display: "block" }}>
                        2 accounts per category/workload for automatic 429 & quota failover. Saved in real-time.
                      </span>
                    </div>
                  </div>

                  {/* Category 1: Organic Social Ingestion */}
                  <div style={{ marginBottom: "20px" }}>
                    <div style={{ fontSize: "12px", fontWeight: "700", color: "#38bdf8", marginBottom: "10px", display: "flex", alignItems: "center", gap: "6px" }}>
                      <span>CATEGORY 1: ORGANIC POSTS & REELS (8 SLOTS)</span>
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 160px), 1fr))", gap: "14px" }}>
                      {[
                        { label: "INSTAGRAM POSTS", k1: "APIFY_API_TOKEN_INSTAGRAM_1", k2: "APIFY_API_TOKEN_INSTAGRAM_2" },
                        { label: "TIKTOK POSTS", k1: "APIFY_API_TOKEN_TIKTOK_1", k2: "APIFY_API_TOKEN_TIKTOK_2" },
                        { label: "YOUTUBE SHORTS/FEED", k1: "APIFY_API_TOKEN_YOUTUBE_1", k2: "APIFY_API_TOKEN_YOUTUBE_2" },
                        { label: "FACEBOOK REELS/PAGE", k1: "APIFY_API_TOKEN_FACEBOOK_1", k2: "APIFY_API_TOKEN_FACEBOOK_2", accent: "#1877f2" },
                      ].map((item) => (
                        <div key={item.label} style={{ background: "rgba(0,0,0,0.2)", padding: "12px", borderRadius: "8px", border: "1px solid var(--border-subtle)" }}>
                          <span style={{ fontSize: "11px", fontWeight: "700", color: "#fff", display: "block", marginBottom: "8px" }}>{item.label}</span>
                          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                            <div>
                              <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>Slot 1 (Primary)</span>
                              <div style={{ position: "relative", display: "flex", alignItems: "center", marginTop: "2px" }}>
                                <input
                                  aria-label={`${item.label} slot 1 APIFY token`}
                                  type={revealed[item.k1] ? "text" : "password"}
                                  value={keysData.apify?.[item.k1] || ""}
                                  onChange={(e) => updateKeyField("apify", item.k1, e.target.value)}
                                  placeholder="apify_api_..."
                                  style={{
                                    width: "100%", padding: "6px 28px 6px 8px", borderRadius: "6px",
                                    background: "rgba(0,0,0,0.3)", border: "1px solid var(--border-subtle)",
                                    color: "#fff", fontSize: "11px",
                                  }}
                                />
                                <button
                                  type="button"
                                  onClick={() => toggleReveal(item.k1)}
                                  style={{ position: "absolute", right: "6px", background: "transparent", border: "none", color: "var(--text-muted)", cursor: "pointer", display: "flex" }}
                                >
                                  {revealed[item.k1] ? <EyeOff size={13} /> : <Eye size={13} />}
                                </button>
                              </div>
                            </div>
                            <div>
                              <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>Slot 2 (Fallback)</span>
                              <div style={{ position: "relative", display: "flex", alignItems: "center", marginTop: "2px" }}>
                                <input
                                  aria-label={`${item.label} slot 2 APIFY token`}
                                  type={revealed[item.k2] ? "text" : "password"}
                                  value={keysData.apify?.[item.k2] || ""}
                                  onChange={(e) => updateKeyField("apify", item.k2, e.target.value)}
                                  placeholder="apify_api_..."
                                  style={{
                                    width: "100%", padding: "6px 28px 6px 8px", borderRadius: "6px",
                                    background: "rgba(0,0,0,0.3)", border: "1px solid var(--border-subtle)",
                                    color: "#fff", fontSize: "11px",
                                  }}
                                />
                                <button
                                  type="button"
                                  onClick={() => toggleReveal(item.k2)}
                                  style={{ position: "absolute", right: "6px", background: "transparent", border: "none", color: "var(--text-muted)", cursor: "pointer", display: "flex" }}
                                >
                                  {revealed[item.k2] ? <EyeOff size={13} /> : <Eye size={13} />}
                                </button>
                              </div>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Category 3: Trends (TikTok viral-reel finder). Its own pair keeps
                      a scan from spending the organic TikTok pool. */}
                  <div style={{ marginTop: "20px" }}>
                    <div style={{ fontSize: "12px", fontWeight: "700", color: "#a78bfa", marginBottom: "10px", display: "flex", alignItems: "center", gap: "6px" }}>
                      <span>CATEGORY 3: TIKTOK TRENDS (REEL FINDER) (2 SLOTS)</span>
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 160px), 1fr))", gap: "14px" }}>
                      {[
                        { label: "TIKTOK TRENDS (REEL FINDER)", k1: "APIFY_API_TOKEN_TRENDS_1", k2: "APIFY_API_TOKEN_TRENDS_2" },
                      ].map((item) => (
                        <div key={item.label} style={{ background: "rgba(0,0,0,0.2)", padding: "12px", borderRadius: "8px", border: "1px solid var(--border-subtle)" }}>
                          <span style={{ fontSize: "11px", fontWeight: "700", color: "#fff", display: "block", marginBottom: "8px" }}>{item.label}</span>
                          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                            <div>
                              <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>Slot 1 (Primary)</span>
                              <div style={{ position: "relative", display: "flex", alignItems: "center", marginTop: "2px" }}>
                                <input
                                  aria-label={`${item.label} slot 1 APIFY token`}
                                  type={revealed[item.k1] ? "text" : "password"}
                                  value={keysData.apify?.[item.k1] || ""}
                                  onChange={(e) => updateKeyField("apify", item.k1, e.target.value)}
                                  placeholder="apify_api_..."
                                  style={{
                                    width: "100%", padding: "6px 28px 6px 8px", borderRadius: "6px",
                                    background: "rgba(0,0,0,0.3)", border: "1px solid var(--border-subtle)",
                                    color: "#fff", fontSize: "11px",
                                  }}
                                />
                                <button
                                  type="button"
                                  onClick={() => toggleReveal(item.k1)}
                                  style={{ position: "absolute", right: "6px", background: "transparent", border: "none", color: "var(--text-muted)", cursor: "pointer", display: "flex" }}
                                >
                                  {revealed[item.k1] ? <EyeOff size={13} /> : <Eye size={13} />}
                                </button>
                              </div>
                            </div>
                            <div>
                              <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>Slot 2 (Fallback)</span>
                              <div style={{ position: "relative", display: "flex", alignItems: "center", marginTop: "2px" }}>
                                <input
                                  aria-label={`${item.label} slot 2 APIFY token`}
                                  type={revealed[item.k2] ? "text" : "password"}
                                  value={keysData.apify?.[item.k2] || ""}
                                  onChange={(e) => updateKeyField("apify", item.k2, e.target.value)}
                                  placeholder="apify_api_..."
                                  style={{
                                    width: "100%", padding: "6px 28px 6px 8px", borderRadius: "6px",
                                    background: "rgba(0,0,0,0.3)", border: "1px solid var(--border-subtle)",
                                    color: "#fff", fontSize: "11px",
                                  }}
                                />
                                <button
                                  type="button"
                                  onClick={() => toggleReveal(item.k2)}
                                  style={{ position: "absolute", right: "6px", background: "transparent", border: "none", color: "var(--text-muted)", cursor: "pointer", display: "flex" }}
                                >
                                  {revealed[item.k2] ? <EyeOff size={13} /> : <Eye size={13} />}
                                </button>
                              </div>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>

                  {/* Category 2: Ad Intelligence & Reserve */}
                  <div>
                    <div style={{ fontSize: "12px", fontWeight: "700", color: "var(--accent-pink)", marginBottom: "10px", display: "flex", alignItems: "center", gap: "6px" }}>
                      <span>CATEGORY 2: AD INTELLIGENCE & RESERVE (6 SLOTS)</span>
                    </div>
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 180px), 1fr))", gap: "14px" }}>
                      {[
                        { label: "META ADS (FB & IG)", k1: "APIFY_API_TOKEN_META_ADS_1", k2: "APIFY_API_TOKEN_META_ADS_2" },
                        { label: "TIKTOK ADS (CREATIVE CTR)", k1: "APIFY_API_TOKEN_TIKTOK_ADS_1", k2: "APIFY_API_TOKEN_TIKTOK_ADS_2" },
                        { label: "PROFILE & DISCOVERY RESERVE", k1: "APIFY_API_TOKEN_RESERVE_1", k2: "APIFY_API_TOKEN_RESERVE_2" },
                      ].map((item) => (
                        <div key={item.label} style={{ background: "rgba(0,0,0,0.2)", padding: "12px", borderRadius: "8px", border: "1px solid var(--border-subtle)" }}>
                          <span style={{ fontSize: "11px", fontWeight: "700", color: "#fff", display: "block", marginBottom: "8px" }}>{item.label}</span>
                          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                            <div>
                              <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>Slot 1 (Primary)</span>
                              <div style={{ position: "relative", display: "flex", alignItems: "center", marginTop: "2px" }}>
                                <input
                                  aria-label={`${item.label} slot 1 APIFY token`}
                                  type={revealed[item.k1] ? "text" : "password"}
                                  value={keysData.apify?.[item.k1] || ""}
                                  onChange={(e) => updateKeyField("apify", item.k1, e.target.value)}
                                  placeholder="apify_api_..."
                                  style={{
                                    width: "100%", padding: "6px 28px 6px 8px", borderRadius: "6px",
                                    background: "rgba(0,0,0,0.3)", border: "1px solid var(--border-subtle)",
                                    color: "#fff", fontSize: "11px",
                                  }}
                                />
                                <button
                                  type="button"
                                  onClick={() => toggleReveal(item.k1)}
                                  style={{ position: "absolute", right: "6px", background: "transparent", border: "none", color: "var(--text-muted)", cursor: "pointer", display: "flex" }}
                                >
                                  {revealed[item.k1] ? <EyeOff size={13} /> : <Eye size={13} />}
                                </button>
                              </div>
                            </div>
                            <div>
                              <span style={{ fontSize: "10px", color: "var(--text-muted)" }}>Slot 2 (Fallback)</span>
                              <div style={{ position: "relative", display: "flex", alignItems: "center", marginTop: "2px" }}>
                                <input
                                  aria-label={`${item.label} slot 2 APIFY token`}
                                  type={revealed[item.k2] ? "text" : "password"}
                                  value={keysData.apify?.[item.k2] || ""}
                                  onChange={(e) => updateKeyField("apify", item.k2, e.target.value)}
                                  placeholder="apify_api_..."
                                  style={{
                                    width: "100%", padding: "6px 28px 6px 8px", borderRadius: "6px",
                                    background: "rgba(0,0,0,0.3)", border: "1px solid var(--border-subtle)",
                                    color: "#fff", fontSize: "11px",
                                  }}
                                />
                                <button
                                  type="button"
                                  onClick={() => toggleReveal(item.k2)}
                                  style={{ position: "absolute", right: "6px", background: "transparent", border: "none", color: "var(--text-muted)", cursor: "pointer", display: "flex" }}
                                >
                                  {revealed[item.k2] ? <EyeOff size={13} /> : <Eye size={13} />}
                                </button>
                              </div>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              {!isKeysUnlocked && (
                <div
                  style={{
                    position: "absolute",
                    inset: 0,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    zIndex: 10,
                    padding: "20px",
                  }}
                >
                  <div
                    style={{
                      background: "rgba(15, 17, 26, 0.95)",
                      backdropFilter: "blur(24px)",
                      WebkitBackdropFilter: "blur(24px)",
                      border: "1px solid rgba(var(--accent-rgb), 0.35)",
                      borderRadius: "16px",
                      padding: "36px 32px",
                      maxWidth: "420px",
                      width: "100%",
                      boxShadow: "0 0 50px rgba(var(--accent-rgb), 0.18), 0 24px 48px rgba(0, 0, 0, 0.8)",
                      textAlign: "center",
                    }}
                  >
                    <div
                      style={{
                        width: "56px",
                        height: "56px",
                        borderRadius: "50%",
                        background: "rgba(var(--accent-rgb), 0.15)",
                        border: "1px solid rgba(var(--accent-rgb), 0.35)",
                        color: "var(--accent-pink)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        margin: "0 auto 16px auto",
                      }}
                    >
                      <Lock size={26} />
                    </div>

                    <h4 style={{ fontSize: "17px", fontWeight: "800", color: "#fff", marginBottom: "8px", letterSpacing: "-0.3px" }}>
                      Admin Password Required
                    </h4>
                    <p style={{ fontSize: "12px", color: "var(--text-muted)", marginBottom: "20px", lineHeight: "1.5" }}>
                      Integration credentials (Gemini, Supabase, ACRCloud, Apify) are protected. Enter the administrator key to view or edit secrets.
                    </p>

                    <form onSubmit={handleUnlock} style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                      <div style={{ position: "relative", display: "flex", alignItems: "center" }}>
                        <input
                          type={showPasswordInput ? "text" : "password"}
                          value={passwordInput}
                          onChange={(e) => {
                            setPasswordInput(e.target.value);
                            if (passwordError) setPasswordError(null);
                          }}
                          disabled={isUnlocking || (lockedUntil && lockoutRemaining > 0)}
                          aria-label="Admin authorization key"
                          placeholder="Enter admin password..."
                          style={{
                            width: "100%",
                            padding: "11px 40px 11px 14px",
                            borderRadius: "8px",
                            background: "rgba(0, 0, 0, 0.5)",
                            border: passwordError ? "1px solid #ef4444" : "1px solid var(--border-subtle)",
                            color: "#fff",
                            fontSize: "13px",
                            outline: "none",
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => setShowPasswordInput((prev) => !prev)}
                          style={{
                            position: "absolute",
                            right: "12px",
                            background: "transparent",
                            border: "none",
                            color: "var(--text-muted)",
                            cursor: "pointer",
                            display: "flex",
                            alignItems: "center",
                            padding: "4px",
                          }}
                        >
                          {showPasswordInput ? <EyeOff size={16} /> : <Eye size={16} />}
                        </button>
                      </div>

                      {passwordError && (
                        <div style={{ fontSize: "11px", color: "#ef4444", fontWeight: "600", textAlign: "left" }}>
                          {passwordError}
                        </div>
                      )}

                      {lockedUntil && lockoutRemaining > 0 && (
                        <div style={{ fontSize: "11px", color: "#f59e0b", fontWeight: "600", textAlign: "center" }}>
                          Rate limit active. Please wait {lockoutRemaining}s
                        </div>
                      )}

                      <button
                        type="submit"
                        disabled={isUnlocking || (lockedUntil && lockoutRemaining > 0)}
                        style={{
                          padding: "11px 16px",
                          borderRadius: "8px",
                          border: "none",
                          background: isUnlocking
                            ? "var(--text-muted)"
                            : "linear-gradient(135deg, var(--accent-fill), var(--accent-deep))",
                          color: "#fff",
                          fontSize: "13px",
                          fontWeight: "700",
                          cursor: isUnlocking || (lockedUntil && lockoutRemaining > 0) ? "not-allowed" : "pointer",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          gap: "8px",
                          transition: "all 0.2s ease",
                        }}
                      >
                        {isUnlocking ? (
                          <span>Verifying...</span>
                        ) : (
                          <>
                            <Key size={15} />
                            <span>Unlock API Keys</span>
                          </>
                        )}
                      </button>
                    </form>
                  </div>
                </div>
              )}
            </div>

            <div
              data-testid="own-brands-block"
              style={{ padding: "18px", borderRadius: "10px", background: "rgba(var(--accent-rgb),0.04)", border: "1px solid rgba(var(--accent-rgb),0.25)", marginBottom: "18px", minWidth: 0, overflowWrap: "anywhere" }}
            >
              <div style={{ display: "flex", flexWrap: "wrap", gap: "10px", justifyContent: "space-between", alignItems: "center", marginBottom: "14px" }}>
                <div style={{ minWidth: 0, flex: "1 1 220px" }}>
                  <div role="heading" aria-level="3" style={{ display: "block", fontSize: "13px", fontWeight: "700", color: "#fff" }}>OUR BRANDS</div>
                  <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                    Max {MAX_OWN_BRANDS} brands. These rows are flagged is_own and are scanned like any competitor;
                    links are auto-normalized on save.
                  </span>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0, flex: "1 1 auto" }}>
                  <button
                    type="button"
                    data-testid="own-add"
                    onClick={addOwnBrand}
                    disabled={ownBrands.length >= MAX_OWN_BRANDS}
                    style={{
                      display: "flex", alignItems: "center", gap: "6px", padding: "7px 12px", borderRadius: "8px",
                      background: "rgba(var(--accent-rgb),0.12)", border: "1px solid rgba(var(--accent-rgb),0.35)",
                      color: "var(--accent-soft)", fontSize: "11px", fontWeight: "700",
                      cursor: ownBrands.length >= MAX_OWN_BRANDS ? "not-allowed" : "pointer",
                      opacity: ownBrands.length >= MAX_OWN_BRANDS ? 0.55 : 1,
                    }}
                  >
                    <Plus size={12} /> Add own brand
                  </button>
                  <button
                    type="button"
                    data-testid="own-save"
                    onClick={saveOwnBrands}
                    disabled={ownSaving}
                    style={{
                      display: "flex", alignItems: "center", gap: "6px", padding: "7px 14px", borderRadius: "8px",
                      background: "rgba(16,185,129,0.12)", border: "1px solid rgba(16,185,129,0.35)",
                      color: "#10b981", fontSize: "11px", fontWeight: "700", cursor: ownSaving ? "wait" : "pointer",
                    }}
                  >
                    <Check size={12} /> {ownSaving ? "Saving..." : "Save our brands"}
                  </button>
                </div>
              </div>

              {ownError && <p data-testid="own-error" style={{ fontSize: "11px", color: "#fca5a5", marginBottom: "8px" }}>{ownError}</p>}
              {ownNotice && <p data-testid="own-notice" style={{ fontSize: "11px", color: "#34d399", marginBottom: "8px" }}>{ownNotice}</p>}

              {ownBrands.length === 0 ? (
                <p data-testid="own-empty" style={{ fontSize: "12px", color: "var(--text-muted)", padding: "10px 0" }}>
                  No own brands yet. Add ours to include them in Scan Trends and the Social KPI compare view.
                </p>
              ) : ownBrands.map((brand, idx) => (
                <div
                  key={brand.id || idx}
                  data-testid={`own-brand-${idx}`}
                  style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 180px), 1fr))", gap: "8px", padding: "12px 0", borderTop: idx === 0 ? "none" : "1px solid var(--border-subtle)", minWidth: 0 }}
                >
                  <input value={brand.name || ""} onChange={(e) => updateOwnBrand(idx, { name: e.target.value })} aria-label={`Own brand ${idx + 1} name`} placeholder={BRAND.name} data-testid={`own-name-${idx}`} style={{ width: "100%", minWidth: 0, padding: "8px 10px", borderRadius: "6px", background: "rgba(0,0,0,0.3)", border: "1px solid var(--border-subtle)", color: "#fff", fontSize: "12px" }} />
                  <input value={brand.instagram_handle || ""} onChange={(e) => updateOwnBrand(idx, { instagram_handle: e.target.value })} aria-label={`Own brand ${idx + 1} Instagram link`} placeholder="instagram.com/ourbrand" data-testid={`own-instagram-${idx}`} style={{ width: "100%", minWidth: 0, padding: "8px 10px", borderRadius: "6px", background: "rgba(0,0,0,0.3)", border: "1px solid var(--border-subtle)", color: "#fff", fontSize: "12px" }} />
                  <input value={brand.tiktok_handle || ""} onChange={(e) => updateOwnBrand(idx, { tiktok_handle: e.target.value })} aria-label={`Own brand ${idx + 1} TikTok link`} placeholder="tiktok.com/@ourbrand" data-testid={`own-tiktok-${idx}`} style={{ width: "100%", minWidth: 0, padding: "8px 10px", borderRadius: "6px", background: "rgba(0,0,0,0.3)", border: "1px solid var(--border-subtle)", color: "#fff", fontSize: "12px" }} />
                  <input value={brand.facebook_url || ""} onChange={(e) => updateOwnBrand(idx, { facebook_url: e.target.value })} aria-label={`Own brand ${idx + 1} Facebook link`} placeholder="facebook.com/ourbrand" data-testid={`own-facebook-${idx}`} style={{ width: "100%", minWidth: 0, padding: "8px 10px", borderRadius: "6px", background: "rgba(0,0,0,0.3)", border: "1px solid var(--border-subtle)", color: "#fff", fontSize: "12px" }} />
                  <input value={brand.youtube_url || ""} onChange={(e) => updateOwnBrand(idx, { youtube_url: e.target.value })} aria-label={`Own brand ${idx + 1} YouTube link`} placeholder="youtube.com/@ourbrand" data-testid={`own-youtube-${idx}`} style={{ width: "100%", minWidth: 0, padding: "8px 10px", borderRadius: "6px", background: "rgba(0,0,0,0.3)", border: "1px solid var(--border-subtle)", color: "#fff", fontSize: "12px" }} />
                  <input value={brand.website_domain || ""} onChange={(e) => updateOwnBrand(idx, { website_domain: e.target.value })} aria-label={`Own brand ${idx + 1} website domain`} placeholder="brand.lk" data-testid={`own-website-${idx}`} style={{ width: "100%", minWidth: 0, padding: "8px 10px", borderRadius: "6px", background: "rgba(0,0,0,0.3)", border: "1px solid var(--border-subtle)", color: "#fff", fontSize: "12px" }} />
                </div>
              ))}
            </div>

            <div style={{ padding: "18px", borderRadius: "10px", background: "rgba(255,255,255,0.02)", border: "1px solid var(--border-subtle)", minWidth: 0 }}>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "10px", justifyContent: "space-between", alignItems: "center", marginBottom: "16px" }}>
                <div style={{ minWidth: 0, flex: "1 1 220px" }}>

                      <div role="heading" aria-level="3" style={{ display: "block", fontSize: "13px", fontWeight: "700", color: "#fff" }}>
                        TRACKED COMPETITORS &amp; SOCIAL CHANNELS
                      </div>
                      <span style={{ fontSize: "11px", color: "var(--text-muted)" }}>
                        Manage competitor accounts for trend scanning. Handles and links are auto-normalized.
                      </span>
                    </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0, flex: "1 1 auto" }}>
                      <input
                        ref={importFileRef}
                        type="file"
                        accept=".json,application/json"
                        onChange={handleImportCompetitors}
                        style={{ display: "none" }}
                      />
                      <button
                        type="button"
                        onClick={handleExportCompetitors}
                        disabled={competitors.length === 0}
                        style={{
                          display: "flex", alignItems: "center", gap: "5px",
                          padding: "7px 12px", borderRadius: "8px",
                          background: "rgba(255,255,255,0.04)",
                          border: "1px solid var(--border-subtle)",
                          color: competitors.length === 0 ? "var(--text-muted)" : "var(--text-secondary)",
                          fontSize: "12px", fontWeight: "600", cursor: competitors.length === 0 ? "not-allowed" : "pointer",
                          transition: "all 0.2s ease", whiteSpace: "nowrap",
                        }}
                      >
                        <Download size={13} />
                        <span>Export</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => importFileRef.current?.click()}
                        style={{
                          display: "flex", alignItems: "center", gap: "5px",
                          padding: "7px 12px", borderRadius: "8px",
                          background: "rgba(255,255,255,0.04)",
                          border: "1px solid var(--border-subtle)",
                          color: "var(--text-secondary)",
                          fontSize: "12px", fontWeight: "600", cursor: "pointer",
                          transition: "all 0.2s ease", whiteSpace: "nowrap",
                        }}
                      >
                        <Upload size={13} />
                        <span>Import</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setCompetitors((prev) => [...prev, { id: crypto.randomUUID(), _key: crypto.randomUUID(), name: "", instagram_handle: "", tiktok_handle: "", facebook_url: "", youtube_url: "", website_domain: "", search_keywords: [], active: 1 }])}
                        style={{
                          display: "flex", alignItems: "center", gap: "6px",
                          padding: "7px 14px", borderRadius: "8px",
                          background: "rgba(16, 185, 129, 0.12)",
                          border: "1px solid rgba(16, 185, 129, 0.35)",
                          color: "#10b981", fontSize: "12px", fontWeight: "700",
                          cursor: "pointer", transition: "all 0.2s ease", whiteSpace: "nowrap",
                        }}
                      >
                        <Plus size={14} />
                        <span>Add Competitor</span>
                      </button>
                    </div>
                  </div>

                  {competitorNotice && (
                    <div
                      style={{
                        marginBottom: "10px",
                        padding: "8px 12px",
                        borderRadius: "8px",
                        fontSize: "12px",
                        fontWeight: "600",
                        color: competitorNotice.isError ? "#ef4444" : "#10b981",
                        background: competitorNotice.isError ? "rgba(239, 68, 68, 0.1)" : "rgba(16, 185, 129, 0.1)",
                        border: `1px solid ${competitorNotice.isError ? "rgba(239, 68, 68, 0.3)" : "rgba(16, 185, 129, 0.3)"}`,
                      }}
                    >
                      {competitorNotice.message}
                    </div>
                  )}

                  {competitors.length === 0 ? (
                    <div style={{ padding: "24px", textAlign: "center", color: "var(--text-muted)", fontSize: "13px", borderRadius: "8px", border: "1px dashed var(--border-subtle)" }}>
                      No competitors configured yet. Click &quot;+ Add Competitor&quot; to start tracking.
                    </div>
                  ) : (
                    <div data-testid="competitor-table-scroll" style={{ display: "flex", flexDirection: "column", gap: "10px", overflowX: "auto", maxWidth: "100%", minWidth: 0 }}>
                      <div role="row" style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr 1fr 1.2fr 1fr 1.2fr 50px 40px", gap: "8px", padding: "0 4px", marginBottom: "2px", minWidth: "1040px" }}>
                        <span role="columnheader" style={{ fontSize: "10px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px" }}>Name</span>
                        <span role="columnheader" style={{ fontSize: "10px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px" }}>Instagram</span>
                        <span role="columnheader" style={{ fontSize: "10px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px" }}>TikTok</span>
                        <span role="columnheader" style={{ fontSize: "10px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px" }}>YouTube</span>
                        <span role="columnheader" style={{ fontSize: "10px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px" }}>Facebook Page URL</span>
                        <span role="columnheader" style={{ fontSize: "10px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px" }}>Website</span>
                        <span role="columnheader" style={{ fontSize: "10px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px" }}>Search keywords</span>
                        <span role="columnheader" style={{ fontSize: "10px", fontWeight: "700", color: "var(--text-muted)", textTransform: "uppercase", letterSpacing: "0.5px", textAlign: "center" }}>Active</span>
                        <span role="columnheader" aria-hidden="true" />
                      </div>
                      {competitors.map((comp, idx) => {
                        const key = rowKey(comp) || String(idx);
                        const rowStatus = competitorStatus[key];
                        const everyPlatformOff = comp.any_active === undefined ? !comp.active : !comp.any_active;
                        const dimmed = comp.is_direct === false || everyPlatformOff;
                        return (
                        <div key={key} data-testid="competitor-row" data-name={comp.name || ""}>
                        <div
                          role="row"
                          style={{
                            display: "grid",
                            gridTemplateColumns: "1fr 1fr 1fr 1fr 1.2fr 1fr 1.2fr 50px 40px",
                            gap: "8px",
                            alignItems: "center",
                            padding: "8px 4px",
                            borderRadius: "8px",
                            // Dimmed when the brand is Non-direct (show only) or every platform is off.
                            background: dimmed ? "rgba(255,255,255,0.005)" : "rgba(255,255,255,0.015)",
                            opacity: dimmed ? 0.5 : 1,
                            transition: "all 0.2s ease",
                            minWidth: "1040px",
                          }}
                        >
                          <input
                            type="text"
                            value={comp.name || ""}
                            onChange={(e) => updateCompetitorRow(idx, { name: e.target.value })}
                            ref={(el) => {
                              if (el) competitorRefs.current.set(key, el);
                              else competitorRefs.current.delete(key);
                            }}
                            aria-label={`${comp.name || `Row ${idx + 1}`} name`}
                            placeholder="e.g. Spa Ceylon"
                            style={{
                              width: "100%",
                              minWidth: 0,
                              padding: "8px 10px",
                              borderRadius: "6px",
                              background: "rgba(0,0,0,0.3)",
                              border: "1px solid var(--border-subtle)",
                              color: "#fff",
                              fontSize: "12px",
                            }}
                          />
                          <input
                            type="text"
                            value={comp.instagram_handle || ""}
                            onChange={(e) => updateCompetitorRow(idx, { instagram_handle: e.target.value })}
                            aria-label={`${comp.name || `Row ${idx + 1}`} Instagram link`}
                            placeholder="instagram.com/pagename"
                            style={{
                              width: "100%",
                              minWidth: 0,
                              padding: "8px 10px",
                              borderRadius: "6px",
                              background: "rgba(0,0,0,0.3)",
                              border: "1px solid var(--border-subtle)",
                              color: "#fff",
                              fontSize: "12px",
                              fontFamily: "var(--font-mono)",
                            }}
                          />
                          <input
                            type="text"
                            value={comp.tiktok_handle || ""}
                            onChange={(e) => updateCompetitorRow(idx, { tiktok_handle: e.target.value })}
                            aria-label={`${comp.name || `Row ${idx + 1}`} TikTok link`}
                            placeholder="tiktok.com/@pagename"
                            style={{
                              width: "100%",
                              minWidth: 0,
                              padding: "8px 10px",
                              borderRadius: "6px",
                              background: "rgba(0,0,0,0.3)",
                              border: "1px solid var(--border-subtle)",
                              color: "#fff",
                              fontSize: "12px",
                              fontFamily: "var(--font-mono)",
                            }}
                          />
                          <input
                            type="text"
                            value={comp.youtube_url || ""}
                            onChange={(e) => updateCompetitorRow(idx, { youtube_url: e.target.value })}
                            aria-label={`${comp.name || `Row ${idx + 1}`} YouTube link`}
                            placeholder="youtube.com/@pagename"
                            data-testid={`competitor-youtube-${idx}`}
                            style={{
                              width: "100%",
                              minWidth: 0,
                              padding: "8px 10px",
                              borderRadius: "6px",
                              background: "rgba(0,0,0,0.3)",
                              border: "1px solid var(--border-subtle)",
                              color: "#fff",
                              fontSize: "12px",
                              fontFamily: "var(--font-mono)",
                            }}
                          />
                          <input
                            type="text"
                            value={comp.facebook_url || ""}
                            onChange={(e) => updateCompetitorRow(idx, { facebook_url: e.target.value })}
                            aria-label={`${comp.name || `Row ${idx + 1}`} Facebook link`}
                            placeholder="facebook.com/pagename"
                            style={{
                              width: "100%",
                              minWidth: 0,
                              padding: "8px 10px",
                              borderRadius: "6px",
                              background: "rgba(0,0,0,0.3)",
                              border: "1px solid var(--border-subtle)",
                              color: "#fff",
                              fontSize: "12px",
                              fontFamily: "var(--font-mono)",
                            }}
                          />
                          <input
                            type="text"
                            value={comp.website_domain || ""}
                            onChange={(e) => updateCompetitorRow(idx, { website_domain: e.target.value })}
                            aria-label={`${comp.name || `Row ${idx + 1}`} website domain`}
                            placeholder="brand.lk"
                            data-testid={`competitor-website-${idx}`}
                            style={{
                              width: "100%",
                              minWidth: 0,
                              padding: "8px 10px",
                              borderRadius: "6px",
                              background: "rgba(0,0,0,0.3)",
                              border: "1px solid var(--border-subtle)",
                              color: "#fff",
                              fontSize: "12px",
                              fontFamily: "var(--font-mono)",
                            }}
                          />
                          <input
                            type="text"
                            value={searchKeywordsValue(comp.search_keywords)}
                            onChange={(e) => updateCompetitorRow(idx, { search_keywords: e.target.value })}
                            aria-label={`${comp.name || `Row ${idx + 1}`} TikTok search keywords`}
                            onBlur={() => {
                              // P5.2: the field is typed freely and cleaned when it loses
                              // focus, so a half-typed word is never deleted mid-keystroke.
                              const cleaned = normalizeSearchKeywords(comp.search_keywords);
                              if (searchKeywordsValue(comp.search_keywords) !== cleaned.join(", ")) {
                                updateCompetitorRow(idx, { search_keywords: cleaned });
                              }
                            }}
                            placeholder="extra keywords, comma separated"
                            title="Extra TikTok search keywords for this competitor (optional)"
                            data-testid={`competitor-keywords-${idx}`}
                            style={{
                              width: "100%",
                              minWidth: 0,
                              padding: "8px 10px",
                              borderRadius: "6px",
                              background: "rgba(0,0,0,0.3)",
                              border: "1px solid var(--border-subtle)",
                              color: "#fff",
                              fontSize: "12px",
                              fontFamily: "var(--font-mono)",
                            }}
                          />
                          <div style={{ display: "flex", justifyContent: "center" }}>
                            <button
                              type="button"
                              onClick={() => updateCompetitorRow(idx, comp.active ? { active: 0, any_active: 0 } : { active: 1, any_active: 1 })}
                              aria-label={`${comp.name || `Row ${idx + 1}`} active`}
                              aria-pressed={Boolean(comp.active)}
                              style={{
                                background: "transparent",
                                border: "none",
                                cursor: "pointer",
                                color: comp.active ? "#10b981" : "#6b7280",
                                display: "flex",
                                alignItems: "center",
                                padding: "4px",
                                transition: "color 0.2s ease",
                              }}
                              title={comp.active ? "Active — click to disable" : "Disabled — click to enable"}
                            >
                              {comp.active ? <ToggleRight size={22} /> : <ToggleLeft size={22} />}
                            </button>
                          </div>
                          <div style={{ display: "flex", justifyContent: "center" }}>
                            <button
                              type="button"
                              onClick={() => requestDeleteCompetitor(idx)}
                              aria-label={`Delete ${comp.name || `row ${idx + 1}`}`}
                              style={{
                                background: "transparent",
                                border: "none",
                                cursor: "pointer",
                                color: "#6b7280",
                                display: "flex",
                                alignItems: "center",
                                padding: "4px",
                                transition: "color 0.15s ease",
                              }}
                              onMouseEnter={(e) => (e.currentTarget.style.color = "#ef4444")}
                              onMouseLeave={(e) => (e.currentTarget.style.color = "#6b7280")}
                              title="Remove competitor"
                            >
                              <Trash2 size={15} />
                            </button>
                          </div>
                        </div>
                        <CompetitorSwitches
                          comp={comp}
                          idx={idx}
                          onChange={(patch) => updateCompetitorRow(idx, patch)}
                        />
                        {rowStatus && rowStatus.state !== "draft" && (
                          <span
                            data-testid="competitor-row-status"
                            role="status"
                            style={{
                              display: "block",
                              padding: "0 4px 4px",
                              fontSize: "11px",
                              fontWeight: "600",
                              color:
                                rowStatus.state === "error"
                                  ? "#ef4444"
                                  : rowStatus.state === "saved"
                                    ? "#10b981"
                                    : "var(--text-muted)",
                            }}
                          >
                            {rowStatus.state === "pending" || rowStatus.state === "saving"
                              ? "Saving…"
                              : rowStatus.state === "saved"
                                ? "Saved"
                                : rowStatus.message || "Not saved"}
                          </span>
                        )}
                        {comp.verified_at && (
                          <span
                            data-testid="competitor-row-status"
                            role="status"
                            style={{
                              display: "block",
                              padding: "0 4px 4px",
                              fontSize: "11px",
                              fontWeight: "600",
                              color: "#38bdf8",
                            }}
                            title={`A scrape of this link returned the profile on ${new Date(comp.verified_at).toLocaleString()}`}
                          >
                            Link verified {new Date(comp.verified_at).toLocaleDateString()}
                          </span>
                        )}
                        </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}

          {activeSection !== "password" && (
          <div
            style={{
              marginTop: "32px",
              paddingTop: "20px",
              borderTop: "1px solid var(--border-subtle)",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
            }}
          >
            {/* RUN 11 / F-12: the async save outcome is announced, not just painted. */}
            {savedNotice ? (
              <span role="status" aria-live="polite" style={{ fontSize: "12px", color: "#10b981", fontWeight: "600" }}>
                Settings, thresholds & API keys saved in real time!
              </span>
            ) : saveError ? (
              <span data-testid="settings-save-error" role="alert" style={{ fontSize: "12px", color: "#ef4444", fontWeight: "600" }}>
                {saveError}
              </span>
            ) : (
              <span />
            )}

            <button
              onClick={handleSave}
              disabled={isSaving || settingsLoadFailed}
              title={settingsLoadFailed ? "Reload the settings before saving" : undefined}
              style={{
                background: isSaving || settingsLoadFailed ? "var(--text-muted)" : "linear-gradient(135deg, var(--accent-fill), var(--accent-deep))",
                color: "#fff",
                padding: "10px 24px",
                borderRadius: "8px",
                border: "none",
                fontWeight: "700",
                fontSize: "13px",
                display: "flex",
                alignItems: "center",
                gap: "8px",
                cursor: isSaving || settingsLoadFailed ? "not-allowed" : "pointer",
                transition: "all 0.2s ease",
              }}
            >
              <Check size={16} />
              <span>{isSaving ? "Saving..." : "Save Changes"}</span>
            </button>
          </div>
          )}
        </div>
      </div>
      <CompetitorDeleteDialog
        target={deleteTarget}
        busy={deleteBusy}
        onCancel={() => { if (!deleteBusy) setDeleteTarget(null); }}
        onConfirm={confirmDeleteCompetitor}
      />
    </div>
  );
}
