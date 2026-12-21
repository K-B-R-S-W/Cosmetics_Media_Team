// Product Intel export: turns the three row sets from exportRows.js into a formatted
// .xlsx. SERVER ONLY: this module imports exceljs, so only the API route may import
// it. A "use client" module must never import it (the build would bundle exceljs).
//
// Look: one colour per column GROUP in the header row (so a buyer sees at a glance
// which columns are ours, theirs, the comparison and the recent moves), banded
// rows, real number formats, frozen headers and filters on every sheet.

import ExcelJS from "exceljs";

import { colomboDate, NOT_VERIFIED, POSITION } from "./exportRows.js";

// ---- palette ---------------------------------------------------------------

const FONT = "Calibri";
const INK = "FF0F172A";
const MUTED = "FF64748B";
const FAINT = "FF94A3B8";
const BORDER = "FFE2E8F0";
const BAND = "FFF8FAFC";

const GROUP = {
  ours: "FF1E3A5F", //  deep blue: our side
  theirs: "FF0F766E", // teal:      the competitor
  compare: "FF5B21B6", // violet:   the comparison
  moves: "FFB45309", //  amber:     recent moves
  trust: "FF475569", //  slate:     how sure we are
  brand: "FF1E3A5F",
};

const TONE = {
  red: { fill: "FFFEE2E2", font: "FF991B1B" },
  green: { fill: "FFDCFCE7", font: "FF166534" },
  amber: { fill: "FFFEF3C7", font: "FF92400E" },
  grey: { fill: "FFF1F5F9", font: "FF64748B" },
  teal: { fill: "FFCCFBF1", font: "FF115E59" },
};

const POSITION_TONE = {
  [POSITION.competitor_cheaper]: TONE.red,
  [POSITION.we_cheapest]: TONE.green,
  [POSITION.tie]: TONE.amber,
  [POSITION.out_of_stock]: TONE.grey,
  [POSITION.removed]: TONE.grey,
  [POSITION.edition_unverified]: TONE.amber,
  [POSITION.edition_differs]: TONE.amber,
  [POSITION.no_offer]: TONE.grey,
  [POSITION.not_comparable]: TONE.grey,
};

const FORMAT = {
  money: "#,##0.00",
  signed: "+#,##0.00;-#,##0.00;0.00",
  pct: '+0.0"%";-0.0"%";0.0"%"',
  date: "dd mmm yyyy",
  datetime: "dd mmm yyyy hh:mm",
  int: "0",
};

// ---- helpers -----------------------------------------------------------------

const isHttp = (value) => /^https?:\/\//i.test(String(value || ""));

export function exportFileName(brandName, now = Date.now()) {
  const slug =
    String(brandName || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "company";
  const day = colomboDate(new Date(now).toISOString(), { dateOnly: true }).toISOString().slice(0, 10);
  return `${slug}-product-intel-${day}.xlsx`;
}

const thin = { style: "thin", color: { argb: BORDER } };
const BORDERS = { top: thin, left: thin, bottom: thin, right: thin };

function styleHeader(cell, argb) {
  cell.font = { name: FONT, size: 10, bold: true, color: { argb: "FFFFFFFF" } };
  cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb } };
  cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
  cell.border = { ...BORDERS, left: { style: "thin", color: { argb: "FFFFFFFF" } } };
}

