"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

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
  .pi-shell { max-width: 1440px; margin: 0 auto; padding: 22px 22px 48px; }
  .pi-tabs { display: flex; gap: 5px; overflow-x: auto; margin-top: 14px; padding-bottom: 4px; }
  .pi-tab { flex: 0 0 auto; padding: 8px 12px; border-radius: 9px; border: 1px solid transparent; background: transparent; color: var(--text-secondary); font-size: 12px; font-weight: 800; cursor: pointer; }
  .pi-tab[aria-selected="true"] { color: #fff; background: rgba(56,189,248,0.12); border-color: rgba(56,189,248,0.35); }
  .pi-tab:hover { color: #fff; }
  .pi-content { margin-top: 14px; }
  .pi-banner { margin-top: 12px; }
  .pi-price-cards, .pi-stores-cards { display: none; }
  .pi-filters-toggle { display: none; }
  @media (max-width: 700px) {
    .pi-store-bar { grid-template-columns: minmax(80px, 96px) 1fr minmax(70px, 104px) !important; }
    .pi-price-table, .pi-stores-table { display: none; }
    .pi-price-cards, .pi-stores-cards { display: grid; gap: 9px; margin-top: 14px; }
    .pi-filters-toggle { display: inline-flex; align-items: center; }
    .pi-filters-panel[data-open="false"] { display: none; }
  }
  @media (max-width: 900px) {
    .pi-shell { padding: 16px 12px 36px; }
    .pi-tabs { gap: 3px; }
    .pi-tab { padding: 7px 9px; font-size: 11px; }
  }
  @media (max-width: 640px) {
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

  const tab = TAB_IDS.includes(params.get("tab")) ? params.get("tab") : "overview";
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

      <nav className="pi-tabs" aria-label="Product Intel tabs" role="tablist">
        {PRODUCT_INTEL_TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            className="pi-tab"
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>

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
