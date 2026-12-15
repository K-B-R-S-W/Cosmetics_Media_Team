"use client";

import { BRAND } from "@/lib/brand";
import { useState, useEffect, useMemo, useRef } from "react";
import {
  TrendingUp, Clock, RefreshCw, Inbox, ExternalLink,
  Heart, MessageCircle, Share2, Eye, Play, Sparkles, CheckCircle2,
  Tv, Megaphone, Video, Layers, Calendar, DollarSign, Target, ShieldCheck, BarChart3, Square, Users, List, ArrowRight,
} from "lucide-react";
import { rankCtas } from "@/lib/ctaMetrics";
import { CHECK_COOLDOWN_MINUTES, CHECK_START_TIMEOUT_MS, checkRunStatusMessage, cooldownMessage, formatCost } from "@/lib/competitorCheck";
import { checkButtonState, formatReportShortDate, isRecentCheckRun } from "@/lib/checkRunProgress";
import {
  DEFAULT_ADS_PER_COMPETITOR,
  rememberedAdsPerCompetitor,
  rememberAdsPerCompetitor,
} from "@/lib/adsPerCompetitor";
import CheckProgressDialog from "./CheckProgressDialog";
import ScrapeWindowDialog from "./ScrapeWindowDialog";
import StopScanDialog from "./StopScanDialog";
import RefreshFollowersDialog from "./RefreshFollowersDialog";
import ScanOutcomeCardCompetitors from "./ScanOutcomeCardCompetitors";
import CompetitorScanProgressCard from "./CompetitorScanProgressCard";
import CheckRunProgressCard from "./CheckRunProgressCard";
import CheckRunOutcomeCard from "./CheckRunOutcomeCard";
import AdDetailsDialog from "./AdDetailsDialog";
import { DEFAULT_SCRAPE_WINDOW_DAYS } from "@/lib/scrapeWindow";
import { perSourceCountLabel, slugifyCompetitor } from "@/lib/adVisibility";
import SocialKpi from "./SocialKpi";
import { googleLastShownLabel, sriLankaDateKey } from "@/lib/adStatus";
import { buildAdDetails } from "@/lib/adDetails";
import ReferenceOnlyTag from "@/app/components/ReferenceOnlyTag";
import DismissibleNotice from "./DismissibleNotice";
import { dismissKeyFor } from "@/lib/bannerDismissal";
// RUN 11 / F-06: an expired session signs out, shared with the other pages.
import { handleUnauthorized } from "@/lib/sessionFetch";
import AdMediaTile from "./AdMediaTile";
import AdRail from "./AdRail";
import StartingNote from "../components/StartingNote";
import PageStatus from "../components/PageStatus";
import CompetitorPicker from "./CompetitorPicker";
import ScheduleDialog from "./ScheduleDialog";
import { scheduleStatus } from "@/lib/competitorSchedule";
import GoogleTextAdTile from "./GoogleTextAdTile";
import OrganicPostCard from "./OrganicPostCard";
import PostDetailsDialog from "./PostDetailsDialog";
import {
  allSelection,
  checkButtonLabel,
  filterAdsBySelection,
  groupAdsByCompetitor,
  mergeCompetitorOptions,
  selectedCount,
  selectedNames,
  selectionPayload,
} from "@/lib/competitorPicker";
import {
  daysSince,
  formatCount,
  formatLastSync,
  isStaleSync,
  groupPostsByCompetitor,
  mapPostForDisplay,
  summariseScanResults,
} from "@/lib/competitorPosts";
import {
  DEFAULT_PAGE_SIZE,
  DEFAULT_SORT,
  PAGE_SIZE_OPTIONS,
  SORT_OPTIONS,
  sortPosts,
} from "@/lib/postOrdering";
import {
  formatAdDate,
  googleFormatLabel,
  googleSourceLabel,
  googleStatusLabel,
  tiktokCardStats,
  tiktokFirstSeen,
  tiktokSourceLabel,
  tiktokStatusLabel,
} from "@/lib/adDetails";