/** Write one value with the look its kind needs. */
function writeCell(cell, value, kind, banded) {
  const base = { name: FONT, size: 10, color: { argb: INK } };
  cell.font = base;
  cell.border = BORDERS;
  cell.alignment = { vertical: "middle", horizontal: "left" };
  if (banded) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: BAND } };

  const empty = value === null || value === undefined || value === "";
  if (empty) {
    cell.value = null;
    return;
  }

  const tone = (t, extra = {}) => {
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: t.fill } };
    cell.font = { ...base, color: { argb: t.font }, ...extra };
  };

  switch (kind) {
    case "money":
    case "signed": {
      cell.value = Number(value);
      cell.numFmt = kind === "money" ? FORMAT.money : FORMAT.signed;
      cell.alignment = { vertical: "middle", horizontal: "right" };
      if (kind === "signed" && Number(value) !== 0) {
        cell.font = { ...base, color: { argb: Number(value) < 0 ? TONE.red.font : TONE.green.font } };
      }
      return;
    }
    case "pct": {
      cell.value = Number(value);
      cell.numFmt = FORMAT.pct;
      cell.alignment = { vertical: "middle", horizontal: "right" };
      if (Number(value) !== 0) {
        cell.font = { ...base, color: { argb: Number(value) < 0 ? TONE.red.font : TONE.green.font } };
      }
      return;
    }
    case "int": {
      cell.value = Number(value);
      cell.numFmt = FORMAT.int;
      cell.alignment = { vertical: "middle", horizontal: "center" };
      return;
    }
    case "date":
    case "datetime": {
      cell.value = value;
      cell.numFmt = kind === "date" ? FORMAT.date : FORMAT.datetime;
      cell.alignment = { vertical: "middle", horizontal: "center" };
      return;
    }
    case "link": {
      if (isHttp(value)) {
        cell.value = { text: "Open listing", hyperlink: String(value) };
        cell.font = { ...base, color: { argb: "FF1D4ED8" }, underline: true };
      } else {
        cell.value = String(value);
      }
      return;
    }
    case "position": {
      cell.value = String(value);
      cell.alignment = { vertical: "middle", horizontal: "center" };
      tone(POSITION_TONE[value] || TONE.grey, { bold: true });
      return;
    }
    case "stock": {
      cell.value = String(value);
      cell.alignment = { vertical: "middle", horizontal: "center" };
      if (value === "In stock") cell.font = { ...base, color: { argb: TONE.green.font }, bold: true };
      else if (value === "Out of stock") cell.font = { ...base, color: { argb: TONE.red.font }, bold: true };
      else cell.font = { ...base, color: { argb: MUTED } };
      return;
    }
    case "yesno": {
      cell.value = String(value);
      cell.alignment = { vertical: "middle", horizontal: "center" };
      if (value === "Yes") tone(TONE.green, { bold: true });
      else cell.font = { ...base, color: { argb: MUTED } };
      return;
    }
    case "carry": {
      cell.value = String(value);
      cell.alignment = { vertical: "middle", horizontal: "center" };
      if (value === "Yes") cell.font = { ...base, color: { argb: TONE.green.font }, bold: true };
      else tone(TONE.amber, { bold: true });
      return;
    }
    case "rank": {
      cell.value = Number(value);
      cell.numFmt = FORMAT.int;
      cell.alignment = { vertical: "middle", horizontal: "center" };
      if (Number(value) === 1) tone(TONE.green, { bold: true });
      return;
    }
    case "presence": {
      cell.alignment = { vertical: "middle", horizontal: "center" };
      if (value === NOT_VERIFIED) {
        cell.value = NOT_VERIFIED;
        cell.font = { ...base, italic: true, color: { argb: FAINT } };
      } else if (Number(value) > 0) {
        cell.value = Number(value);
        cell.numFmt = FORMAT.int;
        tone(TONE.teal, { bold: true });
      } else {
        cell.value = 0;
        cell.numFmt = FORMAT.int;
        cell.font = { ...base, color: { argb: FAINT } };
      }
      return;
    }
    case "event": {
      cell.value = String(value);
      cell.alignment = { vertical: "middle", horizontal: "center" };
      cell.font = { ...base, bold: true };
      return;
    }
    case "wrap": {
      cell.value = String(value);
      cell.alignment = { vertical: "middle", horizontal: "left", wrapText: true };
      return;
    }
    default:
      cell.value = String(value);
  }
}

/**
 * One table sheet: header in row 1 (so filters and pivots work), the data below it.
 * An empty table says so in the first cell instead of leaving a blank sheet.
 */
function addTable(workbook, { name, tab, columns, rows, freezeColumns, emptyMessage }) {
  const sheet = workbook.addWorksheet(name, {
    properties: { tabColor: { argb: tab }, defaultRowHeight: 18 },
    views: [{ state: "frozen", xSplit: freezeColumns, ySplit: 1, showGridLines: false }],
    pageSetup: {
      orientation: "landscape",
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      paperSize: 9,
      margins: { left: 0.4, right: 0.4, top: 0.5, bottom: 0.5, header: 0.2, footer: 0.2 },
    },
  });
  sheet.columns = columns.map((column) => ({ key: column.key, width: column.width }));

  const header = sheet.addRow(columns.map((column) => column.header));
  header.height = 46;
  columns.forEach((column, index) => styleHeader(header.getCell(index + 1), column.color));

  if (!rows.length) {
    const row = sheet.addRow([emptyMessage]);
    row.height = 22;
    const cell = row.getCell(1);
    cell.font = { name: FONT, size: 10, italic: true, color: { argb: MUTED } };
    cell.alignment = { vertical: "middle", horizontal: "left" };
  }

  rows.forEach((item, rowIndex) => {
    const row = sheet.addRow([]);
    row.height = 18;
    const banded = rowIndex % 2 === 1;
    columns.forEach((column, index) => {
      const value = column.get ? column.get(item) : item[column.key];
      writeCell(row.getCell(index + 1), value, column.kind || "text", banded);
    });
  });

  sheet.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } };
  sheet.pageSetup.printTitlesRow = "1:1";
  return sheet;
}

