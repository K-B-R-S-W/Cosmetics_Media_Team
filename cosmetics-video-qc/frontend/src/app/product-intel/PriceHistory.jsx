"use client";

import { buildOfferHistory } from "@/lib/productIntel/history.js";
import { formatDate, formatLkr, stockLabel } from "@/lib/productIntel/format.js";

const WIDTH = 720;
const HEIGHT = 220;
const PLOT = { left: 84, right: 24, top: 14, bottom: 30 };
const GRID = "rgba(148,163,184,0.18)";
const STOCK_COLOR = { in_stock: "#4ade80", out_of_stock: "#f87171" };

function Fact({ label, children }) {
  return (
    <div>
      <div className="pi-field-label">{label}</div>
      <div style={{ marginTop: 3, color: "#fff", fontSize: 13, fontWeight: 600 }}>{children}</div>
    </div>
  );
}

/** A step chart: a price holds until the reading that changed it. */
function StepChart({ history }) {
  const { points, stockChanges, firstSeen, lastSeen } = history;
  const prices = points.map((point) => point.price);
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const innerWidth = WIDTH - PLOT.left - PLOT.right;
  const innerHeight = HEIGHT - PLOT.top - PLOT.bottom;
  // One date only: the dot sits in the middle rather than on the axis.
  const x = (at) => PLOT.left + (lastSeen === firstSeen ? innerWidth / 2 : ((at - firstSeen) / (lastSeen - firstSeen)) * innerWidth);
  const y = (price) => PLOT.top + (max === min ? innerHeight / 2 : ((max - price) / (max - min)) * innerHeight);
  const path = points
    .map((point, index) => (index ? `H${x(point.at).toFixed(1)}V${y(point.price).toFixed(1)}` : `M${x(point.at).toFixed(1)},${y(point.price).toFixed(1)}`))
    .join("");
  const yTicks = max === min ? [max] : [max, (max + min) / 2, min];
  const xTicks = (lastSeen === firstSeen ? [firstSeen] : [0, 1 / 3, 2 / 3, 1].map((share) => firstSeen + share * (lastSeen - firstSeen)))
    .map((at) => ({ at, label: formatDate(at) }))
    .filter((tick, index, all) => index === 0 || tick.label !== all[index - 1].label);
  // One dot per price level, so a flat history reads as a single labelled point.
  const dots = points.filter((point, index) => index === 0 || point.price !== points[index - 1].price);

  return (
    <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} role="img" aria-label="Product price history" style={{ width: "100%", maxWidth: WIDTH, height: "auto", display: "block" }}>
      {yTicks.map((value) => (
        <g key={value}>
          <line x1={PLOT.left} x2={WIDTH - PLOT.right} y1={y(value)} y2={y(value)} stroke={GRID} />
          <text x={PLOT.left - 8} y={y(value) + 3.5} textAnchor="end" fill="#94a3b8" fontSize="11">{formatLkr(value)}</text>
        </g>
      ))}
      {xTicks.map((tick, index) => (
        <text
          key={tick.at}
          x={x(tick.at)}
          y={HEIGHT - 8}
          textAnchor={xTicks.length === 1 ? "middle" : index === 0 ? "start" : index === xTicks.length - 1 ? "end" : "middle"}
          fill="#94a3b8"
          fontSize="11"
          data-testid="history-x-tick"
        >
          {tick.label}
        </text>
      ))}
      {points.length > 1 ? <path d={path} fill="none" stroke="#22d3ee" strokeWidth="2" /> : null}
      {dots.map((point) => (
        <circle key={point.at} cx={x(point.at)} cy={y(point.price)} r="3.5" fill="#a5f3fc">
          <title>{`${formatLkr(point.price)} on ${formatDate(point.at)}`}</title>
        </circle>
      ))}
      {stockChanges.map((change) => (
        <rect
          key={change.at}
          x={x(change.at) - 4.5}
          y={y(change.price) - 4.5}
          width="9"
          height="9"
          transform={`rotate(45 ${x(change.at)} ${y(change.price)})`}
          fill={STOCK_COLOR[change.stock]}
          data-testid="history-stock-marker"
        >
          <title>{`${stockLabel(change.stock)} on ${formatDate(change.at)}`}</title>
        </rect>
      ))}
    </svg>
  );
}

export default function PriceHistory({ offer, events }) {
  const history = buildOfferHistory(offer, events);
  if (!history.points.length) {
    return <div className="pi-muted">No price has been recorded for this listing yet.</div>;
  }
  return (
    <div style={{ display: "grid", gap: 10 }}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 28 }}>
        <Fact label="Current price">{formatLkr(history.currentPrice)}</Fact>
        {history.currentStock ? <Fact label="Stock">{stockLabel(history.currentStock)}</Fact> : null}
        <Fact label="First seen">{formatDate(history.firstSeen)}</Fact>
        <Fact label="Last seen">{formatDate(history.lastSeen)}</Fact>
      </div>
      <StepChart history={history} />
      {!history.priceChanged ? (
        <div className="pi-small">Price has not changed since {formatDate(history.unchangedSince)}.</div>
      ) : null}
      {history.stockChanges.length ? (
        <div className="pi-small">
          <span style={{ color: STOCK_COLOR.in_stock }}>◆</span> Back in stock{" "}
          <span style={{ color: STOCK_COLOR.out_of_stock, marginLeft: 10 }}>◆</span> Out of stock
        </div>
      ) : null}
      {history.removedAt ? (
        <div className="pi-small">No longer listed by the store since {formatDate(history.removedAt)}.</div>
      ) : null}
    </div>
  );
}
