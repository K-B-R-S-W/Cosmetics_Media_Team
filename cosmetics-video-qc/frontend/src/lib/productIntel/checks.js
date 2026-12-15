// Server side of "Check price": queue one check for one product and read it back.
// A link to a product we do not hold yet queues an "add and match" job instead.
// The worker does the work (backend/product_intel/checks.py and new_product.py).

import { BRAND } from "../brand.js";
import { randomUUID } from "node:crypto";

import { wakeProductIntelWorker } from "./scanQueue.js";

// Mirrors STALE_AFTER_SEC in backend/product_intel/checks.py (parity test).
export const CHECK_STALE_AFTER_SEC = 600;

const OWN_HOSTS = BRAND.isDefault
  ? new Set(["cosmetics.lk", "www.cosmetics.lk", "u71ajc-11.myshopify.com"])
  : new Set([BRAND.domain, `www.${BRAND.domain}`]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ACTIVE = ["queued", "running"];
const CHECK_COLUMNS =
  "id,own_product_id,product_handle,status,stores,changed,error_message,started_at,finished_at,created_at,heartbeat_at";

export class CheckRequestError extends Error {
  constructor(message, status = 400) {
    super(message);
    // A fixed sentence written here for the person; safe to send to the browser.
    this.userMessage = message;
    this.status = status;
  }
}

/** The product handle in a cosmetics.lk product link, or null. */
export function parseProductLink(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (!OWN_HOSTS.has(url.hostname.toLowerCase())) return null;
  const match = url.pathname.match(/\/products\/([^/]+)\/?$/);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]).toLowerCase();
  } catch {
    return null;
  }
}

async function first(query) {
  const { data, error } = await query;
  if (error) throw error;
  return (data || [])[0] || null;
}

async function findProduct(supabase, { productId, url }) {
  const select = () => supabase.from("product_intel_own_products").select("id,title,added_via");
  if (productId) {
    if (!UUID.test(String(productId))) throw new CheckRequestError("Product not found.", 404);
    const product = await first(select().eq("id", productId).limit(1));
    if (!product) throw new CheckRequestError("Product not found.", 404);
    return product;
  }
  const handle = parseProductLink(url);
  if (!handle) {
    throw new CheckRequestError(`Paste a ${BRAND.domain} product link (…/products/…).`, 400);
  }
  const product = await first(select().eq("handle", handle).limit(1));
  if (!product) return { handle };
  // Added from a link, but the job stopped before matching finished: run it again.
  if (product.added_via === "link" && !(await completedAdd(supabase, handle))) return { handle };
  return product;
}

function completedAdd(supabase, handle) {
  return first(
    supabase
      .from("product_intel_checks")
      .select("id")
      .eq("product_handle", handle)
      .eq("status", "complete")
      .limit(1),
  );
}

function activeCheck(supabase, column, value) {
  return first(
    supabase
      .from("product_intel_checks")
      .select(CHECK_COLUMNS)
      .eq(column, value)
      .in("status", ACTIVE)
      .order("created_at", { ascending: false })
      .limit(1),
  );
}

export async function enqueueCheck({
  supabase,
  userId,
  productId,
  url,
  now = Date.now(),
  wake = wakeProductIntelWorker,
}) {
  const found = await findProduct(supabase, { productId, url });
  const product = found.id ? { id: found.id, title: found.title } : null;
  const target = product ? ["own_product_id", product.id] : ["product_handle", found.handle];
  let check = await activeCheck(supabase, ...target);

  const stale =
    check?.status === "running" &&
    now - Date.parse(check.heartbeat_at || check.created_at) > CHECK_STALE_AFTER_SEC * 1000;
  if (stale) {
    const stamp = new Date(now).toISOString();
    const { error } = await supabase
      .from("product_intel_checks")
      .update({
        status: "failed",
        error_message: "the worker stopped before the check finished",
        finished_at: stamp,
        updated_at: stamp,
      })
      .eq("id", check.id);
    if (error) throw error;
    check = null;
  }

  let created = false;
  if (!check) {
    const stamp = new Date(now).toISOString();
    const row = {
      id: randomUUID(),
      own_product_id: product?.id || null,
      ...(product ? {} : { product_handle: found.handle }),
      status: "queued",
      requested_by: userId || null,
      stores: [],
      changed: false,
      created_at: stamp,
      updated_at: stamp,
    };
    const { error } = await supabase.from("product_intel_checks").insert(row);
    if (!error) {
      check = row;
      created = true;
    } else {
      // A second click won the race for the one active check per product.
      if (String(error.code || "") !== "23505") throw error;
      check = await activeCheck(supabase, ...target);
      if (!check) throw error;
    }
  }
  // A check still queued may be waiting on a wake that failed: ask again.
  const woke = check.status === "queued" ? await wake({ jobIds: [check.id] }) : null;
  return { check, product, created, wake: woke };
}

export async function readCheck({ supabase, checkId, now = Date.now() }) {
  if (!UUID.test(String(checkId))) return null;
  const check = await first(
    supabase.from("product_intel_checks").select(CHECK_COLUMNS).eq("id", checkId).limit(1),
  );
  if (!check) return null;
  let waitingForScan = false;
  // Measured here so a wrong browser clock cannot change the message.
  let queuedForSec = null;
  if (check.status === "queued") {
    queuedForSec = Math.max(0, Math.round((now - Date.parse(check.created_at)) / 1000)) || 0;
    // The one worker reads one thing at a time.
    const job = await first(
      supabase.from("product_intel_scan_jobs").select("id").eq("status", "running").limit(1),
    );
    waitingForScan = Boolean(job);
  }
  return { check, waiting_for_scan: waitingForScan, queued_for_sec: queuedForSec };
}
