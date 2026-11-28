"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import {
  getChanges,
  getPrices,
  getReview,
  getScan,
  getStores,
  startScan as startScanRequest,
} from "@/lib/productIntel/api.js";
import { invalidate } from "@/lib/productIntel/cache.js";
import { PRODUCT_INTEL_TABS, resolveTab } from "@/lib/productIntel/constants.js";
import { summariseScan } from "@/lib/productIntel/scanPlan.js";
import useDataVersion from "@/lib/productIntel/version.js";
import PageStatus from "@/app/components/PageStatus";
import DismissibleNotice from "@/app/competitors/DismissibleNotice";
import BrandPresenceTab from "./BrandPresenceTab";
import HowMatchingWorks from "./HowMatchingWorks";
import PriceChangesTab from "./PriceChangesTab";
import PriceComparisonTab from "./PriceComparisonTab";
import ProductIntelHeader from "./ProductIntelHeader";
import RefreshIndicator from "./RefreshIndicator";
import ReviewQueueTab from "./ReviewQueueTab";
import ScanPopup from "./ScanPopup";
import Skeleton from "./Skeleton";
import TabBar from "./TabBar";
import { PI_THEME } from "./piTheme";
import usePrefetchScheduler from "./usePrefetchScheduler";

function readParams() {
  if (typeof window === "undefined") return new URLSearchParams();
  return new URLSearchParams(window.location.search);
}

