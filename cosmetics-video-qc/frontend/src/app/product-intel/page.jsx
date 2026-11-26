"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  getBrands,
  getChanges,
  getPrices,
  getReview,
  getScan,
  getStores,
  startScan as startScanRequest,
} from "@/lib/productIntel/api.js";
import { invalidate } from "@/lib/productIntel/cache.js";
import { PRODUCT_INTEL_TABS, TAB_IDS } from "@/lib/productIntel/constants.js";
import { summariseScan } from "@/lib/productIntel/scanPlan.js";
import useDataVersion from "@/lib/productIntel/version.js";
import PageStatus from "@/app/components/PageStatus";
import DismissibleNotice from "@/app/competitors/DismissibleNotice";
import BrandPresenceTab from "./BrandPresenceTab";
import HowMatchingWorks from "./HowMatchingWorks";
import OverviewTab from "./OverviewTab";
import PriceChangesTab from "./PriceChangesTab";
import PriceComparisonTab from "./PriceComparisonTab";
import ProductIntelHeader from "./ProductIntelHeader";
import RefreshIndicator from "./RefreshIndicator";
import ReviewQueueTab from "./ReviewQueueTab";
import ScanDialog from "./ScanDialog";
import ScanProgressDialog from "./ScanProgressDialog";
import Skeleton from "./Skeleton";
import StoresScansTab from "./StoresScansTab";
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

const styles = `
  .pi-shell { max-width: 1560px; margin: 0 auto; padding: 22px 22px 48px; }
  .pi-tabs-wrap { position: relative; margin-top: 14px; }
  .pi-tabs { display: flex; gap: 5px; overflow-x: auto; padding-bottom: 4px; scrollbar-width: none; }
  .pi-tabs::-webkit-scrollbar { display: none; }
  /* Right-edge fade: a hint that more tabs are reachable. */
  .pi-tabs-wrap::after {
    content: "";
    position: absolute;
    top: 0;
    right: 0;
    width: 42px;
    height: 100%;
    pointer-events: none;
    background: linear-gradient(to right, rgba(8,10,15,0), rgba(8,10,15,0.95));
  }
  .pi-tabs-wrap[data-at-end="true"]::after { display: none; }
  .pi-tab { flex: 0 0 auto; padding: 8px 12px; border-radius: 9px; border: 1px solid transparent; background: transparent; color: var(--text-secondary); font-size: 12px; font-weight: 800; cursor: pointer; }
  .pi-tab[aria-selected="true"] { color: #fff; background: rgba(56,189,248,0.12); border-color: rgba(56,189,248,0.35); }
  .pi-tab:hover { color: #fff; }
  .pi-tab:focus-visible { outline: 2px solid #38bdf8; outline-offset: 2px; }
  .pi-content { margin-top: 14px; }
  .pi-banner { margin-top: 12px; }
  .pi-price-cards, .pi-stores-cards, .pi-changes-cards, .pi-scan-cards { display: none; }
  .pi-filters-toggle { display: none; }
  /* Price Comparison: cards below 900 so the cheapest column is never cut. */
  @media (max-width: 900px) {
    .pi-shell { padding: 16px 12px 36px; }
    .pi-tabs { gap: 3px; }
    .pi-tab { padding: 7px 9px; font-size: 11px; }
    .pi-price-table { display: none; }
    .pi-price-cards { display: grid; gap: 9px; margin-top: 14px; }
    .pi-filters-toggle { display: inline-flex; align-items: center; }
    .pi-filters-panel[data-open="false"] { display: none; }
  }
  @media (max-width: 700px) {
    .pi-store-bar { grid-template-columns: minmax(80px, 96px) 1fr minmax(70px, 104px) !important; }
    .pi-stores-table, .pi-changes-table, .pi-scan-table { display: none; }
    .pi-stores-cards, .pi-changes-cards, .pi-scan-cards { display: grid; gap: 9px; margin-top: 12px; }
  }
  @media (max-width: 640px) {
    /* Evidence columns are cramped at phone width. The table scrolls inside its
       own box; it must never widen the page, so the wrapper is clipped and the
       cells wrap rather than forcing a minimum. */
    .pi-evidence { max-width: 100%; overflow-x: auto; }
    .pi-evidence table { min-width: 0; width: 100%; table-layout: fixed; }
    .pi-evidence td, .pi-evidence th { word-break: break-word; font-size: 9px; }
    .pi-review-grid { grid-template-columns: 1fr !important; }
    .pi-shell h1 { font-size: 20px !important; }
  }
`;

