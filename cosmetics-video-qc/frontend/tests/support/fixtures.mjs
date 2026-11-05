/**
 * P4.1 hotfix guards — fixtures for the render smoke tests.
 *
 * The payloads mirror the shapes the real API routes return (competitors, ads, check
 * config, reports) so a render test exercises the same fields the browser sees.
 */

export const POSTS_RESPONSE = {
  status: "STANDBY",
  lastRun: "2026-11-05 03:00",
  postsIngested: 2,
  posts: [
    {
      id: "post-1",
      platform: "instagram",
      competitor: "Spa Ceylon",
      caption: "New turmeric glow serum for the festive season",
      hashtags: "#spiceceylon #glow",
      date: "2026-11-04",
      views: 12000,
      likes: 940,
      comments: 41,
      url: "https://www.instagram.com/p/abc123/",
      isShort: true,
      durationSeconds: 21,
      contentType: "reel",
    },
    {
      id: "post-2",
      platform: "tiktok",
      competitor: "Janet",
      caption: "Three-step night routine",
      hashtags: "#janet",
      date: "2026-11-03",
      views: 48000,
      likes: 3100,
      comments: 120,
      url: "https://www.tiktok.com/@janet/video/2",
      isShort: true,
      durationSeconds: 34,
      contentType: "short",
    },
  ],
};

function adDetailGroups(competitor) {
  return {
    groups: [
      {
        title: "Who",
        fields: [
          { label: "Page", value: competitor },
          { label: "Page id", value: "1234567890" },
        ],
      },
      {
        title: "When",
        fields: [{ label: "Started", value: "2026-10-20" }],
      },
    ],
    notProvided: ["Likes", "Comments", "Shares", "Spend", "Reach"],
    images: [],
    adLibraryUrl: "https://www.facebook.com/ads/library/?id=ad-1",
  };
}

export const ADS_RESPONSE = {
  totalAds: 2,
  totalStored: 2,
  platforms: ["meta"],
  ads: [
    {
      id: "ad-1",
      competitor: "Spa Ceylon",
      platform: "meta",
      adText: "Turmeric glow serum — festive launch",
      adFormat: "VIDEO",
      ctaText: "SHOP_NOW",
      isActive: true,
      startDate: "2026-10-20",
      endDate: null,
      daysRunning: 16,
      creativeUrls: [],
      adDetailUrl: "https://www.facebook.com/ads/library/?id=ad-1",
      details: adDetailGroups("Spa Ceylon"),
    },
    {
      id: "ad-2",
      competitor: "Janet",
      platform: "meta",
      adText: "Night routine bundle",
      adFormat: "IMAGE",
      ctaText: "LEARN_MORE",
      isActive: true,
      startDate: "2026-10-28",
      endDate: null,
      daysRunning: 8,
      creativeUrls: [],
      adDetailUrl: "https://www.facebook.com/ads/library/?id=ad-2",
      details: adDetailGroups("Janet"),
    },
  ],
};

export const ADS_EMPTY_RESPONSE = {
  totalAds: 0,
  totalStored: 0,
  platforms: [],
  ads: [],
};

export const CHECK_CONFIG_RESPONSE = {
  runs: [],
  competitors: [
    { id: "c-1", name: "Janet" },
    { id: "c-2", name: "Spa Ceylon" },
  ],
  cooldownMinutes: 60,
  defaultAdsPerCompetitor: 2,
  maxAdsPerCompetitor: 10,
};

const RANKING = {
  rows: [
    {
      rank: 1,
      name: "Spa Ceylon",
      values: { followers_growth_pct: 2.4, active_ads: 3, new_ads: 1, avg_days_running_active: 12 },
    },
    {
      rank: 2,
      name: "Janet",
      values: { followers_growth_pct: null, active_ads: 2, new_ads: 0, avg_days_running_active: 8 },
    },
  ],
};

