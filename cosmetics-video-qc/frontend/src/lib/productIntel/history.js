/**
 * The price and stock history of one competitor offer, built from its change
 * events and its current row. Pure: no queries, no clock.
 *
 * An event is only written when something changed, so between two events the
 * price and stock hold, and before the first one they are its previous_value.
 */
const priceOf = (value) => {
  const price = Number(value?.price);
  return Number.isFinite(price) && price > 0 ? price : null;
};
const stockOf = (value) => (["in_stock", "out_of_stock"].includes(value) ? value : null);
const timeOf = (value) => {
  const time = value ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : null;
};

export function buildOfferHistory(offer, events = []) {
  const sorted = events
    .map((event) => ({ ...event, at: timeOf(event.observed_at) }))
    .filter((event) => event.at !== null)
    .sort((left, right) => left.at - right.at);
  const currentPrice = priceOf({ price: offer?.effective_price_lkr });
  const currentStock = stockOf(offer?.stock_state);

  const first = sorted[0];
  const firstSeen = Math.min(...[timeOf(offer?.created_at), first?.at, timeOf(offer?.observed_at)].filter((time) => time != null));
  const lastSeen = Math.max(...[timeOf(offer?.observed_at), sorted.at(-1)?.at].filter((time) => time != null));
  const hasDates = Number.isFinite(firstSeen) && Number.isFinite(lastSeen);

  let price = priceOf(first?.previous_value) ?? priceOf(first?.current_value) ?? currentPrice;
  let stock = stockOf(first?.previous_value?.stock) ?? stockOf(first?.current_value?.stock) ?? currentStock;
  const points = [];
  const stockChanges = [];
  let removedAt = null;
  const add = (at, nextPrice, nextStock) => {
    if (stock && nextStock && nextStock !== stock) stockChanges.push({ at, stock: nextStock, price: nextPrice });
    price = nextPrice;
    stock = nextStock;
    if (price !== null) points.push({ at, price, stock });
  };

  if (hasDates && price !== null) points.push({ at: firstSeen, price, stock });
  for (const event of sorted) {
    if (event.event_type === "gone_30_days") continue; // still removed: no new reading
    if (event.event_type === "removed_product") {
      removedAt = event.at;
      continue;
    }
    removedAt = null;
    add(event.at, priceOf(event.current_value) ?? price, stockOf(event.current_value?.stock) ?? stock);
  }
  // The row itself is the latest reading.
  if (hasDates && lastSeen >= (points.at(-1)?.at ?? firstSeen)) {
    add(lastSeen, currentPrice ?? price, currentStock ?? stock);
  }

  const prices = points.map((point) => point.price);
  const lastPriceChange = points.reduce(
    (since, point, index) => (index && point.price !== points[index - 1].price ? point.at : since),
    points[0]?.at ?? null,
  );
  return {
    points,
    stockChanges,
    removedAt,
    firstSeen: hasDates ? firstSeen : null,
    lastSeen: hasDates ? lastSeen : null,
    currentPrice: currentPrice ?? prices.at(-1) ?? null,
    currentStock: currentStock ?? stock,
    priceChanged: new Set(prices).size > 1,
    unchangedSince: lastPriceChange,
  };
}