// ---- the three sheets --------------------------------------------------------

function brandPresenceSheet(workbook, { competitors, rows }) {
  const total = competitors.length;
  const columns = [
    { key: "brand", header: "Brand", width: 26, color: GROUP.brand },
    { key: "weCarry", header: "We carry it?", width: 12, color: GROUP.brand, kind: "carry" },
    { key: "ourProducts", header: "Our products", width: 14, color: GROUP.brand, kind: "int" },
    { key: "ourInStock", header: "Our products in stock", width: 15, color: GROUP.brand, kind: "int" },
    {
      key: "competitorsCarrying",
      header: `Competitors carrying (of ${total})`,
      width: 18,
      color: GROUP.compare,
      kind: "int",
    },
    { key: "ourRank", header: "Our rank (1 = widest range)", width: 18, color: GROUP.compare, kind: "rank" },
    { key: "rankedAmong", header: "Ranked among (stores)", width: 15, color: GROUP.compare, kind: "int" },
    ...competitors.map((store) => ({
      key: `store_${store.id}`,
      header: store.notFullyScanned ? `${store.domain}\n(not fully scanned)` : store.domain,
      width: 20,
      color: GROUP.theirs,
      kind: "presence",
      get: (row) => row.cells[store.id],
    })),
  ];
  return addTable(workbook, {
    name: "Brand Presence",
    tab: GROUP.brand,
    columns,
    rows,
    freezeColumns: 1,
    emptyMessage: "No brands to show yet. Run a scan first.",
  });
}

function comparisonSheet(workbook, rows) {
  const columns = [
    { key: "brand", header: "Brand", width: 18, color: GROUP.ours },
    { key: "product", header: "Our product", width: 44, color: GROUP.ours },
    { key: "size", header: "Size", width: 10, color: GROUP.ours },
    { key: "sku", header: "SKU", width: 14, color: GROUP.ours },
    { key: "ourRegular", header: "Our regular price (LKR)", width: 13, color: GROUP.ours, kind: "money" },
    { key: "ourSale", header: "Our sale price (LKR)", width: 13, color: GROUP.ours, kind: "money" },
    { key: "ourPrice", header: "Our price now (LKR)", width: 13, color: GROUP.ours, kind: "money" },
    { key: "ourStock", header: "Our stock", width: 12, color: GROUP.ours, kind: "stock" },
    { key: "priority", header: "Priority", width: 18, color: GROUP.compare },

    { key: "store", header: "Competitor store", width: 20, color: GROUP.theirs },
    { key: "theirTitle", header: "Their product title", width: 44, color: GROUP.theirs },
    { key: "theirPrice", header: "Their price now (LKR)", width: 13, color: GROUP.theirs, kind: "money" },
    { key: "theirRegular", header: "Their regular price (LKR)", width: 13, color: GROUP.theirs, kind: "money" },
    { key: "theirStock", header: "Their stock", width: 12, color: GROUP.theirs, kind: "stock" },
    { key: "theirStatus", header: "Their status", width: 20, color: GROUP.theirs },
    { key: "statusSince", header: "Out or gone since", width: 15, color: GROUP.theirs, kind: "date" },
    { key: "lastSeen", header: "Last seen", width: 13, color: GROUP.theirs, kind: "date" },
    { key: "url", header: "Listing", width: 14, color: GROUP.theirs, kind: "link" },

    { key: "gapLkr", header: "Gap vs ours (LKR)\n(− = they are cheaper)", width: 20, color: GROUP.compare, kind: "signed" },
    { key: "gapPct", header: "Gap vs ours (%)", width: 12, color: GROUP.compare, kind: "pct" },
    { key: "position", header: "Position", width: 24, color: GROUP.compare, kind: "position" },
    { key: "cheapest", header: "Cheapest competitor?", width: 14, color: GROUP.compare, kind: "yesno" },
    { key: "ourUnit", header: "Our price per 100 ml/g", width: 15, color: GROUP.compare, kind: "money" },
    { key: "theirUnit", header: "Their price per 100 ml/g", width: 15, color: GROUP.compare, kind: "money" },

    { key: "move", header: "Latest price move (30 days)", width: 22, color: GROUP.moves, kind: "event" },
    { key: "prevPrice", header: "Price before the move (LKR)", width: 16, color: GROUP.moves, kind: "money" },
    { key: "moveLkr", header: "Move (LKR)", width: 14, color: GROUP.moves, kind: "signed" },
    { key: "movePct", header: "Move (%)", width: 12, color: GROUP.moves, kind: "pct" },
    { key: "movedOn", header: "Moved on", width: 13, color: GROUP.moves, kind: "date" },
    { key: "moves30", header: "Price moves in 30 days", width: 16, color: GROUP.moves, kind: "int" },
    { key: "stockMove", header: "Latest stock move (30 days)", width: 28, color: GROUP.moves },
    { key: "stockMovedOn", header: "Stock moved on", width: 15, color: GROUP.moves, kind: "date" },
  ];
  return addTable(workbook, {
    name: "Product vs Competitors",
    tab: GROUP.theirs,
    columns,
    rows,
    freezeColumns: 2,
    emptyMessage: "No products to compare yet. Run a scan first.",
  });
}