function useUrlState() {
  const [params, setParamsState] = useState(() => new URLSearchParams());
  useEffect(() => {
    setParamsState(readParams());
    const onPop = () => setParamsState(readParams());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const setParams = useCallback((updates) => {
    setParamsState((current) => {
      const next = new URLSearchParams(current);
      for (const [key, value] of Object.entries(updates || {})) {
        if (value === null || value === undefined || value === "") next.delete(key);
        else next.set(key, String(value));
      }
      if (typeof window !== "undefined") {
        const query = next.toString();
        window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);
      }
      return next;
    });
  }, []);
  return [params, setParams];
}

export default function ProductIntelPage() {
  const [params, setParams] = useUrlState();
  const [scanOpen, setScanOpen] = useState(false);
  const [scanId, setScanId] = useState(null);
  const [howOpen, setHowOpen] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [lastScan, setLastScan] = useState(null);
  // 1.2: the status card shows the OLDEST competitor scan (that is the useful
  // figure: it is how stale the comparison could be), with our own catalogue
  // scan beside it. Showing the newest of all scans would let a fresh own-store
  // scan hide a competitor that has not run in a week.
  const [oldestCompetitorScan, setOldestCompetitorScan] = useState(null);
  const [ownScan, setOwnScan] = useState(null);
  const [storeSummary, setStoreSummary] = useState({ competitors: 0, attention: 0 });
  const [lastLoadedAt, setLastLoadedAt] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [background, setBackground] = useState(null);
  const [scanError, setScanError] = useState(null);
  // A queued scan with wake disabled waits for a manually started worker.
  const [queuedWithoutWorker, setQueuedWithoutWorker] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [toast, setToast] = useState(null);

  const tab = resolveTab(params.get("tab"));
  const { version } = useDataVersion({ enabled: true });

  const loadLastScan = useCallback(async () => {
    try {
      const result = await getStores();
      const data = result?.data ?? result;
      const latest =
        (data.stores || [])
          .map((store) => store.latest)
          .filter(Boolean)
          .sort((left, right) =>
            String(right.finished_at || right.created_at).localeCompare(
              String(left.finished_at || left.created_at),
            ),
          )[0] || null;
      setLastScan(latest);
      // 1.2: split the scans into competitors and our own catalogue. The header
      // shows the OLDEST competitor scan, never the newest overall, so a fresh
      // own-catalogue scan cannot disguise a stale competitor.
      const stores = data.stores || [];
      const competitorScans = stores
        .filter((store) => !store.is_own && store.latest)
        .map((store) => store.latest);
      const own = stores.find((store) => store.is_own);
      const oldest =
        competitorScans
          .slice()
          .sort((left, right) =>
            String(left.finished_at || left.created_at).localeCompare(
              String(right.finished_at || right.created_at),
            ),
          )[0] || null;
      setOldestCompetitorScan(oldest);
      setOwnScan(own?.latest || null);
      setStoreSummary({
        competitors: stores.filter((store) => !store.is_own && store.is_enabled).length,
        attention: stores.filter(
          (store) =>
            !store.is_own &&
            (!store.latest || String(store.latest.status || "") === "failed"),
        ).length,
      });
      setLastLoadedAt(Date.now());
      setLoadError(null);
      return data;
    } catch (error) {
      setLoadError(error?.message || "Could not load stores");
      return null;
    }
  }, []);

  useEffect(() => {
    loadLastScan();
  }, [loadLastScan, refreshKey, version]);

  // A scan that finishes or fails raises one toast, then clears itself. The
  // notification is an addition, never a replacement for the status line.
  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), 8000);
    return () => clearTimeout(timer);
  }, [toast]);

  async function refreshNow() {
    setRefreshing(true);
    invalidate();
    setRefreshKey((value) => value + 1);
    await loadLastScan();
    setRefreshing(false);
  }

  useEffect(() => {
    if (!scanId) return undefined;
    let active = true;
    let timer = null;
    const tick = async () => {
      try {
        const data = await getScan(scanId);
        if (!active) return;
        const terminal = !["queued", "running"].includes(String(data.scan?.status || ""));
        if (terminal) {
          setBackground(data);
          setRefreshKey((value) => value + 1);
          const summary = summariseScan(data.scan, data.stores || []);
          setToast({ tone: data.scan?.status === "failed" ? "error" : "ok", text: summary.text });
          setScanId(null);
          return;
        }
        timer = setTimeout(tick, 5000);
      } catch {
        if (active) timer = setTimeout(tick, 5000);
      }
    };
    timer = setTimeout(tick, 3000);
    return () => {
      active = false;
      if (timer) clearTimeout(timer);
    };
  }, [scanId]);

  const prefetchTasks = useMemo(() => {
    const firstPage = new URLSearchParams({ page: "1" });
    const tasks = [];
    if (tab !== "prices") tasks.push({ run: () => getPrices(firstPage) });
    if (tab !== "changes") tasks.push({ run: () => getChanges(firstPage) });
    return tasks;
  }, [tab]);

  usePrefetchScheduler(prefetchTasks, { enabled: Boolean(lastLoadedAt) });

  function setTab(nextTab) {
    setParams({ tab: nextTab, page: "1", trust: "" });
  }

  function navigate(nextTab, updates = {}) {
    setParams({ tab: nextTab, page: "1", trust: "", ...updates });
  }

  async function handleStart(request) {
    setScanError(null);
    try {
      const result = await startScanRequest(request);
      setScanId(result.scan?.id || null);
      setQueuedWithoutWorker(
        result.wake?.enabled === false && result.scan?.status === "queued",
      );
      setBackground(null);
      setRefreshKey((value) => value + 1);
      return result;
    } catch (failure) {
      setScanError(failure.message);
      throw failure;
    }
  }

  function handleComplete() {
    setRefreshKey((value) => value + 1);
    loadLastScan();
  }

  const tabProps = {
    params,
    setParams,
    refreshKey,
    onNavigate: navigate,
    onScan: () => setScanOpen(true),
    onHowMatching: () => setHowOpen(true),
  };

  // 1.3: the Review Queue tab carries its own count, the way Competitor Intel's
  // tabs carry theirs. The count comes from the review endpoint, so it is the
  // real queue size and not a guess.
  const [reviewCount, setReviewCount] = useState(null);
  useEffect(() => {
    let cancelled = false;
    getReview(new URLSearchParams({ view: "pending", page: "1" }))
      .then((payload) => {
        if (cancelled) return;
        const total = payload?.pages ? payload.total : (payload?.rows || []).length;
        setReviewCount(Number.isFinite(Number(total)) ? Number(total) : null);
      })
      .catch(() => {
        if (!cancelled) setReviewCount(null);
      });
    return () => {
      cancelled = true;
    };
  }, [refreshKey, version]);

  const TABS = useMemo(
    () =>
      PRODUCT_INTEL_TABS.map((item) =>
        item.id === "review" && reviewCount !== null ? { ...item, count: reviewCount } : item,
      ),
    [reviewCount],
  );

  return (
    <main className="pi-shell">
      <style>{PI_THEME}</style>
      <PageStatus message="Product Intel ready" />
      <ProductIntelHeader
        state={
          background || scanId
            ? "scanning"
            : storeSummary.attention > 0
              ? "attention"
              : "idle"
        }
        lastCompetitorScan={oldestCompetitorScan}
        ownScan={ownScan}
        competitorCount={storeSummary.competitors}
        onScan={() => setScanOpen(true)}
        onHowMatching={() => setHowOpen(true)}
        refreshLabel="Refresh"
        refreshIndicator={
          <RefreshIndicator at={lastLoadedAt} onRefresh={refreshNow} busy={refreshing} />
        }
      />

      {loadError && (
        <div className="pi-notice pi-notice-error" style={{ marginTop: 12 }} role="alert">
          Product Intel could not load its store list. {loadError}
        </div>
      )}

      {scanError && (
        <DismissibleNotice
          kind="product-intel-scan-error"
          dismissKey={scanError}
          error
          style={{ marginTop: 12 }}
        >
          {scanError}
        </DismissibleNotice>
      )}

      {queuedWithoutWorker && (
        <div
          role="status"
          data-testid="queued-no-worker"
          className="pi-notice pi-notice-warn"
          style={{ marginTop: 12 }}
        >
          A scan is queued and waiting for a Product Intel worker. Automatic start-up is off, so it
          will not begin until a worker is running. Nothing is lost.
        </div>
      )}

      {background && (
        <DismissibleNotice
          kind="product-intel-background-scan"
          dismissKey={`${background.scan?.id}-${background.scan?.finished_at}`}
          style={{ marginTop: 12 }}
          aria-live="polite"
        >
          <span>{summariseScan(background.scan, background.stores || []).text}</span>
        </DismissibleNotice>
      )}

      <TabBar tabs={TABS} active={tab} onChange={setTab} />

      <div className="pi-content" role="tabpanel" aria-label={TABS.find((item) => item.id === tab)?.label}>
        {tab === "prices" && (
          <PriceComparisonTab
            {...tabProps}
            skeleton={<Skeleton rows={8} />}
          />
        )}
        {tab === "brands" && <BrandPresenceTab {...tabProps} skeleton={<Skeleton rows={8} />} />}
        {tab === "changes" && <PriceChangesTab {...tabProps} skeleton={<Skeleton rows={6} />} />}
        {tab === "review" && <ReviewQueueTab {...tabProps} skeleton={<Skeleton rows={4} />} />}
      </div>

      <ScanPopup
        open={scanOpen}
        onClose={() => setScanOpen(false)}
        onStart={handleStart}
        onComplete={handleComplete}
        lastScan={lastScan}
      />
      <HowMatchingWorks open={howOpen} onClose={() => setHowOpen(false)} />

      {toast && (
        <div className={`pi-toast pi-toast-${toast.tone}`} role="status" data-testid="scan-toast">
          <span>{toast.text}</span>
          <button type="button" className="pi-link-button" onClick={() => setToast(null)} aria-label="Dismiss notification">
            Dismiss
          </button>
        </div>
      )}
    </main>
  );
}