export default function ProductIntelPage() {
  const [params, setParams] = useUrlState();
  const [scanOpen, setScanOpen] = useState(false);
  const [progressOpen, setProgressOpen] = useState(false);
  const [scanId, setScanId] = useState(null);
  const [wake, setWake] = useState(null);
  const [howOpen, setHowOpen] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [lastScan, setLastScan] = useState(null);
  const [lastLoadedAt, setLastLoadedAt] = useState(null);
  const [refreshing, setRefreshing] = useState(false);
  const [background, setBackground] = useState(null);
  const [scanError, setScanError] = useState(null);
  // A queued scan with wake disabled waits for a manually started worker.
  const [queuedWithoutWorker, setQueuedWithoutWorker] = useState(false);
  const [tabsAtEnd, setTabsAtEnd] = useState(false);
  const tabsRef = useRef(null);
  const tabsWrapRef = useRef(null);
  const selectedTabRef = useRef(null);

  // Keep the selected tab reachable: scroll it into view on mount and on
  // change, and hide the fade when the strip is already at its end.
  const onTabsScroll = useCallback(() => {
    const strip = tabsRef.current;
    if (!strip) return;
    setTabsAtEnd(strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 4);
  }, []);

  const tab = TAB_IDS.includes(params.get("tab")) ? params.get("tab") : "overview";

  useEffect(() => {
    const strip = tabsRef.current;
    const button = selectedTabRef.current;
    if (strip && button) {
      const left = button.offsetLeft - strip.clientWidth / 2 + button.clientWidth / 2;
      strip.scrollTo({ left: Math.max(0, left), behavior: "smooth" });
    }
    onTabsScroll();
  }, [tab, onTabsScroll]);
  const trustMode = params.get("trust") === "expanded" ? "expanded" : "strict";
  const showTrust = tab === "overview" || tab === "prices";
  const { version } = useDataVersion({ enabled: true });

  const loadLastScan = useCallback(async () => {
    try {
      const result = await getStores();
      const data = result?.data ?? result;
      const latest = (data.stores || [])
        .map((store) => store.latest)
        .filter(Boolean)
        .sort((left, right) => String(right.finished_at || right.created_at).localeCompare(String(left.finished_at || left.created_at)))[0] || null;
      setLastScan(latest);
      setLastLoadedAt(Date.now());
      return data;
    } catch {
      return null;
    }
  }, []);

  useEffect(() => {
    loadLastScan();
  }, [loadLastScan, refreshKey, version]);

  async function refreshNow() {
    setRefreshing(true);
    invalidate();
    setRefreshKey((value) => value + 1);
    await loadLastScan();
    setRefreshing(false);
  }

  useEffect(() => {
    if (!scanId || progressOpen) return undefined;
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
  }, [scanId, progressOpen]);

  // First page of each other tab, one at a time, only when idle. The current
  // tab is skipped because it has just loaded.
  const prefetchTasks = useMemo(() => {
    const firstPage = new URLSearchParams({ trust: trustMode, page: "1" });
    const tasks = [];
    if (tab !== "prices") {
      tasks.push({ run: () => getPrices(firstPage) });
    }
    if (tab !== "brands") {
      tasks.push({ run: () => getBrands(new URLSearchParams({ page: "1" })) });
    }
    if (tab !== "changes") {
      tasks.push({ run: () => getChanges(new URLSearchParams({ page: "1" })) });
    }
    if (tab !== "review") {
      tasks.push({ run: () => getReview(new URLSearchParams({ page: "1" })) });
    }
    return tasks;
  }, [tab, trustMode]);

  usePrefetchScheduler(prefetchTasks, { enabled: Boolean(lastLoadedAt) });

  function setTab(nextTab) {
    setParams({ tab: nextTab, page: "1" });
  }

  function setTrust(nextTrust) {
    setParams({ trust: nextTrust, page: "1" });
  }

  function navigate(nextTab, updates = {}) {
    setParams({ tab: nextTab, page: "1", ...updates });
  }

  async function handleStart(request) {
    setScanError(null);
    try {
      const result = await startScanRequest(request);
      setScanId(result.scan?.id || null);
      setWake(result.wake || null);
      setQueuedWithoutWorker(result.wake?.enabled === false && result.scan?.status === "queued");
      setProgressOpen(true);
      setBackground(null);
      setRefreshKey((value) => value + 1);
      return result;
    } catch (failure) {
      setScanError(failure.message);
      throw failure;
    }
  }

  async function handleStoreScan(storeIds) {
    setScanOpen(false);
    setScanError(null);
    try {
      const result = await startScanRequest({ storeIds, mode: "full_catalogue", scope: "full_catalogue" });
      setScanId(result.scan?.id || null);
      setWake(result.wake || null);
      setQueuedWithoutWorker(result.wake?.enabled === false && result.scan?.status === "queued");
      setProgressOpen(true);
      setBackground(null);
      setRefreshKey((value) => value + 1);
    } catch (failure) {
      setScanError(failure.message);
      setScanOpen(true);
    }
  }

  function handleComplete() {
    setRefreshKey((value) => value + 1);
    loadLastScan();
  }

  const tabProps = {
    params,
    setParams,
    trustMode,
    refreshKey,
    onNavigate: navigate,
    onScan: () => setScanOpen(true),
    onHowMatching: () => setHowOpen(true),
  };

  return (
    <main className="pi-shell">
      <style>{styles}</style>
      <PageStatus message="Product Intel ready" />
      <ProductIntelHeader
        lastScan={lastScan}
        onScan={() => setScanOpen(true)}
        trustMode={trustMode}
        onTrustChange={setTrust}
        showTrust={showTrust}
        onHowMatching={() => setHowOpen(true)}
        refreshIndicator={
          <RefreshIndicator at={lastLoadedAt} onRefresh={refreshNow} busy={refreshing} />
        }
      />

      {scanError && (
        <DismissibleNotice kind="product-intel-scan-error" dismissKey={scanError} error style={{ marginTop: 12 }}>
          {scanError}
        </DismissibleNotice>
      )}

      {queuedWithoutWorker && (
        <div
          role="status"
          data-testid="queued-no-worker"
          style={{ marginTop: 12, padding: "10px 12px", borderRadius: 9, border: "1px solid rgba(245,158,11,0.35)", background: "rgba(245,158,11,0.09)", color: "#fcd34d", fontSize: 12 }}
        >
          A scan is queued and waiting for a Product Intel worker. Automatic start-up is off, so it
          will not begin until a worker is running. Nothing is lost.
        </div>
      )}

      {background && (
        <DismissibleNotice
          kind="product-intel-background-scan"
          dismissKey={`${background.scan?.id}-${background.scan?.finished_at}`}
          style={{ marginTop: 12, ...(background.scan?.status === "failed" ? { background: "rgba(239,68,68,0.10)", border: "1px solid rgba(239,68,68,0.3)", color: "#fca5a5" } : {}) }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
            <span>{summariseScan(background.scan, background.stores || []).text}</span>
            <button type="button" onClick={() => setProgressOpen(true)} style={{ border: 0, background: "transparent", color: "inherit", fontWeight: 800, textDecoration: "underline", cursor: "pointer" }}>
              View progress
            </button>
          </div>
        </DismissibleNotice>
      )}

      <div className="pi-tabs-wrap" data-at-end={tabsAtEnd ? "true" : "false"} ref={tabsWrapRef}>
        <nav className="pi-tabs" aria-label="Product Intel tabs" role="tablist" ref={tabsRef} onScroll={onTabsScroll}>
          {PRODUCT_INTEL_TABS.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className="pi-tab"
              data-tab={item.id}
              ref={tab === item.id ? selectedTabRef : null}
              onClick={() => setTab(item.id)}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </div>

      <div className="pi-content" role="tabpanel">
        {tab === "overview" && <OverviewTab {...tabProps} skeleton={<Skeleton rows={5} />} />}
        {tab === "prices" && <PriceComparisonTab {...tabProps} skeleton={<Skeleton rows={8} />} />}
        {tab === "brands" && <BrandPresenceTab {...tabProps} skeleton={<Skeleton rows={8} />} />}
        {tab === "changes" && <PriceChangesTab {...tabProps} skeleton={<Skeleton rows={6} />} />}
        {tab === "review" && <ReviewQueueTab {...tabProps} skeleton={<Skeleton rows={4} />} />}
        {tab === "stores" && <StoresScansTab refreshKey={refreshKey} onScanStores={handleStoreScan} />}
      </div>

      <ScanDialog open={scanOpen} onClose={() => setScanOpen(false)} onStart={handleStart} />
      <ScanProgressDialog
        open={progressOpen && Boolean(scanId)}
        scanId={scanId}
        wake={wake}
        onClose={() => setProgressOpen(false)}
        onComplete={handleComplete}
      />
      <HowMatchingWorks open={howOpen} onClose={() => setHowOpen(false)} />
    </main>
  );
}