function changesSheet(workbook, rows, windowDays) {
  const columns = [
    { key: "when", header: "When (Sri Lanka time)", width: 19, color: GROUP.moves, kind: "datetime" },
    { key: "store", header: "Competitor store", width: 20, color: GROUP.theirs },
    { key: "brand", header: "Brand", width: 18, color: GROUP.ours },
    { key: "ourProduct", header: "Our product", width: 44, color: GROUP.ours },
    { key: "theirTitle", header: "Their product title", width: 44, color: GROUP.theirs },
    { key: "event", header: "What happened", width: 18, color: GROUP.moves, kind: "event" },
    { key: "priceBefore", header: "Price before (LKR)", width: 13, color: GROUP.moves, kind: "money" },
    { key: "priceAfter", header: "Price after (LKR)", width: 13, color: GROUP.moves, kind: "money" },
    { key: "changeLkr", header: "Change (LKR)", width: 15, color: GROUP.moves, kind: "signed" },
    { key: "changePct", header: "Change (%)", width: 13, color: GROUP.moves, kind: "pct" },
    { key: "stockBefore", header: "Stock before", width: 15, color: GROUP.compare, kind: "stock" },
    { key: "stockAfter", header: "Stock after", width: 15, color: GROUP.compare, kind: "stock" },
    { key: "stockNow", header: "Stock now", width: 15, color: GROUP.compare, kind: "stock" },
    { key: "theirStatus", header: "Their status now", width: 20, color: GROUP.theirs },
    { key: "priority", header: "Priority", width: 18, color: GROUP.compare },
    { key: "theirPriceNow", header: "Their price now (LKR)", width: 13, color: GROUP.theirs, kind: "money" },
    { key: "ourPrice", header: "Our price now (LKR)", width: 13, color: GROUP.ours, kind: "money" },
    { key: "url", header: "Listing", width: 14, color: GROUP.theirs, kind: "link" },
  ];
  return addTable(workbook, {
    name: "Price Changes",
    tab: GROUP.moves,
    columns,
    rows,
    freezeColumns: 1,
    emptyMessage: `No price or stock changes on matched products in the last ${windowDays} days.`,
  });
}

/** The finished workbook as a Buffer. */
export async function buildWorkbookBuffer(data, { brandName = "" } = {}) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = brandName || "Product Intel";
  workbook.title = `${brandName ? `${brandName} ` : ""}Product Intel export`;
  workbook.subject = "Brand presence, product vs competitor prices, and 30-day price changes";
  workbook.created = new Date(data.meta.exportedAt);
  workbook.modified = new Date(data.meta.exportedAt);

  brandPresenceSheet(workbook, data.brandPresence);
  comparisonSheet(workbook, data.comparison);
  changesSheet(workbook, data.changes, data.meta.windowDays);

  workbook.views = [{ activeTab: 0, firstSheet: 0, visibility: "visible" }];
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