const COMPETITORS = [
  {
    competitor_id: "c-2",
    name: "Spa Ceylon",
    capture_count: 2,
    history_state: "comparison",
    followers: {
      instagram: {
        latest: 41200,
        previous: 40234,
        change_previous: { absolute: 966, percent: 2.4 },
        likes_total: null,
        history: [{ followers: 40000 }, { followers: 40234 }, { followers: 41200 }],
      },
    },
    ads: {
      active: 3,
      kept: 3,
      new: ["ad-1"],
      rotated_out: [],
      stopped: [],
      avg_days_running_active: 12,
      longest_running: { ad_id: "ad-1", days_running: 16 },
      platforms: ["facebook"],
      variants: 1,
      detail: [
        {
          ad_id: "ad-1",
          start_date: "2026-10-20",
          days_running: 16,
          is_active: true,
          platforms: ["facebook"],
          text_excerpt: "Turmeric glow serum — festive launch",
        },
      ],
    },
  },
  {
    competitor_id: "c-1",
    name: "Janet",
    capture_count: 2,
    history_state: "comparison",
    followers: {},
    ads: {
      active: 2,
      kept: 2,
      new: [],
      rotated_out: ["ad-9"],
      stopped: [],

      avg_days_running_active: 8,
      longest_running: { ad_id: "ad-2", days_running: 8 },
      platforms: ["facebook"],
      variants: null,
      detail: [],
    },
  },
];

/**
 * A report as `/api/competitors/reports/[reportId]` returns it.
 *
 * `baseline` switches the history state (the page then shows the baseline notice) and
 * `source: "rules"` is the deterministic fallback verdict.
 */
export function reportFixture({ baseline = false, source = "ai" } = {}) {
  const facts = {
    history_state: baseline ? "baseline" : "comparison",
    history_note: baseline ? "First capture recorded" : null,
    capture_count: baseline ? 1 : 2,
    first_captured_at: "2026-11-01T03:00:00+00:00",
    latest_captured_at: baseline ? "2026-11-01T03:00:00+00:00" : "2026-11-05T03:00:00+00:00",
    competitors: baseline
      ? COMPETITORS.map((row) => ({
        ...row,
        history_state: "baseline",
        followers: {},
        ads: { ...row.ads, new: [], rotated_out: [], stopped: [] },
      }))
      : COMPETITORS,
    data_limits: {
      meta_ads_metrics: "Meta returns no likes, comments, shares, spend, reach or impressions for Sri Lanka",
      tiktok_ads: "The TikTok ad library has no data for Sri Lanka",
    },
  };
  facts.ranking = RANKING;

  const verdict = source === "rules"
    ? {
      source: "rules",
      overall_summary: "Generated by rules, AI summary unavailable. Spa Ceylon leads with 3 active ads.",
      per_competitor: [
        {
          competitor_id: "c-2",
          verdict: "Spa Ceylon keeps 3 active ads, the longest running 16 days.",
          strengths: ["3 active ads"],
          risks: [],
        },
        {
          competitor_id: "c-1",
          verdict: "Janet keeps 2 active ads and no follower data.",
          strengths: [],
          risks: ["no follower data"],
        },
      ],
      recommended_actions: ["Re-run the check to compare"],
    }
    : {
      overall_summary: "Spa Ceylon grew its Instagram audience and kept 3 active ads; Janet has no follower data.",
      per_competitor: [
        {
          competitor_id: "c-2",
          verdict: "Spa Ceylon holds 3 active ads, the longest 16 days.",
          strengths: ["966 more Instagram followers"],
          risks: ["no spend or reach data"],
        },
        {
          competitor_id: "c-1",
          verdict: "Janet keeps 2 active ads with no follower history.",
          strengths: [],
          risks: ["no follower data"],
        },
      ],
      recommended_actions: ["Compare the next capture", "Watch the 16-day ad"],
    };

  return {
    id: "720171ee-0000-4000-8000-000000000000",
    createdAt: "2026-11-05T04:10:00.000Z",
    status: source === "rules" ? "ai_unavailable" : "ready",
    model: source === "rules" ? null : "nvidia/nemotron-3.5-lightning:free",
    factsHash: "abc123",
    checkRunId: "3415efc7-0000-4000-8000-000000000000",
    hasPdf: false,
    facts,
    verdict,
  };
}

export const REPORTS_LIST_RESPONSE = {
  reports: [
    {
      id: "720171ee-0000-4000-8000-000000000000",
      createdAt: "2026-11-05T04:10:00.000Z",
      status: "ready",
      model: "nvidia/nemotron-3.5-lightning:free",
    },
    {
      id: "11111111-0000-4000-8000-000000000000",
      createdAt: "2026-11-01T03:20:00.000Z",
      status: "ai_unavailable",
      model: null,
    },
  ],
};
