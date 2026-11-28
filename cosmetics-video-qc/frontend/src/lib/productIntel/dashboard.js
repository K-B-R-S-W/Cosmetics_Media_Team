/**
 * CHECKPOINT 12 G: the data the Dashboard section needs, and nothing more.
 *
 * The Dashboard must not slow down, so this loader is deliberately narrow: it
 * reads the accepted matches with their offers, the stores and store health, the
 * last few hundred events, our own variants and the priority brand list. It does
 * NOT read the whole offer table, does not build price rows and does not touch
 * the Review Queue.
 */
import {
  buildStoreHealth,
  loadEvents,
  loadMatches,
  loadOffersByIds,
  loadOwnVariants,
  loadStoreScans,
  loadStores,
} from "./data.js";
import { loadPriorityBrands } from "./server.js";
// acceptsMatch is defined in kpi.js (the module that owns the decision test) and
// is only RE-EXPORTED through data.js's import, never exported from it. Importing
// it from data.js looked fine to lint and unit tests but failed the real build,
// so it is imported from its own module. No re-export is added to data.js: that
// would hide the mistake instead of fixing it.
import { acceptsMatch } from "./kpi.js";

/**
 * Stores with at least this many comparable pairs appear in the store chart.
 * Below it the median is noise, which is why the owner asked to hide them.
 */
export const DASHBOARD_MIN_STORE_SAMPLE = 5;

/** The events block shows the latest six; read a little more for safety. */
const EVENT_LIMIT = 200;

export async function loadDashboardData(supabase) {
  const [stores, storeScans, ownVariants, priorityBrands] = await Promise.all([
    loadStores(supabase),
    loadStoreScans(supabase),
    loadOwnVariants(supabase),
    typeof loadPriorityBrands === "function"
      ? loadPriorityBrands(supabase)
      : Promise.resolve([]),
  ]);
  const storeHealth = buildStoreHealth(stores, storeScans);
  const matches = await loadMatches(supabase);
  const accepted = matches.filter((match) => acceptsMatch(match));
  const offers = await loadOffersByIds(
    supabase,
    accepted.map((match) => match.offer_id).filter(Boolean),
  );
  const events = await loadEvents(supabase, { limit: EVENT_LIMIT });
  const eventOffers = await loadOffersByIds(
    supabase,
    events.map((event) => event.offer_id).filter(Boolean),
  );
  return {
    stores,
    storeHealth,
    ownVariants,
    priorityBrands: priorityBrands || [],
    matches: accepted,
    offers,
    events,
    eventOffers,
  };
}
