"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  getChanges,
  getPricesSnapshot,
  getReview,
  getScan,
  getStores,
  startScan as startScanRequest,
  unwrapCached,
} from "@/lib/productIntel/api.js";
import { invalidate } from "@/lib/productIntel/cache.js";
import { downloadExport, exportSummary } from "@/lib/productIntel/exportDownload.js";
import { PRODUCT_INTEL_TABS, resolveTab } from "@/lib/productIntel/constants.js";
import { headerState, liveScanFromScans, liveScanIdFrom } from "@/lib/productIntel/liveScan.js";
import { scanBannerState } from "@/lib/productIntel/scanBanner.js";
import { summariseScan } from "@/lib/productIntel/scanPlan.js";
import { scanResultBanner } from "@/lib/productIntel/scanUi.js";
import useDataVersion from "@/lib/productIntel/version.js";
import PageStatus from "@/app/components/PageStatus";
import DismissibleNotice from "@/app/competitors/DismissibleNotice";
import BrandPresenceTab from "./BrandPresenceTab";
import ProductIntelBanner from "./ProductIntelBanner";
import HowMatchingWorks from "./HowMatchingWorks";
import PriceChangesTab from "./PriceChangesTab";
import PriceComparisonTab from "./PriceComparisonTab";
import ProductIntelHeader from "./ProductIntelHeader";
import ReviewQueueTab from "./ReviewQueueTab";
import ScanPopup from "./ScanPopup";
import Skeleton from "./Skeleton";
import TabBar from "./TabBar";
import { PI_THEME } from "./piTheme";
import { friendlyScanError } from "./scanPopupHelpers";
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
  // The URL is written after the render, never inside the state updater: the
  // router reacts to replaceState, which React rejects while it is rendering.
  const written = useRef(false);
  useEffect(() => {
    if (!written.current) return;
    const query = params.toString();
    const url = `${window.location.pathname}${query ? `?${query}` : ""}`;
    // A tab change is a history entry, so Back returns to the previous tab.
    // Filters and paging only replace the current one.
    const shown = new URLSearchParams(window.location.search).get("tab");
    const method = resolveTab(shown) === resolveTab(params.get("tab")) ? "replaceState" : "pushState";
    window.history[method](null, "", url);
  }, [params]);
  const setParams = useCallback((updates) => {
    written.current = true;
    setParamsState((current) => {
      const next = new URLSearchParams(current);
      for (const [key, value] of Object.entries(updates || {})) {
        if (value === null || value === undefined || value === "") next.delete(key);
        else next.set(key, String(value));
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
  // CHECKPOINT 13 D15.4: these start as NULL, not 0. An unknown count renders "—";
  // a real zero renders "0". Starting at 0 made a not-yet-loaded value look like a
  // true zero, which is exactly how the header said "no verified matches yet"
  // while 1,439 verified matches existed.
  const [storeSummary, setStoreSummary] = useState({ competitors: null, attention: null });
  const [verifiedMatches, setVerifiedMatches] = useState(null);
  const [lastLoadedAt, setLastLoadedAt] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [background, setBackground] = useState(null);
  const [scanError, setScanError] = useState(null);
  // CHECKPOINT 17: the REAL wake outcome of the last Scan, and the live scan
  // progress (including the shared worker heartbeat). The banner is derived from
  // these; the old "Automatic start-up is off" flag is gone.
  const [wakeResult, setWakeResult] = useState(null);
  const [liveScan, setLiveScan] = useState(null);
  // PART B: the live parent scan id from product_intel_scans (queued/running),
  // read from the SAME source the page uses for its own progress poll. The Scan
  // popup needs it because a store's `latest` row can hide an older live scan.
  const [liveScanId, setLiveScanId] = useState(null);
  // Resume an in-flight scan ONCE per mount. The stores response is cached, so
  // re-reading it after a finished scan must not reopen a stale banner.
  const resumedScanRef = useRef(false);
  const [loadError, setLoadError] = useState(null);
  const [toast, setToast] = useState(null);
  const [resultDetailsOpen, setResultDetailsOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState(null);

  const tab =resolveTab(params.get("tab"));
  const { version } = useDataVersion({ enabled: true });

  const loadLastScan = useCallback(async () => {
    try {
      const result = await getStores();
      // `getStores` is cached, so it returns the cache envelope; `.data` is the
      // payload. Reading the envelope directly made every field below undefined.
      const data = unwrapCached(result) || {};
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
      // Our catalogue's date and product count come from the last COMPLETE
      // full sync only. A blocked own-store scan must not replace either.
      setOwnScan(own?.last_complete || null);
      // The counts come from the route, measured on the server. A missing value is
      // null ("—"), never a fabricated 0.
      const counts = data.counts || {};
      const competitors =
        Number.isFinite(Number(counts.competitors))
          ? Number(counts.competitors)
          : stores.filter((store) => !store.is_own).length;
      setStoreSummary({
        competitors,
        attention: stores.filter(
          (store) =>
            !store.is_own &&
            (!store.latest || String(store.latest.status || "") === "failed"),
        ).length,
      });
      setVerifiedMatches(
        Number.isFinite(Number(counts.verified_matches))
          ? Number(counts.verified_matches)
          : null,
      );
      // A scan already in flight is resumed after a reload, so the banner can
      // show Queued / Starting / Running without starting anything twice. The id
      // is kept even after the one-time resume, because the Scan popup needs the
      // same live parent (a newer Partial store row must not hide it).
      const serverLiveScan = liveScanFromScans(data.scans);
      const serverLiveScanId = liveScanIdFrom(data.scans);
      setLiveScanId(serverLiveScanId);
      if (serverLiveScanId && !resumedScanRef.current) {
        resumedScanRef.current = true;
        setScanId(serverLiveScanId);
        if (serverLiveScan) {
          setLiveScan((current) => current || { scan: serverLiveScan, stores: [], worker: null, jobs: [] });
        }
      }
      setLastLoadedAt(Date.now());
      setLoadError(null);
      return data;
    } catch (error) {
      setLoadError(error?.message || "Could not load stores");
      // A failed load leaves the counts UNKNOWN rather than zero.
      setVerifiedMatches(null);
      setStoreSummary({ competitors: null, attention: null });
      return null;
    }
  }, []);

  useEffect(() => {
    loadLastScan();
  }, [loadLastScan, refreshKey, version]);

  // A scan that finishes or fails raises one toast, then clears itself. The
  // notification is an addition, never a replacement for the status line.
  useEffect(() => {
    // Errors never auto-dismiss: the result banner stays until it is dismissed.
    if (!toast || toast.tone === "error") return undefined;
    const timer = setTimeout(() => setToast(null), 8000);
    return () => clearTimeout(timer);
  }, [toast]);

  async function exportWorkbook() {
    if (exporting) return;
    setExporting(true);
    setExportError(null);
    try {
      const { fileName, counts } = await downloadExport();
      setToast({ tone: "ok", text: exportSummary(fileName, counts) });
    } catch (failure) {
      setExportError(failure?.message || "The export could not be built.");
    } finally {
      setExporting(false);
    }
  }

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
        setLiveScan(data);
        const terminal = !["queued", "running"].includes(String(data.scan?.status || ""));
        if (terminal) {
          setBackground(data);
          setResultDetailsOpen(false);
          setLiveScan(null);
          setLiveScanId(null);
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
    // The prefetch must hit the SAME endpoint each tab actually loads, or it
    // pays for a payload nothing renders. Price Comparison reads the compact
    // snapshot (`?snapshot=1`); the plain `/prices` path is its fallback only.
    if (tab !== "prices") tasks.push({ run: () => getPricesSnapshot() });
    if (tab !== "changes") tasks.push({ run: () => getChanges(firstPage) });
    return tasks;
  }, [tab]);

  usePrefetchScheduler(prefetchTasks, { enabled: Boolean(lastLoadedAt) });

  function setTab(nextTab) {
    setParams({ tab: nextTab, page: "1", trust: "", match: "" });
  }

  function navigate(nextTab, updates = {}) {
    setParams({ tab: nextTab, page: "1", trust: "", match: "", ...updates });
  }

  async function handleStart(request) {
    setScanError(null);
    try {
      const result = await startScanRequest(request);
      setScanId(result.scan?.id || null);
      setLiveScanId(result.scan?.id ? String(result.scan.id) : null);
      // The REAL wake outcome (started / already running / disabled / failed).
      // A failed wake never fails the enqueue: the rows are already inserted.
      setWakeResult(result.wake || null);
      // Seed the banner from the POST itself, so it is correct immediately; the
      // first progress poll (3 s) then adds the shared worker heartbeat.
      setLiveScan({
        scan: result.scan || null,
        stores: result.stores || [],
        worker: null,
      });
      setBackground(null);
      setRefreshKey((value) => value + 1);
      return result;
    } catch (failure) {
      setScanError(failure.message);
      throw failure;
    }
  }

  function handleComplete(data) {
    if (data?.scan && !["queued", "running"].includes(String(data.scan.status || ""))) {
      setBackground(data);
      setResultDetailsOpen(false);
      setLiveScan(null);
      setLiveScanId(null);
      setScanId(null);
    }
    setRefreshKey((value) => value + 1);
    loadLastScan();
  }

  function handleScanUpdate(data) {
    if (data?.scan) {
      setLiveScan(data);
    }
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
  //
  // CHECKPOINT 13 D15.4: this read `payload.pages` / `payload.total` off the
  // CACHE ENVELOPE, so `total` was undefined and `rows` came back empty; the badge
  // showed 0 while the queue held 200. `unwrapCached` returns the endpoint payload,
  // whose `counts.pending` is the pending queue size shown in the tab.
  const [reviewCount, setReviewCount] = useState(null);
  useEffect(() => {
    let cancelled = false;
    getReview(new URLSearchParams({ view: "pending", page: "1" }))
      .then((result) => {
        if (cancelled) return;
        const payload = unwrapCached(result) || {};
        const pending = payload?.counts?.pending;
        const fallback = payload?.total;
        const value = Number.isFinite(Number(pending))
          ? Number(pending)
          : Number.isFinite(Number(fallback))
            ? Number(fallback)
            : null;
        setReviewCount(value);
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

  // The banner reads real rows: the live scan, the per-store states and the
  // shared worker heartbeat. It renders nothing when nothing is queued or
  // running, so an idle page has no banner at all.
  const scanBanner = scanBannerState({
    scan: liveScan?.scan || null,
    stores: liveScan?.stores || [],
    worker: liveScan?.worker || null,
    wake: wakeResult,
    jobs: liveScan?.jobs || [],
    now: Date.now(),
  });
  const resultBanner = background
    ? scanResultBanner(background.scan, background.stores || [], Date.now())
    : null;
  const resultRetryDisabled = Boolean(
    resultBanner?.retryAt && Date.parse(resultBanner.retryAt) > Date.now(),
  );

  /**
   * The header pill, from real rows only. `background` is deliberately absent:
   * it holds a FINISHED scan so the summary notice can render, and reading it
   * here is exactly what left the pill saying "Scanning" after a scan completed.
   */
  const headerPillState = headerState({
    scan: liveScan?.scan || null,
    trackedId: liveScanId || scanId,
    attention: storeSummary.attention,
  });

  return (
    <main className="pi-shell">
      <style>{PI_THEME}</style>
      <PageStatus message="Product Intel ready" />
      <ProductIntelHeader
        state={headerPillState}
        lastCompetitorScan={oldestCompetitorScan}
        ownScan={ownScan}
        verifiedMatches={verifiedMatches}
        competitorCount={storeSummary.competitors}
        onScan={() => setScanOpen(true)}
        onHowMatching={() => setHowOpen(true)}
        updatedAt={lastLoadedAt}
        onRefresh={refreshNow}
        refreshing={refreshing}
        onRefreshClick={refreshNow}
        onExport={exportWorkbook}
        exporting={exporting}
      />

      {exportError && (
        <div className="pi-notice pi-notice-error" style={{ marginTop: 12 }} role="alert" data-testid="export-error">
          The Excel export failed. {exportError}{" "}
          <button type="button" className="pi-link-button" onClick={exportWorkbook}>
            Retry
          </button>{" "}
          <button type="button" className="pi-link-button" onClick={() => setExportError(null)}>
            Dismiss
          </button>
        </div>
      )}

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

      {scanBanner && (
        <ProductIntelBanner
          testId="scan-banner"
          state={scanBanner.state}
          tone={scanBanner.tone === "ok" ? "success" : scanBanner.tone === "warn" ? "partial" : "info"}
          title={scanBanner.title}
          detail={scanBanner.text}
          actions={[{ label: "View scan", secondary: true, onClick: () => setScanOpen(true) }]}
        />
      )}

      {resultBanner && (
        <ProductIntelBanner
          testId="scan-result-banner"
          tone={resultBanner.tone}
          title={resultBanner.title}
          detail={resultBanner.detail}
          onDismiss={() => setBackground(null)}
          actions={[
            ...(resultBanner.storeIds.length
              ? [
                  {
                    label: resultRetryDisabled ? resultBanner.retryLabel : "Retry",
                    primary: true,
                    disabled: resultRetryDisabled,
                    onClick: () => {
                      handleStart({
                        storeIds: resultBanner.storeIds,
                        mode: background?.scan?.mode || "full_catalogue",
                        scope: background?.scan?.scope || "full_catalogue",
                      }).catch(() => {});
                    },
                  },
                ]
              : []),
            ...(resultBanner.technical
              ? [
                  {
                    label: "Details",
                    secondary: true,
                    onClick: () => setResultDetailsOpen((value) => !value),
                  },
                ]
              : []),
          ]}
        >
          {resultDetailsOpen && resultBanner.technical ? (
            <div data-testid="scan-result-detail" style={{ marginTop: 8 }}>
              <div style={{ fontSize: 12, color: "var(--text-primary)", lineHeight: 1.5 }}>
                {friendlyScanError({ message: resultBanner.technical })}
              </div>
              <details className="pi-disclosure" style={{ marginTop: 6 }}>
                <summary className="pi-disclosure-summary" style={{ fontSize: 11 }}>
                  Technical details
                </summary>
                <div
                  style={{
                    marginTop: 4,
                    fontSize: 11,
                    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
                    color: "var(--text-muted)",
                    overflowWrap: "anywhere",
                  }}
                >
                  {resultBanner.technical}
                </div>
              </details>
            </div>
          ) : null}
        </ProductIntelBanner>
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
        onScanUpdate={handleScanUpdate}
        lastScan={lastScan}
        liveScanId={liveScanId}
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