export default function CompetitorIntelligencePage() {
  const [activeTab, setActiveTab] = useState("organic"); // 'organic' | 'ads'
  const [platform, setPlatform] = useState("all");
  const [adPlatform, setAdPlatform] = useState("all");
  const [adStatus, setAdStatus] = useState("active");
  const [loading, setLoading] = useState(true);
  const [organicError, setOrganicError] = useState(null);
  // P24: the ads tab has its own load state, error and badge skeleton.
  const [adsLoading, setAdsLoading] = useState(true);
  const [adsLoaded, setAdsLoaded] = useState(false);
  const [adsError, setAdsError] = useState(null);
  const [countsLoading, setCountsLoading] = useState(true);
  // P31c: server-side per-competitor counts so picker numbers are scope totals.
  const [organicGroupCounts, setOrganicGroupCounts] = useState({});
  const [adGroupCounts, setAdGroupCounts] = useState({});
  const [triggering, setTriggering] = useState(false);
  const [triggeringAds, setTriggeringAds] = useState(false);
  const [scraperStatus, setScraperStatus] = useState({
    status: "STANDBY",
    postsIngested: 0,
  });
  const [onDemandWorker, setOnDemandWorker] = useState(false);
  const [queuedSince, setQueuedSince] = useState(null);
  // P6/V5: the real schedule comes from the settings row, not backend/.env.
  const [schedule, setSchedule] = useState(() => scheduleStatus(null));
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleBusy, setScheduleBusy] = useState(false);
  const [scheduleError, setScheduleError] = useState(null);
  const [lastSync, setLastSync] = useState(null);
  const [scan, setScan] = useState(null);
  const [platformCounts, setPlatformCounts] = useState({});
  const [platformRows, setPlatformRows] = useState({});
  const [youtube, setYoutube] = useState({ rows: 0, token: false, dataApiKey: false });
  // P7: the organic media tile / Details button opens this post popup.
  const [detailsPost, setDetailsPost] = useState(null);
  // P13: which posts are on the growth watchlist (ids only; the API is the source of truth).
  const [trackedPostIds, setTrackedPostIds] = useState(() => new Set());
  // Load the saved watchlist once, so "Tracking" survives a refresh or a tab switch.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/competitors/posts/watch")
      .then((response) => (response.ok ? response.json() : null))
      .then((json) => {
        if (cancelled || !json || !Array.isArray(json.tracked)) return;
        // Merge, never replace: a toggle made while this was loading must survive.
        setTrackedPostIds((previous) => new Set([...previous, ...json.tracked.map((row) => String(row.post_id))]));
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  // P6 STEP 2g: the organic tab reuses the ONE shared competitor picker.
  const [organicSelection, setOrganicSelection] = useState(allSelection());
  const [posts, setPosts] = useState([]);
  // P19: ordering and paging are server-side; these only choose the query.
  const [sort, setSort] = useState(DEFAULT_SORT);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [offset, setOffset] = useState(0);
  const [totalPosts, setTotalPosts] = useState(0);
  // P25: All / Ours / Competitors, shared by both tabs.
  const [scope, setScope] = useState("all");
  const [ownBrandNames, setOwnBrandNames] = useState([]);
  const [ads, setAds] = useState([]);
  const [message, setMessage] = useState(null);
  const [totalAds, setTotalAds] = useState(0);
  // P11: effective active/historical counts and the capture date they are judged against.
  const [adCounts, setAdCounts] = useState({ active: 0, inactive: 0, total: 0 });
  const [adAsOf, setAdAsOf] = useState(null);
  // The calendar date every effective status was judged against (newest capture, Colombo).
  // Initialised synchronously, so the first render already has a date to compare with.
  const [adReferenceDate, setAdReferenceDate] = useState(() => sriLankaDateKey(new Date()));
  // P4.1 A2 follow-up: the platforms that really returned data (never a hardcoded list).
  const [adPlatforms, setAdPlatforms] = useState([]);
  const [dataStale, setDataStale] = useState(false);
  // P4.1 A2: one "Check progress" control replaces the old ad-scan button.
  const [checking, setChecking] = useState(false);
  // P4.2 STEP 3: ONE selection drives both the ads filter and the check target.
  const [selection, setSelection] = useState(allSelection());
  const [checkOptions, setCheckOptions] = useState([]);
  const [checkRun, setCheckRun] = useState(null);
  const [checkReportId, setCheckReportId] = useState(null);
  const [latestReport, setLatestReport] = useState(null);
  const [checkMessage, setCheckMessage] = useState(null);
  const [checkError, setCheckError] = useState(false);
  const [checkCooldown, setCheckCooldown] = useState(false);
  const [checkWakeFailed, setCheckWakeFailed] = useState(false);
  const [checkQueuedSince, setCheckQueuedSince] = useState(null);
  const [checkStopDialogOpen, setCheckStopDialogOpen] = useState(false);
  const [checkStopBusy, setCheckStopBusy] = useState(false);
  const [checkStopError, setCheckStopError] = useState(null);
  const [checkStopMessage, setCheckStopMessage] = useState(null);
  // P4.1 A2 follow-up: how many ads per competitor, chosen in the confirm popup.
  const [adsPerCompetitor, setAdsPerCompetitor] = useState(DEFAULT_ADS_PER_COMPETITOR);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [scrapeDialogOpen, setScrapeDialogOpen] = useState(false);
  const [triggeringProfiles, setTriggeringProfiles] = useState(false);
  const [profilesConfirmOpen, setProfilesConfirmOpen] = useState(false);
  const [profilesError, setProfilesError] = useState(null);
  const [profileEstimate, setProfileEstimate] = useState(null);
  const [scrapeDays, setScrapeDays] = useState(DEFAULT_SCRAPE_WINDOW_DAYS);
  const [stopDialogOpen, setStopDialogOpen] = useState(false);
  const [stopBusy, setStopBusy] = useState(false);
  const [stopError, setStopError] = useState(null);
  const [stopMessage, setStopMessage] = useState(null);
  // P4.1 A2 follow-up: the ad whose Details dialog is open (null = closed).
  const [detailsAd, setDetailsAd] = useState(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState(null);
  const checkTimer = useRef(null);
  // RUN 11 / F-06: at most one login redirect per page load; polling stops after it.
  const redirectingRef = useRef(false);
  const consecutiveFailures = useRef(0);
  // P24: ignore an out-of-order response (tab click racing the poll).
  const organicSeq = useRef(0);
  const adsSeq = useRef(0);
  const topCtas = rankCtas(ads).slice(0, 2);
  // P4.2 STEP 3: one merged, deduplicated option list (brand -> one id + ad count) feeds
  // both the ads filter and the Check progress target, so a brand with two platform rows
  // can never appear twice.
  const adCompetitorOptions = [...new Map(
    groupAdsByCompetitor(ads).map((group) => [
      group.competitor,
      { id: group.competitor, name: group.competitor, ads: adGroupCounts[group.competitor] ?? group.count },
    ]),
  ).values()];
  const competitorOptions = mergeCompetitorOptions(checkOptions, adCompetitorOptions);
  const selectedCompetitorNames = selectedNames(selection, competitorOptions);
  const selectedCompetitorCount = selectedCount(selection, competitorOptions);
  const visibleAds = filterAdsBySelection(ads, selection, competitorOptions);
  const ownNameSet = useMemo(() => new Set(ownBrandNames.map((name) => String(name || "").trim().toLowerCase())), [ownBrandNames]);
  const withOwnBadges = (options) => (options || []).map((option) => ({
    ...option,
    own: ownNameSet.has(String(option.name || option.id || "").trim().toLowerCase()),
  }));
  const adGroups = groupAdsByCompetitor(visibleAds);
  // P6: the organic feed has its own picker and shows only the brands it selects.
  const displayPosts = useMemo(() => (posts || []).map((post) => mapPostForDisplay(post)), [posts]);
  const organicOptions = useMemo(() => mergeCompetitorOptions(
    checkOptions,
    groupAdsByCompetitor(displayPosts).map((group) => ({
      id: group.competitor,
      name: group.competitor,
      ads: group.count,
    })),
  ), [checkOptions, displayPosts]);
  // P13: the "Track growth" toggle writes ONE watchlist row; it never scans.
  const toggleTrackedPost = async (post) => {
    const postId = String(post?.id || "");
    if (!postId) return;
    const wasTracked = trackedPostIds.has(postId);
    setTrackedPostIds((previous) => {
      const next = new Set(previous);
      if (wasTracked) next.delete(postId);
      else next.add(postId);
      return next;
    });
    try {
      const response = await fetch("/api/competitors/posts/watch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ postId, track: !wasTracked }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error || "Could not update the watchlist");
      setTrackedPostIds((previous) => {
        const next = new Set(previous);
        if (json.tracked) next.add(postId);
        else next.delete(postId);
        return next;
      });
    } catch (_) {
      // Put the switch back where it was when the write failed.
      setTrackedPostIds((previous) => {
        const next = new Set(previous);
        if (wasTracked) next.add(postId);
        else next.delete(postId);
        return next;
      });
    }
  };
  const visiblePosts = filterAdsBySelection(displayPosts, organicSelection, organicOptions);
  // P10: one section per competitor (A-Z, case/whitespace merged), newest first inside,
  // exactly like the Ad Intelligence groups.
  const organicGroups = useMemo(() => groupPostsByCompetitor(visiblePosts), [visiblePosts]);
  // P19: the range comes from the server total, so "of N" is never just the loaded page.
  const pageLimit = pageSize === "all" ? 1000 : pageSize;
  const showingFrom = totalPosts === 0 ? 0 : Math.min(offset + 1, totalPosts);
  const showingTo = Math.min(offset + pageLimit, totalPosts);
  const loadAdDetails = async (ad) => {
    if (!ad?.id) return;
    setDetailsLoading(true);
    setDetailsError(null);
    try {
      const response = await fetch(`/api/competitors/ads/${encodeURIComponent(ad.id)}`);
      const data = await response.json();
      if (!response.ok || !data.ad) throw new Error(data.error || "Could not load the ad details");
      const raw = data.ad.raw_json && typeof data.ad.raw_json === "object" ? data.ad.raw_json : {};
      setDetailsAd((current) => {
        if (!current || String(current.id) !== String(ad.id)) return current;
        // P29: keep the list fields (camelCase) intact; add only the full raw payload.
        const merged = {
          ...current,
          raw,
          google: current.platform === "google" ? { ...(current.google || {}), raw } : current.google,
          tiktok: current.platform === "tiktok" ? { ...(current.tiktok || {}), raw } : current.tiktok,
        };
        if (!current.details || !(current.details.groups || []).length) {
          merged.details = buildAdDetails(raw, merged);
        }
        return merged;
      });
    } catch (err) {
      setDetailsError(err.message || "Could not load the ad details");
    } finally {
      setDetailsLoading(false);
    }
  };

  const openAdDetails = (ad) => {
    setDetailsAd(ad);
    loadAdDetails(ad);
  };

  const detailsSiblings = useMemo(() => {
    if (!detailsPost) return [];
    // P19: Previous/Next follows the same newest-first rule as the feed.
    return sortPosts(
      displayPosts.filter((post) => post.competitor === detailsPost.competitor),
      "newest",
    );
  }, [displayPosts, detailsPost]);
  const scanSummary = scan?.results?.length ? summariseScanResults(scan.results) : null;
  const scanActive = Boolean(scan?.runId) && ["QUEUED", "RUNNING"].includes(scraperStatus.status);
  const syncAge = daysSince(lastSync);
  const staleSync = isStaleSync(lastSync);
  const platformTabLabel = (value) => {
    if (value === "all") return "All Platforms";
    if (value === "facebook") return "Facebook";
    return value.toUpperCase();
  };
  const activePlatform = platform === "all" ? null : platform;
  const platformScan = activePlatform && scanSummary ? scanSummary[activePlatform] : null;
  const emptyReason = (() => {
    if (!activePlatform) {
      return scanSummary
        ? "Scanned, no posts."
        : "No posts have been captured yet. Run Scan Trends Now.";
    }
    const label = platformTabLabel(activePlatform);
    const hasRows = (platformRows[activePlatform] || 0) > 0;
    if (!hasRows) {
      if (activePlatform === "youtube") {
        if (!youtube?.token && !youtube?.dataApiKey) {
          return "No YouTube channel link configured, and APIFY_API_TOKEN_YOUTUBE_1 is not set.";
        }
        return "No YouTube channel link configured yet. Add a YouTube link in Settings.";
      }
      return `No ${label} profiles configured yet.`;
    }
    if (activePlatform === "youtube" && !youtube?.token && !youtube?.dataApiKey) {
      return "YouTube channels are configured, but APIFY_API_TOKEN_YOUTUBE_1 is not set.";
    }
    if (platformScan?.errors?.length) return `Scan failed: ${platformScan.errors[0]}`;
    if (scanSummary) return "Scanned, no posts.";
    return `No ${label} posts scanned yet. Run Scan Trends Now.`;
  })();

  const recordSuccess = () => {
    consecutiveFailures.current = 0;
    setDataStale(false);
  };
  const recordFailure = () => {
    consecutiveFailures.current += 1;
    if (consecutiveFailures.current >= 3) setDataStale(true);
  };

  const fetchOrganicCounts = async () => {
    try {
      const params = new URLSearchParams({
        countsOnly: "1", groupBy: "competitor", platform, scope,
      });
      const res = await fetch(`/api/competitors?${params.toString()}`);
      const data = await res.json();
      if (res.ok) setOrganicGroupCounts(data.counts || {});
    } catch (_) {
      // The picker keeps the previous counts; the feed error banner covers failures.
    }
  };

  const fetchAdGroupCounts = async () => {
    try {
      const params = new URLSearchParams({
        countsOnly: "1", groupBy: "competitor", platform: adPlatform, status: adStatus, scope,
      });
      const res = await fetch(`/api/competitors/ads?${params.toString()}`);
      const data = await res.json();
      if (res.ok) setAdGroupCounts(data.counts || {});
    } catch (_) {}
  };

  const fetchCompetitorData = async (targetPlatform = platform) => {
    const ticket = ++organicSeq.current;
    try {
      const limit = pageSize === "all" ? 1000 : pageSize;
      const params = new URLSearchParams({
        platform: targetPlatform,
        sort,
        limit: String(limit),
        offset: String(offset),
        scope,
      });
      const res = await fetch(`/api/competitors?${params.toString()}`);
      // RUN 11 / F-06: an expired session signs out; never shows "Authentication
      // required" as if it were a feed error.
      if (handleUnauthorized(res, (path) => window.location.assign(path), redirectingRef)) return;
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || "Failed to load competitor data");
      if (ticket !== organicSeq.current) return; // a newer request already won
      recordSuccess();
      setOrganicError(null);
      setScraperStatus(prev => ({
        ...prev,
        status: data.status || "STANDBY",
        postsIngested: data.postsIngested || 0,
      }));
      setOnDemandWorker(Boolean(data.onDemandWorker));
      setQueuedSince((current) => (
        (data.status || "STANDBY") === "QUEUED"
          ? (data.scan?.startedAt || current || new Date().toISOString())
          : null
      ));
      setSchedule(data.schedule || scheduleStatus(null));
      setLastSync(data.lastSync || null);
      setScan(data.scan || null);
      setPlatformCounts(data.platformCounts || {});
      setPlatformRows(data.platformRows || {});
      setProfileEstimate(data.profileEstimate || null);
      setYoutube(data.youtube || { rows: 0, token: false, dataApiKey: false });
      setOwnBrandNames(data.ownBrands || []);
      setPosts(data.posts || []);
      // P19: the real count is the platform total, not the number of loaded rows.
      setTotalPosts(Number.isFinite(data.total) ? data.total : (data.posts || []).length);
    } catch (e) {
      if (ticket !== organicSeq.current) return;
      recordFailure();
      // P24: keep the last good data on a poll failure and surface the error.
      setOrganicError(e.message || "Failed to load competitor data");
    } finally {
      if (ticket === organicSeq.current) setLoading(false);
    }
  };

  const fetchCompetitorAds = async (targetPlatform = adPlatform, targetStatus = adStatus) => {
    const ticket = ++adsSeq.current;
    setAdsError(null);
    try {
      const res = await fetch(`/api/competitors/ads?platform=${targetPlatform}&status=${targetStatus}&scope=${scope}`);
      if (handleUnauthorized(res, (path) => window.location.assign(path), redirectingRef)) return;
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || "Failed to load competitor ads");
      if (ticket !== adsSeq.current) return;
      recordSuccess();
      setAdsError(null);
      setAds(data.ads || []);
      setTotalAds(data.totalAds || 0);
      setAdPlatforms(data.platforms || []);
      if (Array.isArray(data.ownBrands)) setOwnBrandNames(data.ownBrands);
      // P11: the tab numbers and the stat card come from one authoritative count.
      setAdCounts(data.counts || { active: 0, inactive: 0, total: 0 });
      setAdAsOf(data.statusAsOf || null);
      setAdReferenceDate(sriLankaDateKey(data.statusAsOf || new Date()));
      setAdsLoaded(true);
    } catch (e) {
      if (ticket !== adsSeq.current) return;
      recordFailure();
      // P24: keep the last good ads and show an error with Retry.
      setAdsError(e.message || "Failed to load competitor ads");
    } finally {
      if (ticket === adsSeq.current) setAdsLoading(false);
    }
  };

  // P24: the Ad Intelligence badge is right before its tab is ever opened.
  const fetchAdCounts = async () => {
    setCountsLoading(true);
    try {
      const res = await fetch(`/api/competitors/ads?platform=all&status=all&countsOnly=1&scope=${scope}`);
      const data = await res.json();
      if (!res.ok || data.error) throw new Error(data.error || "Failed to count ads");
      setAdCounts(data.counts || { active: 0, inactive: 0, total: 0 });
      setTotalAds(data.totalAds || 0);
      setAdPlatforms(data.platforms || []);
      if (Array.isArray(data.ownBrands)) setOwnBrandNames(data.ownBrands);
      setAdAsOf(data.statusAsOf || null);
    } catch (_) {
      // The tab itself will surface a full error with Retry.
    } finally {
      setCountsLoading(false);
    }
  };
  useEffect(() => {
    fetchCompetitorData(platform);
  }, [platform, sort, pageSize, offset, scope]);

  useEffect(() => {
    fetchOrganicCounts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [platform, scope]);

  useEffect(() => {
    fetchAdGroupCounts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adPlatform, adStatus, scope]);

  // P24: badge counts are fetched once on mount, whatever tab is open.
  useEffect(() => {
    fetchAdCounts();
  }, [scope]);

  useEffect(() => {
    if (activeTab === "ads") {
      if (!adsLoaded) setAdsLoading(true);
      fetchCompetitorAds(adPlatform, adStatus);
    }
  }, [activeTab, adPlatform, adStatus, scope]);

  const wasScanActiveRef = useRef(false);
  const isMonitorActive = ["RUNNING", "QUEUED"].includes(String(scraperStatus.status || "").toUpperCase());

  useEffect(() => {
    if (wasScanActiveRef.current && !isMonitorActive) {
      fetchOrganicCounts();
      if (activeTab !== "organic") {
        fetchCompetitorData(platform);
      }
    }
    wasScanActiveRef.current = isMonitorActive;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMonitorActive]);

  useEffect(() => {
    const pollInterval = ["RUNNING", "QUEUED"].includes(scraperStatus.status) ? 4000 : 12000;
    const interval = setInterval(() => {
      // P24: never poll in a hidden tab, and never poll the tab that is not open.
      if (typeof document !== "undefined" && document.hidden) return;
      // RUN 11 / F-06: stop once the session is known to be gone.
      if (redirectingRef.current) return;
      if (activeTab === "organic") {
        fetchCompetitorData(platform);
      } else if (activeTab === "ads") {
        fetchCompetitorAds(adPlatform, adStatus);
      }
    }, pollInterval);
    return () => clearInterval(interval);
  }, [activeTab, platform, adPlatform, adStatus, scraperStatus.status, sort, pageSize, offset, scope]);

  useEffect(() => {
    const onVisible = () => {
      if (typeof document === "undefined" || document.hidden) return;
      if (activeTab === "organic") fetchCompetitorData(platform);
      else if (activeTab === "ads") fetchCompetitorAds(adPlatform, adStatus);
      else fetchAdCounts();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [activeTab, platform, adPlatform, adStatus, sort, pageSize, offset, scope]);

  const openScrapeDialog = () => {
    setScrapeDays(DEFAULT_SCRAPE_WINDOW_DAYS);
    setScrapeDialogOpen(true);
  };

  const openScheduleDialog = () => {
    setScheduleError(null);
    setScheduleOpen(true);
  };

  const saveSchedule = async ({ enabled, weekday, scanOrganic, scanAds, scanProfiles, scanProductIntel, days }) => {
    setScheduleBusy(true);
    setScheduleError(null);
    try {
      const response = await fetch("/api/competitors/schedule", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled, weekday, scanOrganic, scanAds, scanProfiles, scanProductIntel, days }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not save the schedule");
      setSchedule(data.schedule || scheduleStatus(null));
      setScheduleOpen(false);
    } catch (err) {
      setScheduleError(err.message);
    } finally {
      setScheduleBusy(false);
    }
  };

  const handleRunScraper = async (days = null) => {
    setTriggering(true);
    setStopMessage(null);
    setMessage("Scraper task launched in background...");
    try {
      const request = { method: "POST" };
      if (days !== null) {
        request.headers = { "Content-Type": "application/json" };
        request.body = JSON.stringify({ days });
      }
      const res = await fetch("/api/competitors", request);
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || "Failed to trigger scraper");
      if (json.success) {
        setScraperStatus(prev => ({ ...prev, status: "QUEUED" }));
        setMessage(`Scraper queued. Currently tracking ${totalPosts} posts.`);
        setTimeout(() => {
          fetchCompetitorData(platform);
        }, 2000);
      }
    } catch (e) {
      setMessage(e.message || "Error connecting to scraper daemon");
    } finally {
      setTriggering(false);
      setTimeout(() => setMessage(null), 6000);
    }
  };

  const confirmScrapeDialog = () => {
    const days = scrapeDays;
    setScrapeDialogOpen(false);
    handleRunScraper(days);
  };

  const openProfilesDialog = () => {
    setProfilesError(null);
    setProfilesConfirmOpen(true);
  };

  const confirmRefreshFollowers = async () => {
    setTriggeringProfiles(true);
    setProfilesError(null);
    setStopMessage(null);
    try {
      const response = await fetch("/api/competitors/profiles", { method: "POST" });
      const json = await response.json().catch(() => ({}));
      if (!response.ok || !json.success) {
        throw new Error(json.error || "Could not queue the followers refresh");
      }
      setProfilesConfirmOpen(false);
      if (json.enqueued === 0 && json.reason === "already_running") {
        setMessage("A followers refresh is already queued or running.");
      } else {
        setScraperStatus(prev => ({ ...prev, status: "QUEUED" }));
        setMessage("Followers refresh queued. It uses Apify credit.");
      }
      setTimeout(() => fetchCompetitorData(platform), 2000);
    } catch (error) {
      setProfilesError(error.message || "Could not queue the followers refresh");
    } finally {
      setTriggeringProfiles(false);
    }
  };

  const openStopDialog = () => {
    setStopError(null);
    setStopDialogOpen(true);
  };

  const requestStopScan = async () => {
    if (!scan?.runId) return;
    setStopBusy(true);
    setStopError(null);
    try {
      const response = await fetch("/api/competitors/stop", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ runId: scan.runId }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Could not stop the scan");
      setStopDialogOpen(false);
      setStopMessage("Stop requested. The scan will stop after the current account.");
    } catch (error) {
      setStopError(error.message || "Could not stop the scan");
    } finally {
      setStopBusy(false);
    }
  };

  const stopPolling = () => {
    if (checkTimer.current) {
      clearInterval(checkTimer.current);
      checkTimer.current = null;
    }
  };

  const pollCheckRun = (runId) => {
    stopPolling();
    const queuedSince = Date.now();
    // Never poll faster than every 3 s (P4.1 A2).
    checkTimer.current = setInterval(async () => {
      try {
        const res = await fetch(`/api/competitors/check/${runId}`, { cache: "no-store" });
        const json = await res.json();
        if (!res.ok || json.error) throw new Error(json.error || "Status unavailable");
        setCheckRun(json.run);
        // P5 STEP 3d: the per-source TikTok status, straight from the stored run.
        const tiktokLines = (json.run?.per_competitor_results || [])
          .map((row) => row?.tiktok_ads?.lines)
          .find((lines) => Array.isArray(lines) && lines.length);
        const googleLines = (json.run?.per_competitor_results || [])
          .map((row) => row?.google_ads?.lines)
          .find((lines) => Array.isArray(lines) && lines.length);
        const statusText = checkRunStatusMessage(json.run);
        setCheckMessage(
          statusText
          + (json.run?.cost_usd != null ? ` · cost ${formatCost(json.run.cost_usd)}` : "")
          + (tiktokLines ? ` · ${tiktokLines.join(" · ")}` : "")
          + (googleLines ? ` · ${googleLines.join(" · ")}` : ""),
        );
        if (String(json.run?.status) === "queued" && Date.now() - queuedSince > CHECK_START_TIMEOUT_MS) {
          stopPolling();
          setChecking(false);
          setCheckError(true);
          setCheckMessage("The worker did not start the check within 3 minutes. It may be offline.");
          setConfirmOpen(true);
          return;
        }
        if (["completed", "failed", "refused", "cancelled"].includes(String(json.run.status))) {
          stopPolling();
          setChecking(false);
          setConfirmOpen(false);
          setCheckStopDialogOpen(false);
          setCheckStopMessage(null);
          if (json.reportId) {
            setCheckReportId(json.reportId);
            setLatestReport({
              id: json.reportId,
              createdAt: json.run?.finished_at || new Date().toISOString(),
              status: json.reportStatus || null,
            });
          }
          await fetchCompetitorAds(adPlatform, adStatus);
        }
      } catch (error) {
        stopPolling();
        setChecking(false);
        setCheckError(true);
        setCheckMessage(error.message);
      }
    }, 3000);
  };

  const handleCheckProgress = async (force = false) => {
    setChecking(true);
    setCheckError(false);
    setCheckCooldown(false);
    setCheckWakeFailed(false);
    setCheckMessage("Starting the worker…");
    setCheckQueuedSince(Date.now());
    setCheckStopMessage(null);
    setCheckStopError(null);
    try {
      const res = await fetch("/api/competitors/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          competitorIds: selectionPayload(selection),
          force,
          confirmLargeRun: true,
          adsPerCompetitor,
        }),
      });
      const json = await res.json();
      if (res.status === 429) {
        setChecking(false);
        setCheckError(true);
        setCheckCooldown(true);
        setCheckMessage(cooldownMessage(json.cooldownMinutes || CHECK_COOLDOWN_MINUTES));
        setConfirmOpen(true);
        return;
      }
      if (!res.ok || json.error) {
        setCheckWakeFailed(Boolean(json.wakeFailed));
        throw new Error(json.error || "Failed to start the check");
      }
      const selectedIds = selectionPayload(selection);
      setCheckRun({
        id: json.runId,
        status: "queued",
        started_at: new Date().toISOString(),
        competitor_ids: Array.isArray(selectedIds) ? selectedIds : undefined,
      });
      setCheckMessage("Starting the worker…");
      setConfirmOpen(true);
      pollCheckRun(json.runId);
    } catch (error) {
      setChecking(false);
      setCheckError(true);
      setCheckMessage(error.message);
      setConfirmOpen(true);
    }
  };

  const openStopCheckDialog = () => {
    setCheckStopError(null);
    setCheckStopDialogOpen(true);
  };

  const requestStopCheck = async () => {
    if (!checkRun?.id) return;
    setCheckStopBusy(true);
    setCheckStopError(null);
    try {
      const response = await fetch(`/api/competitors/check/${checkRun.id}/stop`, {
        method: "POST",
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Could not stop the check");
      setCheckStopDialogOpen(false);
      if (data.status === "cancelled") {
        stopPolling();
        setChecking(false);
        setConfirmOpen(false);
        setCheckStopMessage(null);
        setCheckRun((prev) => ({
          ...(prev || {}),
          id: checkRun.id,
          status: "cancelled",
          finished_at: new Date().toISOString(),
          error_message: "Stopped before it started",
        }));
        setCheckMessage("The check was stopped.");
      } else {
        setCheckStopMessage("Stopping after the current competitors…");
        if (!checkTimer.current) pollCheckRun(checkRun.id);
      }
    } catch (error) {
      setCheckStopError(error.message || "Could not stop the check");
    } finally {
      setCheckStopBusy(false);
    }
  };

  useEffect(() => {
    // The last "ads per competitor" choice is remembered in this browser.
    setAdsPerCompetitor(rememberedAdsPerCompetitor(
      typeof window === "undefined" ? null : window.localStorage,
    ));
    const loadOptions = async () => {
      try {
        const res = await fetch("/api/competitors/check", { cache: "no-store" });
        const json = await res.json();
        setCheckOptions(json.competitors || []);
        const runs = json.runs || [];
        const latest = runs[0] || null;
        if (latest) {
          setCheckRun(latest);
          if (String(latest.status || "").toLowerCase() === "completed" && latest.reportId) {
            setCheckReportId(latest.reportId);
          }
        }
        const fallbackReportRun = runs.find((run) => run?.reportId);
        const resolvedReport = json.latestReport || (fallbackReportRun
          ? {
            id: fallbackReportRun.reportId,
            createdAt: fallbackReportRun.reportCreatedAt || fallbackReportRun.finished_at || fallbackReportRun.started_at || null,
            status: fallbackReportRun.reportStatus || null,
          }
          : (json.reportId
            ? { id: json.reportId, createdAt: latest?.finished_at || latest?.started_at || null, status: null }
            : null));
        if (resolvedReport?.id) setLatestReport(resolvedReport);
      } catch (_) {}
    };
    loadOptions();
    return () => stopPolling();
  }, []);

  const computeActiveDuration = (startDate, endDate) => {
    if (!startDate) return null;
    const start = new Date(startDate);
    const end = endDate ? new Date(endDate) : new Date();
    const diffDays = Math.max(1, Math.round((end - start) / (1000 * 60 * 60 * 24)));
    return `${diffDays}d active`;
  };

  return (
    <div>
      {/* Header */}
      <div style={{ marginBottom: "24px", display: "flex", flexWrap: "wrap", gap: "12px", justifyContent: "space-between", alignItems: "flex-end" }}>
        <div>
          <h1 style={{ fontSize: "28px", fontWeight: "800", letterSpacing: "-0.5px" }}>Competitor Intelligence</h1>
          <p style={{ color: "var(--text-secondary)", fontSize: "14px", marginTop: "4px" }}>
            {BRAND.isDefault ? "Social monitoring feed across Sri Lankan cosmetics competitors and viral beauty creators." : "Social monitoring feed across your tracked competitors and creators."}
          </p>
        </div>
        {message && (
          <div style={{
            background: "rgba(16, 185, 129, 0.15)", border: "1px solid var(--pass)",
            color: "#fff", padding: "8px 16px", borderRadius: "8px", fontSize: "12px",
            display: "flex", alignItems: "center", gap: "6px"
          }}>
            <CheckCircle2 size={14} color="var(--pass)" />
            <span>{message}</span>
          </div>
        )}
      </div>

      {dataStale && (
        <div style={{ marginBottom: "16px", padding: "10px 14px", borderRadius: "8px", background: "rgba(245,158,11,0.12)", border: "1px solid rgba(245,158,11,0.45)", color: "#fbbf24", fontSize: "12px" }}>
          Live refresh has failed three times. Displayed competitor data may be stale.
        </div>
      )}

      {/* Main Tab Switcher */}
      <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", marginBottom: "24px", borderBottom: "1px solid var(--border-subtle)", paddingBottom: "12px" }}>
        <button
          onClick={() => setActiveTab("organic")}
          style={{
            display: "flex", alignItems: "center", gap: "8px",
            padding: "10px 20px", borderRadius: "10px", fontSize: "13px", fontWeight: "700",
            background: activeTab === "organic" ? "rgba(255,255,255,0.08)" : "transparent",
            border: activeTab === "organic" ? "1px solid var(--border-subtle)" : "1px solid transparent",
            color: activeTab === "organic" ? "#fff" : "var(--text-secondary)",
            cursor: "pointer", transition: "all 0.2s ease"
          }}
        >
          <Video size={16} color={activeTab === "organic" ? "var(--accent-pink)" : "var(--text-muted)"} />
          <span>Organic Feed</span>
          <span style={{ fontSize: "11px", padding: "2px 6px", borderRadius: "4px", background: "rgba(255,255,255,0.06)", color: "var(--text-muted)" }}>
            <span data-testid="organic-count">{totalPosts}</span>
          </span>
        </button>

        <button
          data-testid="tab-ads"
          onClick={() => setActiveTab("ads")}
          style={{
            display: "flex", alignItems: "center", gap: "8px",
            padding: "10px 20px", borderRadius: "10px", fontSize: "13px", fontWeight: "700",
            background: activeTab === "ads" ? "rgba(255,255,255,0.08)" : "transparent",
            border: activeTab === "ads" ? "1px solid var(--border-subtle)" : "1px solid transparent",
            color: activeTab === "ads" ? "#fff" : "var(--text-secondary)",
            cursor: "pointer", transition: "all 0.2s ease"
          }}
        >
          <Megaphone size={16} color={activeTab === "ads" ? "#38bdf8" : "var(--text-muted)"} />
          <span>Ad Intelligence & Creative Library</span>
          <span style={{ fontSize: "11px", padding: "2px 6px", borderRadius: "4px", background: "rgba(56, 189, 248, 0.15)", color: "#38bdf8", fontWeight: "700" }}>
            <span data-testid="ads-count">{countsLoading ? "…" : totalAds}</span>
          </span>
        </button>

        {/* P14: monthly KPIs for the deck, in the same tab row (no new nav entry). */}
        <button
          onClick={() => setActiveTab("kpi")}
          data-testid="tab-social-kpi"
          style={{
            display: "flex", alignItems: "center", gap: "8px",
            padding: "10px 20px", borderRadius: "10px", fontSize: "13px", fontWeight: "700",
            background: activeTab === "kpi" ? "rgba(255,255,255,0.08)" : "transparent",
            border: activeTab === "kpi" ? "1px solid var(--border-subtle)" : "1px solid transparent",
            color: activeTab === "kpi" ? "#fff" : "var(--text-secondary)",
            cursor: "pointer", transition: "all 0.2s ease"
          }}
        >
          <BarChart3 size={16} color={activeTab === "kpi" ? "#f472b6" : "var(--text-muted)"} />
          <span>Social KPI</span>
        </button>
      </div>

      {activeTab === "kpi" && <SocialKpi accounts={organicOptions} />}

      {/* RUN 15 / F2-12: one always-present polite status line. It reads the scan
          STATUS only (never the post counts), so the 4 s poll stays silent. */}
      <PageStatus
        message={
          organicError || adsError ? "Competitor data error shown"
            : String(scraperStatus.status || "").toUpperCase() === "RUNNING" ? "Competitor scan running"
              : String(scraperStatus.status || "").toUpperCase() === "QUEUED" ? "Competitor scan queued"
                : "Competitors ready"
        }
      />

      {/* ---------------- ORGANIC TAB CONTENT ---------------- */}
      {activeTab === "organic" && (
        <>
          {organicError ? (
                  <div data-testid="organic-error" role="alert" style={{ marginBottom: "16px", padding: "12px 16px", borderRadius: "10px", background: "rgba(127,29,29,0.18)", border: "1px solid rgba(248,113,113,0.35)", display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
              <span style={{ fontSize: "12px", color: "#fca5a5" }}>Could not refresh the organic feed: {organicError}</span>
              <button type="button" data-testid="organic-retry" onClick={() => fetchCompetitorData(platform)} style={{ marginLeft: "auto", padding: "6px 12px", borderRadius: "7px", background: "rgba(var(--accent-rgb),0.16)", border: "1px solid rgba(var(--accent-rgb),0.4)", color: "var(--accent-soft)", fontSize: "11px", fontWeight: "700", cursor: "pointer" }}>Retry</button>
            </div>
          ) : null}
          {/* Scraper Status Strip */}
          <div className="glass-panel" style={{
            padding: "18px 24px", marginBottom: "28px",
            display: "flex", justifyContent: "space-between", alignItems: "center",
            flexWrap: "wrap", gap: "14px",
          }}>
            <div style={{ display: "flex", alignItems: "center", gap: "24px" }}>
              <div>
                <span style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "700" }}>SOCIAL FEED MONITOR</span>
                <div style={{ display: "flex", alignItems: "center", gap: "8px", marginTop: "4px" }}>
                  <div
                    className={scraperStatus.status === "RUNNING" ? "animate-pulse" : ""}
                    style={{
                      width: "9px", height: "9px", borderRadius: "50%",
                      background: scraperStatus.status === "RUNNING" ? "#10b981" : "var(--accent-purple)",
                      boxShadow: scraperStatus.status === "RUNNING" ? "0 0 10px #10b981" : "none"
                    }}
                  />
                  <span style={{ fontSize: "13px", fontWeight: "700", color: "#fff" }}>{scraperStatus.status}</span>
                </div>
              </div>

              <div style={{ borderLeft: "1px solid var(--border-subtle)", paddingLeft: "24px" }}>
                <span style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "700" }}>LAST SYNC</span>
                <p style={{ fontSize: "13px", fontWeight: "600", marginTop: "2px" }}>{formatLastSync(lastSync)}</p>
              </div>

              <div style={{ borderLeft: "1px solid var(--border-subtle)", paddingLeft: "24px" }}>
                <span style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "700" }}>TRACKED POSTS</span>
                <p style={{ fontSize: "13px", fontWeight: "600", marginTop: "2px" }}><span data-testid="tracked-count">{totalPosts}</span> items</p>
              </div>
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap", justifyContent: "flex-end", minWidth: 0 }}>
              {/* RUN 11 / F-07: the schedule text is ALWAYS shown. The stale-sync
                  warning used to REPLACE it, so the operator lost "Manual only" (or
                  the next-scan day) exactly when nothing had synced and the schedule
                  mattered most. The dismissible banner below is now the single
                  warning, so it appears once and can be closed. */}
              <span data-testid="schedule-status-text" style={{ fontSize: "12px", color: "var(--text-secondary)", minWidth: 0 }}>
                {schedule.text || "Manual only"}
                {schedule.enabled && schedule.lastQueuedText ? (
                  <span style={{ display: "block", color: "var(--text-muted)", marginTop: "2px" }}>
                    {schedule.lastQueuedText}
                  </span>
                ) : null}
              </span>
              {scanActive && (
                <button
                  onClick={openStopDialog}
                  disabled={stopBusy}
                  data-testid="stop-scan"
                  style={{
                    background: "rgba(245,158,11,0.12)",
                    border: "1px solid rgba(245,158,11,0.4)",
                    color: "#fbbf24", padding: "9px 14px", borderRadius: "10px", fontSize: "12px", fontWeight: "700",
                    display: "flex", alignItems: "center", gap: "7px", whiteSpace: "nowrap",
                    cursor: stopBusy ? "not-allowed" : "pointer",
                  }}
                >
                  <Square size={13} />
                  <span>Stop scan</span>
                </button>
              )}
              <button
                onClick={openScheduleDialog}
                data-testid="schedule-control"
                style={{
                  background: "rgba(255,255,255,0.04)",
                  border: "1px solid var(--border-subtle)",
                  color: "#fff", padding: "10px 14px", borderRadius: "10px", fontSize: "12px", fontWeight: "700",
                  display: "flex", alignItems: "center", gap: "8px", whiteSpace: "nowrap", cursor: "pointer",
                }}
              >
                <Calendar size={14} />
                <span>Schedule</span>
              </button>
              <button
                onClick={openProfilesDialog}
                disabled={triggeringProfiles}
                data-testid="refresh-followers"
                style={{
                  background: triggeringProfiles ? "rgba(255,255,255,0.06)" : "rgba(56,189,248,0.14)",
                  border: "1px solid rgba(56,189,248,0.45)",
                  color: "#bae6fd", padding: "10px 16px", borderRadius: "10px", fontSize: "12px", fontWeight: "700",
                  display: "flex", alignItems: "center", gap: "8px", whiteSpace: "nowrap",
                  cursor: triggeringProfiles ? "not-allowed" : "pointer",
                }}
              >
                <Users size={14} className={triggeringProfiles ? "animate-pulse" : ""} />
                <span>{triggeringProfiles ? "Refreshing..." : "Refresh followers"}</span>
              </button>
              <button
                onClick={openScrapeDialog}
                disabled={triggering}
                data-testid="scan-trends-now"
                style={{
                  background: triggering ? "rgba(255,255,255,0.06)" : "linear-gradient(135deg, var(--accent-purple), var(--accent-purple-deep))",
                  border: "none",
                  color: "#fff", padding: "10px 18px", borderRadius: "10px", fontSize: "12px", fontWeight: "700",
                  display: "flex", alignItems: "center", gap: "8px", whiteSpace: "nowrap", cursor: triggering ? "not-allowed" : "pointer",
                  boxShadow: triggering ? "none" : "0 4px 14px rgba(var(--accent-2-rgb), 0.35)"
                }}
              >
                <RefreshCw size={14} className={triggering ? "animate-spin" : ""} />
                <span>{triggering ? "Scanning Trends..." : "Scan Trends Now"}</span>
              </button>
            </div>
          </div>

          {staleSync && (
            <DismissibleNotice
              kind="stale-sync"
              testId="stale-sync-note"
              dismissKey={dismissKeyFor({ finishedAt: lastSync })}
              style={{
                background: "rgba(245,158,11,0.12)", border: "1px solid rgba(245,158,11,0.45)",
                color: "#fbbf24", marginBottom: "16px",
              }}
            >
              No sync for {syncAge} days: the scheduler may not be running.
            </DismissibleNotice>
          )}

          {isMonitorActive ? (
            <CompetitorScanProgressCard
              scan={
                scan && ["queued", "running"].includes(String(scan.status || "").toLowerCase())
                  ? scan
                  : {
                    status: String(scraperStatus.status || "").toLowerCase(),
                    startedAt: queuedSince,
                    runType: scan?.runType || null,
                    cancelRequested: Boolean(scan?.cancelRequested),
                    progress: scan?.progress || null,
                    workerStalled: Boolean(scan?.workerStalled),
                  }
              }
              onDemandWorker={onDemandWorker}
              queuedSince={queuedSince}
              stopMessage={stopMessage}
            />
          ) : (
            <StartingNote
              enabled={onDemandWorker}
              queued={scraperStatus.status === "QUEUED"}
              since={queuedSince}
            />
          )}

          {!scanActive && <ScanOutcomeCardCompetitors scan={scan} />}

          {/* Feed Filters */}
          <div style={{ display: "flex", flexDirection: "column", gap: "10px", marginBottom: "20px" }}>
            <div role="group" aria-label="Brand scope" style={{ display: "inline-flex", borderRadius: "8px", overflow: "hidden", border: "1px solid var(--border-subtle)" }}>
                {[["all", "All"], ["own", "Ours"], ["competitors", "Competitors"]].map(([value, label]) => (
                  <button key={value} type="button" data-testid={`brand-scope-${value}`} aria-pressed={scope === value} onClick={() => { setScope(value); setOffset(0); }} style={{ fontSize: "11px", fontWeight: "700", padding: "6px 10px", cursor: "pointer", background: scope === value ? "rgba(var(--accent-rgb),0.18)" : "transparent", color: scope === value ? "var(--accent-soft)" : "var(--text-muted)", border: 0 }}>{label}</button>
                ))}
              </div>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
              {["all", "instagram", "tiktok", "youtube", "facebook"].map((p) => {
                const count = p === "all"
                  ? (platformCounts.instagram || 0) + (platformCounts.tiktok || 0) + (platformCounts.youtube || 0) + (platformCounts.facebook || 0)
                  : (platformCounts[p] || 0);
                return (
                  <button
                    key={p}
                    onClick={() => { setPlatform(p); setOffset(0); }}
                    style={{
                      padding: "8px 14px", borderRadius: "10px", fontSize: "12px", fontWeight: "700",
                      background: platform === p ? "rgba(var(--accent-rgb), 0.18)" : "rgba(255,255,255,0.03)",
                      border: platform === p ? "1px solid var(--accent-pink)" : "1px solid var(--border-subtle)",
                      color: platform === p ? "#fff" : "var(--text-secondary)", cursor: "pointer",
                      transition: "all 0.2s ease", display: "flex", alignItems: "center", gap: "6px",
                    }}
                  >
                    <span>{platformTabLabel(p)}</span>
                    <span
                      data-testid={`platform-count-${p}`}
                      style={{
                        fontSize: "10px", fontWeight: "800", padding: "1px 6px", borderRadius: "999px",
                        background: "rgba(255,255,255,0.08)", color: "var(--text-muted)",
                      }}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "10px" }}>
              
              <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "11px", color: "var(--text-muted)" }}>
                <span>Sort</span>
                <select
                  aria-label="Sort posts"
                  data-testid="feed-sort"
                  value={sort}
                  onChange={(event) => { setSort(event.target.value); setOffset(0); }}
                  style={{ padding: "6px 8px", borderRadius: "8px", background: "rgba(0,0,0,0.35)", border: "1px solid var(--border-subtle)", color: "#fff", fontSize: "12px" }}
                >
                  {SORT_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "11px", color: "var(--text-muted)" }}>
                <span>Page size</span>
                <select
                  aria-label="Posts per page"
                  data-testid="feed-page-size"
                  value={String(pageSize)}
                  onChange={(event) => {
                    const value = event.target.value;
                    setPageSize(value === "all" ? "all" : Number(value));
                    setOffset(0);
                  }}
                  style={{ padding: "6px 8px", borderRadius: "8px", background: "rgba(0,0,0,0.35)", border: "1px solid var(--border-subtle)", color: "#fff", fontSize: "12px" }}
                >
                  {PAGE_SIZE_OPTIONS.map((value) => (
                    <option key={String(value)} value={String(value)}>
                      {value === "all" ? "1000 (max)" : value}
                    </option>
                  ))}
                </select>
              </label>
              <span data-testid="feed-range" style={{ fontSize: "12px", color: "var(--text-muted)" }}>
                Showing {showingFrom}-{showingTo} of {totalPosts}
              </span>
              <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                <button
                  type="button"
                  data-testid="feed-prev"
                  aria-label="Previous page"
                  disabled={offset <= 0}
                  onClick={() => setOffset((value) => Math.max(0, value - pageLimit))}
                  style={{
                    padding: "6px 10px", borderRadius: "8px", fontSize: "12px", fontWeight: "700",
                    background: "rgba(255,255,255,0.03)", border: "1px solid var(--border-subtle)",
                    color: offset <= 0 ? "var(--text-muted)" : "#fff",
                    cursor: offset <= 0 ? "not-allowed" : "pointer",
                  }}
                >
                  Previous
                </button>
                <button
                  type="button"
                  data-testid="feed-next"
                  aria-label="Next page"
                  disabled={offset + pageLimit >= totalPosts}
                  onClick={() => setOffset((value) => value + pageLimit)}
                  style={{
                    padding: "6px 10px", borderRadius: "8px", fontSize: "12px", fontWeight: "700",
                    background: "rgba(255,255,255,0.03)", border: "1px solid var(--border-subtle)",
                    color: offset + pageLimit >= totalPosts ? "var(--text-muted)" : "#fff",
                    cursor: offset + pageLimit >= totalPosts ? "not-allowed" : "pointer",
                  }}
                >
                  Next
                </button>
              </div>
              <div style={{ marginLeft: "auto" }}>
                <CompetitorPicker
                  options={withOwnBadges(organicOptions)}
                  selection={organicSelection}
                  onChange={setOrganicSelection}
                  label="Competitors"
                  compact
                  countUnit="post"
                />
              </div>
            </div>
          </div>

          {/* Posts Grid */}
          {!loading && visiblePosts.length === 0 ? (
            <div className="glass-panel" style={{ padding: "64px 32px", textAlign: "center" }}>
              <Inbox size={40} color="var(--text-muted)" style={{ margin: "0 auto 12px" }} />
              <h3 style={{ fontSize: "16px", fontWeight: "700", color: "#fff" }}>No Competitor Posts Found Yet</h3>
              <p data-testid="empty-reason" style={{ fontSize: "13px", color: "var(--text-secondary)", marginTop: "6px", maxWidth: "520px", margin: "6px auto 0" }}>
                {emptyReason}
              </p>
              <p style={{ fontSize: "12px", color: "var(--text-muted)", marginTop: "8px", maxWidth: "480px", margin: "8px auto 0" }}>
                Scan Trends Now retrieves the latest reels, shorts and posts from the configured competitor accounts.
              </p>
            </div>
          ) : (
            // P10: one section per competitor, reusing the Ad Intelligence rail.
            <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: "28px" }}>
              {organicGroups.map((group) => (
                <div key={group.key} data-testid="organic-rail" data-competitor={group.key} style={{ minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "12px", flexWrap: "wrap" }}>
                    <h3 style={{ fontSize: "15px", fontWeight: "800", color: "#fff" }}>{group.competitor}</h3>
                    {group.ads.some((ad) => ad.isOwn) && (
                      <span data-testid="own-ad-chip" style={{ fontSize: "9px", fontWeight: "800", padding: "2px 7px", borderRadius: "999px", background: "rgba(var(--accent-rgb),0.16)", color: "var(--accent-soft)", border: "1px solid rgba(var(--accent-rgb),0.35)" }}>Our brand</span>
                    )}
                    <span style={{
                      fontSize: "10px", fontWeight: "800", padding: "2px 8px", borderRadius: "999px",
                      background: "rgba(var(--accent-rgb),0.15)", color: "var(--accent-soft)",
                      border: "1px solid rgba(var(--accent-rgb),0.3)",
                    }}>
                      {group.count} post{group.count === 1 ? "" : "s"}
                    </span>
                    {group.platforms.length > 0 && (
                      <span
                        data-testid={`organic-sources-${slugifyCompetitor(group.competitor)}`}
                        style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "600" }}
                      >
                        {group.platforms.map((entry) => `${entry.label} ${entry.count}`).join(" · ")}
                      </span>
                    )}
                  </div>
                  <AdRail
                    items={group.ads}
                    label="posts"
                    noun="post"
                    plural="posts"
                    renderItem={(post) => (
                      <OrganicPostCard
                        post={post}
                        onOpen={() => setDetailsPost(post)}
                        tracked={trackedPostIds.has(String(post.id))}
                        onToggleTrack={() => toggleTrackedPost(post)}
                      />
                    )}
                  />
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {/* ---------------- AD INTELLIGENCE TAB CONTENT ---------------- */}
      {activeTab === "ads" && (
        <>
          {adsError ? (
            <div data-testid="ads-error" role="alert" style={{ marginBottom: "20px", padding: "16px 18px", borderRadius: "10px", background: "rgba(127,29,29,0.18)", border: "1px solid rgba(248,113,113,0.35)", display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
              <span style={{ fontSize: "12px", color: "#fca5a5" }}>Could not load competitor ads: {adsError}</span>
              <button type="button" data-testid="ads-retry" onClick={() => fetchCompetitorAds(adPlatform, adStatus)} style={{ marginLeft: "auto", padding: "6px 12px", borderRadius: "7px", background: "rgba(var(--accent-rgb),0.16)", border: "1px solid rgba(var(--accent-rgb),0.4)", color: "var(--accent-soft)", fontSize: "11px", fontWeight: "700", cursor: "pointer" }}>Retry</button>
            </div>
          ) : null}
          {adsLoading && !adsLoaded ? (
            <div data-testid="ads-loading" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 210px), 1fr))", gap: "16px", marginBottom: "28px" }}>
              {[0, 1, 2, 3].map((index) => (
                <div key={index} className="glass-panel" style={{ padding: "18px 20px", height: "86px", background: "linear-gradient(90deg, rgba(255,255,255,0.03), rgba(255,255,255,0.07), rgba(255,255,255,0.03))", backgroundSize: "200% 100%", animation: "pulse 1.4s ease-in-out infinite" }} />
              ))}
            </div>
          ) : null}
          {/* Ad Metric Banner */}
          <div className="ad-stats-grid" style={{ display: adsLoaded ? "grid" : "none", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: "16px", marginBottom: "28px" }}>
            <div className="glass-panel" style={{ padding: "18px 20px", minWidth: 0 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
                <span style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)" }}>ACTIVE CAMPAIGNS</span>
                <Megaphone size={16} color="#38bdf8" />
              </div>
              <div style={{ fontSize: "24px", fontWeight: "800", color: "#fff" }}>
                {adCounts.active}
              </div>
              <span style={{ fontSize: "11px", color: "#10b981", marginTop: "4px", display: "block" }}>
                Across tracked brands
              </span>
            </div>

            <div className="glass-panel" style={{ padding: "18px 20px", minWidth: 0 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
                <span style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)" }}>PLATFORMS WITH DATA</span>
                <Layers size={16} color="var(--accent-purple)" />
              </div>
              <div style={{ fontSize: "15px", fontWeight: "800", color: "#fff" }}>
                {adPlatforms.length === 0
                  ? "None yet"
                  : adPlatforms.map((p) => (p === "meta" ? "Meta" : p === "tiktok" ? "TikTok" : p === "google" ? "Google" : p)).join(" · ")}
              </div>
              <span style={{ fontSize: "11px", color: "var(--text-secondary)", marginTop: "4px", display: "block" }}>
                {adPlatforms.includes("tiktok")
                  ? "TikTok shows only competitor ads we could find"
                  : "TikTok ads are partial: no full ad list for Sri Lanka"}
              </span>
              {adPlatforms.includes("google") && (
                <span style={{ fontSize: "11px", color: "var(--text-secondary)", marginTop: "4px", display: "block" }}>
                  Google ads: Ads Transparency Center; no spend or impressions for Sri Lanka
                </span>
              )}
            </div>

            <div className="glass-panel" style={{ padding: "18px 20px", minWidth: 0 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "8px", marginBottom: "8px" }}>
                <span style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)", lineHeight: 1.35, overflowWrap: "anywhere", minWidth: 0 }}>TOP CALL-TO-ACTIONS</span>
                <Target size={16} color="var(--accent-pink)" style={{ flexShrink: 0 }} />
              </div>
              {topCtas.length ? (
                <div data-testid="ad-top-ctas" style={{ display: "flex", flexWrap: "wrap", gap: "6px", minWidth: 0 }}>
                  {topCtas.map((cta) => (
                    <span key={cta.label} style={{ display: "inline-flex", alignItems: "center", gap: "6px", maxWidth: "100%", padding: "4px 9px", borderRadius: "999px", background: "rgba(var(--accent-rgb),0.10)", border: "1px solid rgba(var(--accent-rgb),0.30)", color: "var(--accent-soft)", fontSize: "11px", fontWeight: "800", overflowWrap: "anywhere" }}>
                      <span style={{ minWidth: 0, overflowWrap: "anywhere" }}>{cta.label}</span>
                      <span style={{ color: "#fff", background: "rgba(255,255,255,0.12)", borderRadius: "999px", padding: "0 6px", fontSize: "10px", flexShrink: 0 }}>{cta.count}</span>
                    </span>
                  ))}
                </div>
              ) : (
                <div style={{ fontSize: "13px", fontWeight: "700", color: "var(--text-muted)" }}>CTA not provided</div>
              )}
              <span style={{ fontSize: "11px", color: "var(--text-secondary)", marginTop: "6px", display: "block" }}>
                Most common conversion hooks • {topCtas.length} CTA{topCtas.length === 1 ? "" : "s"}
              </span>
            </div>

            <div className="glass-panel" style={{ padding: "18px 20px", minWidth: 0 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "8px" }}>
                <span style={{ fontSize: "11px", fontWeight: "700", color: "var(--text-muted)" }}>SPEND AND REACH</span>
                <ShieldCheck size={16} color="#10b981" />
              </div>
              <div style={{ fontSize: "13px", fontWeight: "800", color: "#10b981", lineHeight: 1.35 }}>
                Not provided for Sri Lanka
              </div>
              <span style={{ fontSize: "11px", color: "var(--text-muted)", marginTop: "4px", display: "block" }}>
                No spend, reach or impressions in the Meta payload
              </span>
            </div>
          </div>

          {/* Ad Filter & Action Bar (P4.2 STEP 3: wraps instead of overflowing at 390px) */}
          <div style={{
            display: "flex", flexWrap: "wrap", justifyContent: "space-between",
            alignItems: "center", gap: "10px", marginBottom: "20px",
          }}>
            <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
              <div role="group" aria-label="Brand scope" style={{ display: "inline-flex", borderRadius: "8px", overflow: "hidden", border: "1px solid var(--border-subtle)" }}>
                {[["all", "All"], ["own", "Ours"], ["competitors", "Competitors"]].map(([value, label]) => (
                  <button key={value} type="button" data-testid={`brand-scope-${value}`} aria-pressed={scope === value} onClick={() => { setScope(value); setOffset(0); }} style={{ fontSize: "11px", fontWeight: "700", padding: "6px 10px", cursor: "pointer", background: scope === value ? "rgba(var(--accent-rgb),0.18)" : "transparent", color: scope === value ? "var(--accent-soft)" : "var(--text-muted)", border: 0 }}>{label}</button>
                ))}
              </div>
              {["all", "meta", "tiktok", "google"].map(p => (
                <button
                  key={p}
                  onClick={() => setAdPlatform(p)}
                  style={{
                    padding: "8px 16px", borderRadius: "10px", fontSize: "12px", fontWeight: "700",
                    background: adPlatform === p ? "rgba(56, 189, 248, 0.18)" : "rgba(255,255,255,0.03)",
                    border: adPlatform === p ? "1px solid #38bdf8" : "1px solid var(--border-subtle)",
                    color: adPlatform === p ? "#fff" : "var(--text-secondary)", cursor: "pointer",
                  }}
                >
                  {p === "all"
                    ? "All Ad Networks"
                    : (p === "meta"
                      ? "Meta (FB & IG)"
                      : (p === "google" ? "Google & YouTube ads" : "TikTok ads (partial)"))}
                </button>
              ))}

              <div style={{ width: "1px", height: "20px", background: "var(--border-subtle)", margin: "0 4px" }} />

              {/* P11: the counts come from the API, computed on the effective status. */}
              {[["active", "Active Only"], ["inactive", "Historical"]].map(([st, label]) => (
                <button
                  key={st}
                  onClick={() => setAdStatus(st)}
                  data-testid={`ad-status-${st}`}
                  aria-pressed={adStatus === st}
                  style={{
                    padding: "8px 14px", borderRadius: "8px", fontSize: "11px", fontWeight: "600",
                    background: adStatus === st ? "rgba(255,255,255,0.08)" : "transparent",
                    border: adStatus === st ? "1px solid var(--border-subtle)" : "1px solid transparent",
                    color: adStatus === st ? "#fff" : "var(--text-muted)", cursor: "pointer",
                  }}
                >
                  {label} ({st === "active" ? adCounts.active : adCounts.inactive})
                </button>
              ))}

              <div style={{ width: "1px", height: "20px", background: "var(--border-subtle)", margin: "0 4px" }} />

              {/* P4.2 STEP 3: ONE picker - it filters the ads view AND chooses what
                  Check progress captures, deduplicated by brand name. */}
              <CompetitorPicker
                options={withOwnBadges(competitorOptions)}
                selection={selection}
                onChange={setSelection}
                label="Competitors"
                compact
              />
            </div>

            {/* P11: what the status is judged against. Text only: nothing is run. */}
            <div
              data-testid="ad-status-as-of"
              style={{ flexBasis: "100%", fontSize: "11px", color: "var(--text-muted)", marginTop: "-2px" }}
            >
              Status as of {adAsOf ? formatLastSync(adAsOf) : "the latest capture"}. Run Check progress to refresh.
            </div>
            <div className="cr-ad-toolbar" data-testid="ad-action-toolbar">
              {(() => {
                const btn = checkButtonState(checkRun, {
                  checking,
                  checkError,
                  selectedCount: selectedCompetitorCount,
                });
                if (!btn.visible) return null;
                return (
                  <button
                    type="button"
                    onClick={() => setConfirmOpen(true)}
                    disabled={btn.disabled}
                    title={btn.title}
                    data-testid="check-progress-button"
                    className="cr-toolbar-btn cr-toolbar-btn-primary"
                  >
                    <RefreshCw size={14} aria-hidden="true" />
                    <span>{checkButtonLabel(selection, competitorOptions)}</span>
                  </button>
                );
              })()}
              <div className="cr-ad-toolbar-right">
                {(() => {
                  const persistentReport = latestReport || (checkReportId
                    ? { id: checkReportId, createdAt: checkRun?.finished_at || null }
                    : null);
                  if (!persistentReport?.id) return null;
                  const shortDate = formatReportShortDate(persistentReport.createdAt);
                  const fullDate = persistentReport.createdAt ? formatLastSync(persistentReport.createdAt) : null;
                  const fullLabel = fullDate && fullDate !== "Not run yet"
                    ? `Latest report from ${fullDate}`
                    : "Latest report";
                  return (
                    <a
                      href={`/competitors/report/${persistentReport.id}`}
                      className="cr-toolbar-btn cr-toolbar-btn-secondary"
                      data-testid="view-latest-report"
                      title={fullLabel}
                      aria-label={fullLabel}
                    >
                      <span>Latest report</span>
                      {shortDate && (
                        <span
                          className="cr-toolbar-date-pill"
                          data-testid="view-latest-report-date"
                        >
                          {shortDate}
                        </span>
                      )}
                      <ArrowRight size={14} aria-hidden="true" />
                    </a>
                  );
                })()}
                <a
                  href="/competitors/reports"
                  className="cr-toolbar-btn cr-toolbar-btn-ghost"
                  data-testid="all-reports-link"
                >
                  <List size={14} aria-hidden="true" />
                  <span>All reports</span>
                </a>
              </div>
            </div>
          </div>

          {!checkError && checkRun && ["queued", "running"].includes(String(checkRun.status || "").toLowerCase()) ? (
            <CheckRunProgressCard
              run={checkRun}
              onDemandWorker={onDemandWorker}
              queuedSince={checkQueuedSince}
              onRequestStop={openStopCheckDialog}
              stopDisabled={checkStopBusy}
              stopMessage={checkStopMessage}
            />
          ) : (checkMessage || isRecentCheckRun(checkRun)) ? (
            <CheckRunOutcomeCard
              run={checkError && checkRun && ["queued", "running"].includes(String(checkRun.status || "").toLowerCase()) ? null : checkRun}
              reportId={checkReportId || (String(checkRun?.status || "").toLowerCase() === "completed" ? checkRun?.reportId || null : null)}
              message={checkMessage}
              error={checkError}
            />
          ) : null}

          {/* P5 STEP 3e: one honest line, shown with the TikTok filter. */}
          {adPlatform === "tiktok" && (
            <p
              data-testid="tiktok-partial-note"
              style={{ fontSize: "12px", color: "var(--text-muted)", marginBottom: "14px" }}
            >
              TikTok does not publish a full ad list for Sri Lanka. We show competitor ads we could find.
            </p>
          )}

          {/* Ad Cards Grid — grouped by competitor (P4.1 A2 follow-up) */}
          {/* P5 STEP 3e: the TikTok tab explains what it can and cannot show. */}
          {adPlatform === "tiktok" && !ads.some((ad) => ad.platform === "tiktok") ? (
            <div className="glass-panel" style={{ padding: "56px 32px", textAlign: "center" }}>
              <Tv size={40} color="var(--text-muted)" style={{ margin: "0 auto 12px" }} />
              <h3 style={{ fontSize: "16px", fontWeight: "700", color: "#fff" }}>
                No TikTok ads found for our competitors
              </h3>
              <p style={{ fontSize: "13px", color: "var(--text-secondary)", marginTop: "8px", maxWidth: "560px", margin: "8px auto 0" }}>
                TikTok does not publish a full ad list for Sri Lanka. We sweep the Creative Center
                top-ads ranking and ask Adyntel for each competitor&apos;s own Spark ads, then keep
                ONLY the ads that match a competitor. Nothing matched in the last check, so nothing
                is shown here rather than guessed data.
              </p>
            </div>
          ) : adsLoaded && visibleAds.length === 0 ? (
            <div className="glass-panel" style={{ padding: "64px 32px", textAlign: "center" }}>
              <Megaphone size={40} color="var(--text-muted)" style={{ margin: "0 auto 12px" }} />
              <h3 data-testid="ad-empty-title" style={{ fontSize: "16px", fontWeight: "700", color: "#fff" }}>
                {adCounts.active + adCounts.inactive === 0
                  ? "No Competitor Ads Captured Yet"
                  : adStatus === "inactive"
                    ? "No ended ads yet"
                    : "No active ads"}
              </h3>
              <p style={{ fontSize: "13px", color: "var(--text-secondary)", marginTop: "6px", maxWidth: "480px", margin: "6px auto 0" }}>
                {adCounts.active + adCounts.inactive === 0
                  ? "Click \"Check progress\" to capture each competitor's latest ads and follower counts, then open the report."
                  : adStatus === "inactive"
                    ? "Every captured ad is still running (last shown within a day of the latest capture)."
                    : "No ad is still running. The ended ones are in the Historical tab."}
              </p>
              {adCounts.active + adCounts.inactive > 0 && (
                <button
                  type="button"
                  onClick={() => setAdStatus(adStatus === "inactive" ? "active" : "inactive")}
                  data-testid="ad-empty-switch"
                  style={{
                    marginTop: "16px", padding: "9px 16px", borderRadius: "9px", cursor: "pointer",
                    background: "rgba(255,255,255,0.06)", border: "1px solid var(--border-subtle)",
                    color: "#fff", fontSize: "12px", fontWeight: "700",
                  }}
                >
                  {adStatus === "inactive" ? `View Active (${adCounts.active})` : `View Historical (${adCounts.inactive})`}
                </button>
              )}
              <button
                onClick={() => setConfirmOpen(true)}
                disabled={checking}
                style={{
                  marginTop: "20px",
                  background: "linear-gradient(135deg, #0284c7, #0369a1)", color: "#fff",
                  padding: "10px 20px", borderRadius: "10px", border: "none",
                  fontWeight: "700", fontSize: "13px", cursor: checking ? "not-allowed" : "pointer"
                }}
              >
                Check progress now
              </button>
            </div>
          ) : (

            <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: "24px" }}>
              {adGroups.map((group) => (
                <div key={group.competitor} style={{ minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "10px", marginBottom: "12px", flexWrap: "wrap" }}>
                    <h3 style={{ fontSize: "15px", fontWeight: "800", color: "#fff" }}>{group.competitor}</h3>
                    {group.ads.some((ad) => ad.isOwn) && (
                      <span data-testid="own-ad-chip" style={{ fontSize: "9px", fontWeight: "800", padding: "2px 7px", borderRadius: "999px", background: "rgba(var(--accent-rgb),0.16)", color: "var(--accent-soft)", border: "1px solid rgba(var(--accent-rgb),0.35)" }}>Our brand</span>
                    )}
                    <span style={{
                      fontSize: "10px", fontWeight: "800", padding: "2px 8px", borderRadius: "999px",
                      background: "rgba(56,189,248,0.15)", color: "#7dd3fc",
                      border: "1px solid rgba(56,189,248,0.3)",
                    }}>
                      {group.count} ad{group.count === 1 ? "" : "s"}
                    </span>
                    {/* P9 STEP 1: "Meta 4 · TikTok 3 · Google 2" next to the competitor name. */}
                    {(group.sources || []).length > 0 && (
                      <span
                        data-testid={`competitor-sources-${slugifyCompetitor(group.competitor)}`}
                        style={{ fontSize: "11px", color: "var(--text-muted)", fontWeight: "600" }}
                      >
                        {perSourceCountLabel(group.ads)}
                      </span>
                    )}
                  </div>
                  <AdRail
                    ads={group.ads}
                    label="ads"
                    renderAd={(ad) => {
                const isMeta = ad.platform === "meta";
                const isTikTok = ad.platform === "tiktok";
                const isGoogle = ad.platform === "google";
                // A saved ad the newest check no longer returns has no real end date, so a
                // running-time figure ("95d active") would be misleading there.
                const activeDuration = (isTikTok || isGoogle || ad.historicalReason)
                  ? null
                  : computeActiveDuration(ad.startDate, ad.endDate);
                const firstSeen = isTikTok ? tiktokFirstSeen(ad) : null;
                const cardStats = isTikTok ? tiktokCardStats(ad) : [];
                const tiktokBoosted = isTikTok && ad.source === "tiktok_spark";
                const googleSource = isGoogle ? googleSourceLabel(ad) : null;
                const googleStatus = isGoogle ? googleStatusLabel(ad) : null;
                // P11: the badge shows the EFFECTIVE status. Google prints the last shown date
                // in both states; TikTok keeps its source wording (it reports no end date).
                const lastShownBadge = isGoogle
                  ? googleLastShownLabel(ad.lastShown, ad.referenceDate || adReferenceDate)
                  : null;
                const statusLabel = isGoogle
                  ? (ad.isActive ? `ACTIVE · ${lastShownBadge}` : `ENDED · ${lastShownBadge}`)
                  : (isTikTok
                    ? (tiktokStatusLabel(ad.source) || "TikTok ad")
                    : (ad.historicalReason
                      // Saved ad the newest check no longer returned (Meta reports no end date).
                      ? `${ad.historicalReason === "not_returned" ? "NO LONGER RUNNING" : "OLDER CHECK"}${formatAdDate(ad.lastSeenAt) ? ` · LAST SEEN ${formatAdDate(ad.lastSeenAt)}` : ""}`
                      : (ad.isActive ? "ACTIVE" : "ENDED")));
                const statusColor = isGoogle
                  ? (ad.isActive ? "#34d399" : "#9ca3af")
                  : (isTikTok
                    ? (tiktokBoosted ? "#c084fc" : "#7dd3fc")
                    : (ad.isActive ? "#10b981" : "#9ca3af"));
                const statusBg = isGoogle
                  ? (ad.isActive ? "rgba(52,211,153,0.14)" : "rgba(107, 114, 128, 0.15)")
                  : (isTikTok
                    ? (tiktokBoosted ? "rgba(var(--accent-2-rgb),0.15)" : "rgba(56,189,248,0.15)")
                    : (ad.isActive ? "rgba(16, 185, 129, 0.15)" : "rgba(107, 114, 128, 0.15)"));
                const statusBorder = isGoogle
                  ? (ad.isActive ? "rgba(52,211,153,0.3)" : "rgba(107, 114, 128, 0.3)")
                  : (isTikTok
                    ? (tiktokBoosted ? "rgba(var(--accent-2-rgb),0.35)" : "rgba(56,189,248,0.35)")
                    : (ad.isActive ? "rgba(16, 185, 129, 0.3)" : "rgba(107, 114, 128, 0.3)"));

                return (
                  <div
                    key={ad.id}
                    className="glass-panel"
                    style={{
                      padding: "20px", display: "flex", flexDirection: "column",
                      border: "1px solid var(--border-subtle)", borderRadius: "12px",
                      transition: "transform 0.2s ease, border-color 0.2s ease"
                    }}
                  >
                    <div>
                      {/* Top platform & status bar */}
                      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
                        <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap", minWidth: 0 }}>
                          <span style={{
                            fontSize: "10px", fontWeight: "800", textTransform: "uppercase",
                            padding: "4px 8px", borderRadius: "6px",
                            background: isMeta ? "rgba(56, 189, 248, 0.15)" : (isGoogle ? "rgba(var(--accent-2-rgb),0.15)" : "rgba(0, 242, 234, 0.15)"),
                            color: isMeta ? "#38bdf8" : (isGoogle ? "#c084fc" : "var(--accent-cyan)"),
                            border: `1px solid ${isMeta ? "rgba(56, 189, 248, 0.3)" : (isGoogle ? "rgba(var(--accent-2-rgb),0.3)" : "rgba(0, 242, 234, 0.3)")}`
                          }}>
                            {isMeta
                              ? "Meta Ad Library"
                              : (isTikTok ? tiktokSourceLabel(ad.source) : googleSource)}
                          </span>
                          <span style={{
                            fontSize: "10px", fontWeight: "800", textTransform: "uppercase",
                            padding: "4px 7px", borderRadius: "6px",
                            background: statusBg,
                            color: statusColor,
                            border: `1px solid ${statusBorder}`
                          }}>
                            <span data-testid="ad-status-badge">{statusLabel}</span>
                          </span>
                        </div>

                        {activeDuration && (
                          <span style={{ fontSize: "11px", color: "var(--text-muted)", display: "flex", alignItems: "center", gap: "4px" }}>
                            <Clock size={12} />
                            <span>{activeDuration}</span>
                          </span>
                        )}
                      </div>

                      {/* Brand name */}
                      <h4 style={{ fontSize: "16px", fontWeight: "700", color: "#fff", marginBottom: "8px" }}>
                        {ad.competitor}<ReferenceOnlyTag show={ad.referenceOnly} />
                      </h4>

                      {/* P4.2 STEP 2: media by kind (image, video poster, placeholder) */}
                      {isGoogle && ad.surface === "search" ? (
                        <GoogleTextAdTile ad={ad} onOpen={() => openAdDetails(ad)} />
                      ) : (
                        <AdMediaTile ad={ad} onOpen={() => openAdDetails(ad)} />
                      )}

                      {/* Ad text / Copy */}
                      {isGoogle ? (
                        <div style={{ marginBottom: "12px" }}>
                          <strong style={{ fontSize: "13px", color: "#fff", lineHeight: 1.45 }}>
                            {ad.headline || ad.adText || "Google ad"}
                          </strong>
                          {ad.description && (
                            <p style={{ fontSize: "12px", color: "var(--text-secondary)", lineHeight: 1.5, margin: "4px 0 0" }}>
                              {ad.description}
                            </p>
                          )}
                        </div>
                      ) : (
                        <p style={{
                          fontSize: "13px", color: "var(--text-secondary)", lineHeight: 1.5,
                          display: "-webkit-box", WebkitLineClamp: 3, WebkitBoxOrient: "vertical", overflow: "hidden",
                          marginBottom: "12px"
                        }}>
                          {ad.adText || "No ad text captured"}
                        </p>
                      )}

                      {/* P5.1: one compact stats line for TikTok, never more than one row. */}
                      {isTikTok && cardStats.length > 0 && (
                        <div
                          data-testid="tiktok-card-stats"
                          title={cardStats.map((stat) => stat.exact).filter(Boolean).join(" · ")}
                          style={{
                            display: "flex", alignItems: "center", gap: "10px", minHeight: "18px",
                            marginBottom: "10px", fontSize: "11px", color: "var(--text-secondary)",
                            whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis",
                          }}
                        >
                          {cardStats.map((stat) => (
                            <span key={stat.key}>
                              {stat.key === "ctr" ? stat.value : `${stat.value} ${stat.label}`}
                            </span>
                          ))}
                        </div>
                      )}

                      {/* Badges: CTA, Budget tier, Reach */}
                      <div style={{ display: "flex", flexWrap: "wrap", gap: "6px", marginBottom: "14px" }}>
                        {!isGoogle && (ad.ctaText ? (
                          <span style={{
                            fontSize: "10px", fontWeight: "700", padding: "3px 8px", borderRadius: "4px",
                            background: "rgba(var(--accent-rgb), 0.15)", color: "var(--accent-pink)",
                            border: "1px solid rgba(var(--accent-rgb), 0.3)"
                          }}>
                            CTA: {ad.ctaText}
                          </span>
                        ) : !isTikTok ? (
                          <span style={{
                            fontSize: "10px", fontWeight: "600", padding: "3px 8px", borderRadius: "4px",
                            background: "rgba(255,255,255,0.04)", color: "var(--text-muted)"
                          }}>
                            CTA not provided
                          </span>
                        ) : null)}

                        {ad.adFormat && (
                          <span style={{
                            fontSize: "10px", fontWeight: "600", padding: "3px 8px", borderRadius: "4px",
                            background: "rgba(255, 255, 255, 0.05)", color: "var(--text-muted)",
                            textTransform: "capitalize"
                          }}>
                            Format: {isGoogle ? googleFormatLabel(ad) : ad.adFormat}
                          </span>
                        )}

                        {isGoogle && Array.isArray(ad.regions) && ad.regions.length > 0 && (
                          <span style={{
                            fontSize: "10px", fontWeight: "600", padding: "3px 8px", borderRadius: "4px",
                            background: "rgba(56,189,248,0.08)", color: "#7dd3fc",
                            border: "1px solid rgba(56,189,248,0.22)",
                          }}>
                            Regions: {ad.regions.join(", ")}
                          </span>
                        )}

                        {isGoogle && ad.variationsCount != null && (
                          <span style={{
                            fontSize: "10px", fontWeight: "600", padding: "3px 8px", borderRadius: "4px",
                            background: "rgba(255,255,255,0.04)", color: "var(--text-muted)",
                          }}>
                            Variations: {ad.variationsCount}
                          </span>
                        )}

                        {!isGoogle && ad.budgetTier && (
                          <span style={{
                            fontSize: "10px", fontWeight: "700", padding: "3px 8px", borderRadius: "4px",
                            background: "rgba(245, 158, 11, 0.15)", color: "#f59e0b",
                            border: "1px solid rgba(245, 158, 11, 0.3)"
                          }}>
                            {isTikTok ? "Budget tier" : "Tier"}: {ad.budgetTier}
                          </span>
                        )}

                        {!isGoogle && ad.reachEstimate && (
                          <span style={{
                            fontSize: "10px", fontWeight: "600", padding: "3px 8px", borderRadius: "4px",
                            background: "rgba(16, 185, 129, 0.15)", color: "#10b981",
                          }}>
                            Reach: {ad.reachEstimate}
                          </span>
                        )}
                      </div>


                      {/* P4.1 A2 follow-up: the grouped details open in a modal dialog */}
                      <button
                        type="button"
                        onClick={() => openAdDetails(ad)}
                        style={{
                          marginTop: "10px", width: "100%", padding: "7px 10px", borderRadius: "8px",
                          border: "1px solid var(--border-subtle)", background: "rgba(56,189,248,0.10)",
                          color: "#7dd3fc", fontSize: "11px", fontWeight: "700", cursor: "pointer",
                          display: "flex", alignItems: "center", justifyContent: "center", gap: "6px",
                        }}
                      >
                        Details
                      </button>
                    </div>

                    {/* Footer bar */}
                    <div style={{
                      // P10: pinned to the card bottom, so the footer (and its link) sits at
                      // the same height on every card of a rail regardless of content above.
                      marginTop: "12px",
                      display: "flex", flexWrap: "wrap", gap: "4px 10px", justifyContent: "space-between", alignItems: "center",
                      paddingTop: "12px", borderTop: "1px solid var(--border-subtle)",
                      fontSize: "11px", color: "var(--text-muted)"
                    }}>
                      <span>
                        {isGoogle
                          ? (ad.firstShown || ad.lastShown
                            ? `First shown ${formatAdDate(ad.firstShown) || "unknown"} · Last shown ${formatAdDate(ad.lastShown) || "unknown"}`
                            : "Google dates not available")
                          : (isTikTok
                            ? (firstSeen ? `First seen ${firstSeen.value}` : "First seen date not available")
                            : (ad.startDate
                              ? `Started ${ad.startDate}${ad.daysRunning !== null && ad.daysRunning !== undefined ? ` · Running ${ad.daysRunning} days` : ""}`
                              : "Start date not available"))}
                      </span>

                      {ad.adDetailUrl && (
                        <a
                          href={ad.adDetailUrl}
                          target="_blank"
                          rel="noreferrer"
                          style={{
                            color: "#38bdf8", display: "flex", alignItems: "center", gap: "4px",
                            textDecoration: "none", fontWeight: "700"
                          }}
                        >
                          <span>{isGoogle ? "Ads Transparency Center" : (isTikTok ? (tiktokBoosted ? "TikTok" : "Creative Center") : "Ad Library")}</span>
                          <ExternalLink size={12} />
                        </a>
                      )}
                    </div>
                  </div>
                );
                    }}
                  />
                </div>
              ))}
            </div>
          )}
          <AdDetailsDialog
            ad={detailsAd}
            detailsLoading={detailsLoading}
            detailsError={detailsError}
            onRetryDetails={() => loadAdDetails(detailsAd)}
            siblings={detailsAd ? visibleAds.filter((item) => item.competitor === detailsAd.competitor) : []}
            onNavigate={(next) => { setDetailsAd(next); loadAdDetails(next); }}
            onClose={() => setDetailsAd(null)}
          />
          <CheckProgressDialog
            open={confirmOpen}
            competitorNames={selectedCompetitorNames}
            adsPerCompetitor={adsPerCompetitor}
            cooldownMinutes={CHECK_COOLDOWN_MINUTES}
            busy={checking}
            run={checkRun}
            message={checkMessage}
            cooldown={checkCooldown}
            wakeFailed={checkWakeFailed}
            error={checkError ? checkMessage : null}
            onAdsPerCompetitorChange={(value) => {
              setAdsPerCompetitor(rememberAdsPerCompetitor(
                typeof window === "undefined" ? null : window.localStorage,
                value,
              ));
            }}
            onStart={() => handleCheckProgress()}
            onRunAnyway={() => handleCheckProgress(true)}
            onCancel={() => setConfirmOpen(false)}
          />
        </>
      )}

      <StopScanDialog
        open={checkStopDialogOpen}
        busy={checkStopBusy}
        error={checkStopError}
        title="Stop check?"
        body="Stop this check? Competitors already captured are kept. No report is built."
        confirmLabel="Stop check"
        testIdPrefix="stop-check"
        onConfirm={requestStopCheck}
        onCancel={() => setCheckStopDialogOpen(false)}
      />
      <RefreshFollowersDialog
        open={profilesConfirmOpen}
        estimate={profileEstimate}
        busy={triggeringProfiles}
        error={profilesError}
        onConfirm={confirmRefreshFollowers}
        onCancel={() => setProfilesConfirmOpen(false)}
      />
      <ScrapeWindowDialog
        open={scrapeDialogOpen}
        value={scrapeDays}
        busy={triggering}
        onChange={setScrapeDays}
        onConfirm={confirmScrapeDialog}
        onCancel={() => setScrapeDialogOpen(false)}
      />
      <ScheduleDialog
        open={scheduleOpen}
        schedule={schedule}
        busy={scheduleBusy}
        error={scheduleError}
        onSave={saveSchedule}
        onCancel={() => setScheduleOpen(false)}
      />
      <StopScanDialog
        open={stopDialogOpen}
        busy={stopBusy}
        error={stopError}
        onConfirm={requestStopScan}
        onCancel={() => setStopDialogOpen(false)}
      />

      {detailsPost && (
        <PostDetailsDialog
          post={detailsPost}
          siblings={detailsSiblings}
          onNavigate={(next) => setDetailsPost(next)}
          onClose={() => setDetailsPost(null)}
        />
      )}
    </div>
  );
}
