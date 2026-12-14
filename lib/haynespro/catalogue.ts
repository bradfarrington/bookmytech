// The bookable repair catalogue for one vehicle — the single implementation
// behind BOTH clients (Task 16 Stage G for the web browser, Task 18 Stage 2 for
// `GET /api/mobile/v1/repairs/{tree,search}`).
//
// The website renders these nodes as a server component and the mobile app
// renders the same objects as JSON. Neither owns the logic: "which repairs can
// this car have, and what do they cost" lives here, so the two clients cannot
// quote a customer different prices for the same job.
//
// Everything upstream is memoised in lib/haynespro/tree.ts (repair-time nodes,
// ~1h) and lib/haynespro/vehicle.ts (reg → car type, ~30 days in Postgres), so
// browsing a level is normally one cheap call and often none.

import type { SupabaseClient } from "@supabase/supabase-js";
import { billableHours } from "@/lib/pricing/billable";
import { getHourlyRatePence, getRepairCombineMode } from "@/lib/pricing/calculate";
import { loadCatalogueOverlay } from "@/lib/catalogue/load-overlay";
import {
  bundlesAt,
  composeLevel,
  expandCatalogueItems,
  extraNodeIdsFor,
  isCustomGroupId,
  optionDisplayName,
  bundleOptionId,
  overrideFor,
  type CatalogueOverlay,
} from "@/lib/catalogue/overlay";
import { priceLevelParts, priceProductParts, type LevelParts, type PartsRow } from "@/lib/catalogue/level-parts";
import { loadCatalogueProducts } from "@/lib/catalogue/load-products";
import {
  composeTopLevel,
  isProductCategoryId,
  isSelfPricedProduct,
  productCategoryOf,
  productsForFuel,
  productsInCategory,
  toProductNode,
  toQuotableProduct,
  type CatalogueProductRow,
  type OilQuote,
} from "@/lib/catalogue/products";
import { engineOilForVehicle } from "./engine-oil";
import { vehicleFuelFamily } from "./fuel";
import { isHaynesProConfigured } from "./client";
import { excludedRepairNodeIdsForVehicle, NO_EXCLUSIONS, type RepairExclusionSet } from "./exclusions";
import { genartExtra, genartIdsOf } from "./genarts";
import { isCatalogueOutage, readHaynesProHealth } from "./health";
import {
  combineRepairTimes,
  getRepairNodesByIds,
  getRepairtimeSubnodes,
  getRepairtimeTypeId,
} from "./tree";
import type { HpVehicleRef } from "./tree";
import { getReferenceVehicle } from "./reference-vehicle";
import { resolveVehicle } from "./vehicle";
import {
  affinityFor,
  haystackOf,
  matchRank,
  parseSearchQuery,
  requiredTermCount,
  type SearchQuery,
} from "./search-terms";
import { groupVocabulary } from "./search-vocabulary";
import type { HpRepairtimeNode } from "./types";

/** The node id HaynesPro uses for the top level of the repair-times tree. */
export const ROOT_NODE_ID = "root";

export interface CatalogueVehicle {
  /** HaynesPro's full type name — "VOLKSWAGEN Golf IV (1J) 1.4". */
  description: string;
  /** Included so a client can show a rate without a second round trip. */
  hourlyRatePence: number;
  /**
   * The vehicle's make as DVLA holds it, uppercased — "FORD".
   *
   * ADDITIVE AND OPTIONAL ON PURPOSE (same reasoning as `CatalogueFailure.retryable`):
   * a phone running an older build ignores a field it has never heard of. It is
   * here so a client offering "that's not my car" can seed the make picker
   * without a second round trip to DVLA — the manual-correction guard requires
   * the chosen vehicle to be of this make.
   */
  make?: string | null;
  /**
   * ADDITIVE (2026-12-14). True when HaynesPro has no repair times for this
   * exact vehicle, so repairs and services on it can't be priced online. The
   * catalogue is still listed — taken from the admin's reference vehicle,
   * since a node id is the same job on every car — with those rows flagged
   * `needsQuote` and carrying no price. A product with a set price and nothing
   * priced for the car (diagnostics, inspections, regas, DPF) keeps its price
   * and books as normal. Absent otherwise. A client can use it to say "we'll
   * price repairs on your car by hand" instead of "prices below".
   */
  quoteOnly?: true;
}

export interface CatalogueNode {
  /**
   * A HaynesPro node id, or — since Task 26 — "g:<uuid>" for a category the
   * admin created (drill in with it like any group) or "b:<uuid>" for one
   * bookable option of a combined repair (quote and book it like any repair).
   */
  id: string;
  description: string;
  /** `group` drills further in; `repair` is bookable and priced. */
  kind: "group" | "repair";
  /** Repairs only: exact OEM book time, floored at 1h. */
  billedHours: number | null;
  /** Repairs only: billedHours × the hourly rate. */
  pricePence: number | null;
  /**
   * Combined repairs (Task 26). ADDITIVE AND OPTIONAL: a bookable option of a
   * combined repair is a plain `repair` to any client that doesn't know these
   * fields; a client that does can group a bundle's options under one heading
   * ("Brake pads & discs" → Front / Rear). `optionLabel` is null when the
   * bundle has a single option.
   */
  bundleId?: string;
  bundleName?: string;
  optionLabel?: string | null;
  /** ADDITIVE: true for a category the admin created. */
  custom?: true;
  /**
   * Fixed-price products (Task 31). ADDITIVE AND OPTIONAL: a product is a
   * plain bookable `repair` to any client that doesn't know these fields.
   * `productCategory` is set on the three category nodes at the top of the
   * catalogue ("c:diagnostics" …) AND on each product under them; `summary`
   * is the one-liner under a name; `fixedPrice` is true when the price is a
   * set figure rather than hours × rate; `durationHours` is how long the
   * visit is blocked out for; `oil` is the engine-oil line included in
   * `pricePence` on a servicing product, null when there is none.
   */
  productId?: string;
  productCategory?: "diagnostics" | "servicing" | "inspection";
  summary?: string | null;
  fixedPrice?: true;
  durationHours?: number;
  oil?: {
    litres: number;
    pencePerLitre: number;
    pence: number;
    source: "haynespro" | "default";
    label: string | null;
  } | null;
  /**
   * TecDoc GenArt product-group ids the repair consumes (Task 40) — the key a
   * parts supplier prices by (82 brake discs, 402 brake pads …). Straight from
   * HaynesPro's node, only on `repair` nodes that have any. ADDITIVE AND
   * OPTIONAL: nothing renders it yet; it exists so the parts spike can measure
   * how much of the catalogue a supplier could price without a mapping table.
   */
  genartIds?: number[];
  /**
   * What this row's supplier parts cost on THIS car, and labour + parts
   * together — what the customer pays if they book this job on its own
   * (Task 63). `totalPence` is `pricePence + partsPence` and is exactly the
   * `breakdown.totalPence` a one-item quote for this id produces, so the
   * browse figure and the price step agree.
   *
   * ADDITIVE AND OPTIONAL, and only present when the parts were actually
   * priced. They are ABSENT — not zero — when a part group the job needs has
   * no price we can use right now (see PARTS_UNAVAILABLE_MESSAGE): showing
   * labour as if it were the whole price would understate what the customer
   * pays, so the client falls back to "+ parts" instead. `partsPence` is 0
   * for a job whose part groups are all switched off, where labour genuinely
   * is the whole price.
   *
   * Only filled when the caller asks for it (`priceParts`) — pricing a whole
   * level costs one supplier lookup per part group on it.
   */
  partsPence?: number;
  totalPence?: number;
  /**
   * ADDITIVE (Task 72). True when `partsPence` includes a part no supplier
   * priced for this car, estimated from other cars of the same model instead. Only present
   * alongside `partsPence`. Say so beside the price.
   */
  partsEstimated?: boolean;
  /**
   * ADDITIVE (2026-11-17). True when NAPA gave no usable price for a part
   * this job needs on this car (not listed, or no answer), so it's priced by
   * hand: offer "Ask us for a quote" instead of booking (a quote for it would
   * refuse with `needsQuote`). Never alongside `totalPence`. Absent when the
   * level's pricing ran out of time, which still reads "+ parts".
   */
  needsQuote?: true;
}

/**
 * A request that ran correctly but has a negative answer. It is NOT an error —
 * the mobile routes return these with HTTP 200 and the app renders `message`
 * to the customer verbatim, so the copy is product copy.
 *
 * `code` is the contract the app branches on; adding a code is a breaking
 * change for old builds unless they treat unknown codes as `unknown`.
 */
export type CatalogueFailure = {
  ok: false;
  code: "vehicle_not_matched" | "no_repair_data";
  message: string;
  /**
   * True when the cause is an outage on OUR side (HaynesPro is unconfigured or
   * refusing our credentials) rather than anything about this registration —
   * the same reg will work once the integration is back.
   *
   * ADDITIVE AND OPTIONAL ON PURPOSE. `code` is the contract old app builds
   * branch on, so a new code would break them (see the note above); an unknown
   * extra field is ignored by any build that doesn't know it. Only `message`
   * changes for existing clients, and that is already shown verbatim.
   */
  retryable?: true;
};

export type CatalogueLevel =
  | { ok: true; vehicle: CatalogueVehicle; nodes: CatalogueNode[] }
  | CatalogueFailure;

export type CatalogueSearch =
  | {
      ok: true;
      vehicle: CatalogueVehicle;
      hits: CatalogueNode[];
      /** True when the walk stopped early — see SEARCH_MAX_EXPANSIONS. */
      truncated: boolean;
    }
  | CatalogueFailure;

const NOT_MATCHED: CatalogueFailure = {
  ok: false,
  code: "vehicle_not_matched",
  message:
    "We couldn't match your registration to our repair database, so we can't " +
    "price repairs for this vehicle online yet. Please get in touch and we'll " +
    "sort it for you.",
};

// The catalogue is down on our side. Deliberately reuses the `vehicle_not_matched`
// code rather than introducing a new one, because a phone running last month's
// build branches on that field and has never heard of any other value. What it
// does change is the sentence the customer reads: telling someone we couldn't
// match their registration, when in fact our supplier licence has lapsed, blames
// them for our problem and invites them to retype a perfectly good reg.
const CATALOGUE_UNAVAILABLE: CatalogueFailure = {
  ok: false,
  code: "vehicle_not_matched",
  retryable: true,
  message:
    "We can't price repairs online at the moment. That's a problem on our " +
    "side, not with your registration. Please get in touch and we'll sort it " +
    "for you, or try again a little later.",
};

const NO_REPAIR_DATA: CatalogueFailure = {
  ok: false,
  code: "no_repair_data",
  message:
    "There's no repair-time data for this exact vehicle yet. Please get in " +
    "touch and we'll sort it for you.",
};

// ---------------------------------------------------------------------------
// Shared context: the vehicle, its rate, and what the admin has hidden.
// ---------------------------------------------------------------------------

interface CatalogueContext extends HpVehicleRef {
  repairtimeTypeId: number;
  /**
   * The vehicle has no repair times of its own: `carTypeId` and
   * `repairtimeTypeId` are the REFERENCE vehicle's, used only to list the
   * jobs, and every bookable row goes out as a quote request (`asQuoteOnly`).
   */
  quoteOnly: boolean;
  vehicle: CatalogueVehicle;
  /** Hides for this model — hidden, and never walked into. Ask with id and HaynesPro's name. */
  excluded: RepairExclusionSet;
  /** The admin's layer over the tree (Task 26): names, moves, categories, combined repairs. */
  overlay: CatalogueOverlay;
  /** Hours for several jobs together — added up, or HaynesPro-combined when the admin opted in. */
  combineHours: (nodeIds: string[], nodeHours: ReadonlyMap<string, number>) => Promise<number | null>;
  /** Fixed-price products (Task 31) — every row; filtered per category when listed. */
  products: CatalogueProductRow[];
  /** The engine-oil line for this vehicle, fetched once and only when a servicing product needs it. */
  oilFor: () => Promise<OilQuote | null>;
}

/**
 * The HaynesPro nodes a level's listing won't supply (moved-in leaves, the
 * jobs inside combined repairs), by id: their book time on this vehicle, and
 * the nodes themselves — the part groups a job uses live on the node, so
 * pricing its parts needs more than the hours. One batched call; ids the
 * vehicle doesn't have simply don't come back.
 */
async function fetchNodes(
  vehicle: HpVehicleRef,
  nodeIds: string[],
): Promise<{ hours: Map<string, number>; raw: Map<string, HpRepairtimeNode> }> {
  const hours = new Map<string, number>();
  const raw = new Map<string, HpRepairtimeNode>();
  if (nodeIds.length === 0) return { hours, raw };
  const nodes = await getRepairNodesByIds(vehicle, nodeIds);
  for (const n of nodes) {
    if (n.id == null) continue;
    raw.set(n.id, n);
    if (typeof n.value === "number" && n.value > 0) hours.set(n.id, n.value / 100);
  }
  return { hours, raw };
}

/** `{ genartIds }` for a set of jobs, in the order first seen, or nothing. */
function genartExtraFor(
  nodeIds: readonly string[],
  byNode: ReadonlyMap<string, number[]>,
): { genartIds?: number[] } {
  const out: number[] = [];
  for (const id of nodeIds) for (const g of byNode.get(id) ?? []) if (!out.includes(g)) out.push(g);
  return out.length ? { genartIds: out } : {};
}

/** Part-group ids per node, for the nodes composeLevel and the search only know by id. */
function genartIdsByNode(nodes: ReadonlyMap<string, HpRepairtimeNode>): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const [id, node] of nodes) {
    const ids = genartIdsOf(node);
    if (ids) out.set(id, ids);
  }
  return out;
}

async function loadContext(
  reg: string,
  db: SupabaseClient,
): Promise<{ ok: true; context: CatalogueContext } | CatalogueFailure> {
  const resolved = await resolveVehicle(reg, db);
  if (!resolved) {
    // Nothing came back. That is either "we don't know this car" or "HaynesPro
    // isn't answering us" — indistinguishable here, so ask the recorded health
    // state which it was. Only checked on the failure path, so the normal path
    // costs nothing.
    if (!isHaynesProConfigured()) return CATALOGUE_UNAVAILABLE;
    const health = await readHaynesProHealth(db);
    if (isCatalogueOutage(health)) return CATALOGUE_UNAVAILABLE;
    return NOT_MATCHED;
  }
  // No repair times for this exact vehicle (a 2024 Movano, say). Rather than a
  // dead end, list the catalogue from the reference vehicle and make every job
  // a quote request (Brad, 2026-12-14: "they all list but they say get a
  // quote"). The reference's times and part groups never reach the customer —
  // asQuoteOnly strips them — they only decide which jobs exist.
  let listing: HpVehicleRef | null =
    resolved.repairtimeTypeId != null
      ? { carTypeId: resolved.carTypeId, repairtimeTypeId: resolved.repairtimeTypeId }
      : null;
  const quoteOnly = listing == null;
  if (!listing) {
    const reference = await getReferenceVehicle(db);
    const referenceTimes = await getRepairtimeTypeId(reference.carTypeId);
    if (referenceTimes == null) return NO_REPAIR_DATA;
    listing = { carTypeId: reference.carTypeId, repairtimeTypeId: referenceTimes };
  }

  const [hourlyRatePence, excluded, overlay, combineMode, products, fuel] = await Promise.all([
    getHourlyRatePence(db),
    excludedRepairNodeIdsForVehicle(resolved.hpModelLabel, db),
    loadCatalogueOverlay(db),
    getRepairCombineMode(db),
    loadCatalogueProducts(db),
    vehicleFuelFamily(resolved.carTypeId, reg),
  ]);
  const { carTypeId, repairtimeTypeId } = listing;

  // Priced lazily and once: only a servicing product asks, and a level with
  // none never pays for the capacities read.
  let oilPromise: Promise<OilQuote | null> | null = null;
  const oilFor = () => {
    // The real car's oil, never the reference's (and unused when quoteOnly).
    if (!oilPromise) oilPromise = engineOilForVehicle(resolved.carTypeId, db).catch(() => null);
    return oilPromise;
  };

  // The same arithmetic quoteRepairs uses for several jobs, so a combined
  // repair's browse price and its quote agree.
  const combineHours = async (
    nodeIds: string[],
    nodeHours: ReadonlyMap<string, number>,
  ): Promise<number | null> => {
    if (nodeIds.length > 1 && combineMode === "haynespro") {
      const combined = await combineRepairTimes({ carTypeId, repairtimeTypeId }, nodeIds, hourlyRatePence);
      if (combined) return combined.totalRepairTime / 100;
    }
    let total = 0;
    for (const id of nodeIds) {
      const h = nodeHours.get(id);
      if (h == null) return null;
      total += h;
    }
    return Math.round(total * 100) / 100;
  };

  return {
    ok: true,
    context: {
      carTypeId,
      repairtimeTypeId,
      quoteOnly,
      vehicle: {
        description: resolved.description ?? "vehicle",
        hourlyRatePence,
        make: resolved.hpMake,
        ...(quoteOnly ? { quoteOnly: true as const } : {}),
      },
      excluded,
      overlay,
      combineHours,
      // Only what this car's fuel is offered (Task 74): a diesel never sees
      // the petrol major service, and only a diesel sees the DPF clean.
      products: productsForFuel(products, fuel),
      oilFor,
    },
  };
}

/**
 * One product category's level (Task 31): its active products priced for
 * this vehicle. The oil line is fetched only when a product includes it.
 */
async function composeProductLevel(context: CatalogueContext, levelId: string): Promise<CatalogueNode[]> {
  const category = productCategoryOf(levelId);
  if (!category) return [];
  const rows = productsInCategory(context.products, category);
  const products = rows.map(toQuotableProduct);
  const oil = products.some((p) => p.includesEngineOil) ? await context.oilFor() : null;
  return products
    .map((p) => toProductNode(p, context.vehicle.hourlyRatePence, oil))
    .filter((n): n is CatalogueNode => n != null);
}

/**
 * Compose one level: HaynesPro's nodes plus the admin's overlay. Times for
 * moved-in leaves and bundle jobs are fetched in one batch, and combined
 * repairs are priced up front so composeLevel can stay synchronous.
 */
async function composeLevelFor(
  context: CatalogueContext,
  levelId: string,
  raw: HpRepairtimeNode[],
): Promise<{ nodes: CatalogueNode[]; rawById: Map<string, HpRepairtimeNode> }> {
  const extraIds = extraNodeIdsFor(levelId, context.overlay);
  const extra = await fetchNodes(context, extraIds);
  const nodeHours = extra.hours;

  // Every HaynesPro job this level can book, by id: the level's own leaves and
  // the ones fetched for moved-in leaves and combined repairs. Pricing a row's
  // parts reads the part groups off these.
  const rawById = new Map(extra.raw);
  for (const node of raw) if (node.id != null) rawById.set(node.id, node);

  // The part groups of the jobs composeLevel only knows by id. A row that
  // carries none reads as a job needing no parts, so a moved-in leaf or a
  // combined repair without these would show labour as if it were the total.
  const nodeGenarts = genartIdsByNode(extra.raw);

  const combined = new Map<string, number | null>();
  for (const { bundle, options } of bundlesAt(levelId, context.overlay)) {
    if (!bundle.is_active) continue;
    for (const option of options) {
      combined.set(option.id, await context.combineHours(option.node_ids, nodeHours));
    }
  }
  // composeLevel calls this per option with that option's ids; look the
  // pre-computed answer up by id set.
  const key = (ids: string[]) => [...ids].sort().join(",");
  const byIds = new Map<string, number | null>();
  for (const { options } of bundlesAt(levelId, context.overlay)) {
    for (const option of options) byIds.set(key(option.node_ids), combined.get(option.id) ?? null);
  }

  const nodes = composeLevel({
    levelId,
    raw,
    overlay: context.overlay,
    excluded: context.excluded,
    hourlyRatePence: context.vehicle.hourlyRatePence,
    nodeHours,
    nodeGenarts,
    combineHours: (ids) => byIds.get(key(ids)) ?? null,
  });
  return { nodes, rawById };
}

/**
 * Fill in `partsPence` / `totalPence` on a level's bookable rows (Task 63).
 * Returns the same nodes when nothing could be priced, so a supplier that is
 * down or unconfigured leaves the level exactly as it was.
 */
async function withLevelParts(
  context: CatalogueContext,
  nodes: CatalogueNode[],
  rawById: ReadonlyMap<string, HpRepairtimeNode>,
  reg: string,
  db: SupabaseClient,
): Promise<CatalogueNode[]> {
  const [repairs, products] = await Promise.all([
    repairRowParts(context, nodes, rawById, reg, db),
    productRowParts(context, nodes, reg, db),
  ]);
  const parts: LevelParts = {
    totals: new Map([...repairs.totals, ...products.totals]),
    estimated: new Set([...repairs.estimated, ...products.estimated]),
    needsQuote: new Set([...repairs.needsQuote, ...products.needsQuote]),
    notFitted: new Set([...repairs.notFitted, ...products.notFitted]),
  };
  if (parts.totals.size === 0 && parts.needsQuote.size === 0 && parts.notFitted.size === 0) return nodes;

  // A repair for a part this car doesn't have (rear discs on rear drums) isn't listed.
  return nodes.filter((node) => !parts.notFitted.has(node.id)).map((node) => {
    if (parts.needsQuote.has(node.id)) return { ...node, needsQuote: true as const };
    const partsPence = parts.totals.get(node.id);
    if (partsPence == null || node.pricePence == null) return node;
    return {
      ...node,
      partsPence,
      totalPence: node.pricePence + partsPence,
      ...(parts.estimated.has(node.id) ? { partsEstimated: true } : {}),
    };
  });
}

const NO_PARTS: LevelParts = { totals: new Map(), estimated: new Set(), needsQuote: new Set(), notFitted: new Set() };

/** The parts of the HaynesPro-backed rows: jobs and combined repairs. */
async function repairRowParts(
  context: CatalogueContext,
  nodes: readonly CatalogueNode[],
  rawById: ReadonlyMap<string, HpRepairtimeNode>,
  reg: string,
  db: SupabaseClient,
): Promise<LevelParts> {
  const rowIds = nodes
    .filter((n) => n.kind === "repair" && !n.productId && n.pricePence != null)
    .map((n) => n.id);
  if (rowIds.length === 0) return NO_PARTS;

  // What each chosen id stands for — a job, or the several a combined repair
  // books together. The same expansion the quote uses.
  const items = expandCatalogueItems(rowIds, context.overlay);
  if (!items) return NO_PARTS;

  const rows: PartsRow[] = [];
  for (const item of items) {
    const jobs = item.nodeIds.map((id) => rawById.get(id)).filter((n): n is HpRepairtimeNode => n != null);
    if (jobs.length === item.nodeIds.length) rows.push({ rowId: item.id, nodes: jobs });
  }
  return priceLevelParts({ db, reg, carTypeId: context.carTypeId, rows });
}

/**
 * The NAPA parts of the product rows that buy some (Task 83: a service's
 * filters and plugs). A product without any already shows its whole price:
 * its own, plus any engine oil.
 */
async function productRowParts(
  context: CatalogueContext,
  nodes: readonly CatalogueNode[],
  reg: string,
  db: SupabaseClient,
): Promise<LevelParts> {
  const listed = new Set(nodes.filter((n) => n.productId && n.pricePence != null).map((n) => n.id));
  if (listed.size === 0) return NO_PARTS;
  const rows = context.products
    .map(toQuotableProduct)
    .filter((p) => listed.has(p.id) && p.partTypes.length > 0);
  if (rows.length === 0) return NO_PARTS;
  return priceProductParts({ db, reg, carTypeId: context.carTypeId, rows });
}

/**
 * A HaynesPro node as the customer sees it, or null when it isn't presentable:
 * no id, or a leaf with no book time. An untimed leaf cannot be priced, so it
 * cannot be booked — showing it would be a dead end in both clients.
 */
export function toCatalogueNode(
  node: HpRepairtimeNode,
  hourlyRatePence: number,
): CatalogueNode | null {
  if (node.id == null) return null;
  const description = node.description?.trim() || node.id;

  if (node.hasSubnodes) {
    return { id: node.id, description, kind: "group", billedHours: null, pricePence: null };
  }

  const billed = billableHours(typeof node.value === "number" ? node.value / 100 : null);
  if (billed == null) return null;

  return {
    id: node.id,
    description,
    kind: "repair",
    billedHours: billed,
    // The same arithmetic quoteRepair uses, so the browse price and the quote
    // agree. quoteRepair remains the authority — it re-derives at booking time.
    pricePence: Math.round(billed * hourlyRatePence),
    ...genartExtra(node),
  };
}

// ---------------------------------------------------------------------------
// Browse one level.
// ---------------------------------------------------------------------------

/**
 * One level of the catalogue for `reg`. Pass a group's id to drill in. Omit
 * it (or pass "") for the TOP of the catalogue — since Task 31 that is
 * "Repairs" (HaynesPro's root, id "root") beside the product categories
 * (Diagnostics, Servicing, Pre-purchase inspection); pass "root" for
 * HaynesPro's top-level groups exactly as before.
 *
 * `priceParts` (Task 63) also prices each bookable row's supplier parts, so a
 * row can show what the job actually costs rather than "£60 + parts". It is
 * opt-in because it costs a supplier lookup per part group on the level the
 * first time a registration is priced — see lib/catalogue/level-parts.ts.
 */
export async function getRepairCatalogueLevel(
  reg: string,
  nodeId: string | null | undefined,
  db: SupabaseClient,
  options: { priceParts?: boolean } = {},
): Promise<CatalogueLevel> {
  const loaded = await loadContext(reg, db);
  if (!loaded.ok) return loaded;
  const { context } = loaded;
  // Nothing on a quote-only vehicle is priced, so its parts aren't either.
  if (context.quoteOnly) options = { ...options, priceParts: false };

  const requested = nodeId?.trim() ?? "";
  const level = requested || ROOT_NODE_ID;
  // A category the admin created, or a product category, has no HaynesPro
  // node behind it: its contents are entirely ours.
  const raw =
    isCustomGroupId(level) || isProductCategoryId(level)
      ? []
      : await getRepairtimeSubnodes(context,level);

  // getRepairtimeSubnodes swallows upstream failures as []. At the root that is
  // indistinguishable from "HaynesPro is down", and every vehicle with a
  // repair-time type has root groups — so an empty root is reported as missing
  // data rather than as an empty but working catalogue. Inside a group, empty
  // is a legitimate answer and stays one. The top of the catalogue asks for
  // the root too (a memo hit one click later) so the outage still shows at the
  // entry screen rather than one level down.
  if (level === ROOT_NODE_ID && raw.length === 0) return NO_REPAIR_DATA;

  // The top: Repairs + the product categories that have something in them.
  if (!requested) {
    return { ok: true, vehicle: context.vehicle, nodes: composeTopLevel(context.products) };
  }

  if (isProductCategoryId(level)) {
    // A product's price is its whole price, unless it buys NAPA parts (Task 83).
    const nodes = await composeProductLevel(context, level);
    const priced = options.priceParts ? await withLevelParts(context, nodes, new Map(), reg, db) : nodes;
    return { ok: true, vehicle: context.vehicle, nodes: quoteOnlyIf(context, priced) };
  }

  const { nodes, rawById } = await composeLevelFor(context, level, raw);
  const priced = options.priceParts ? await withLevelParts(context, nodes, rawById, reg, db) : nodes;
  return {
    ok: true,
    vehicle: context.vehicle,
    nodes: quoteOnlyIf(
      context,
      await withoutEmptyCategories(context, priced, reg, db, options.priceParts === true),
    ),
  };
}

/**
 * Every bookable row as a quote request, with nothing priced (2026-12-14).
 * For a vehicle HaynesPro has no repair times for: the rows were composed on
 * the reference vehicle, so their hours, prices and part groups are another
 * car's and must not be shown. A product priced by hours, oil or parts goes
 * the same way. The ids in `bookable` — products whose price is entirely
 * their own (`isSelfPricedProduct`) — pass through priced, because the quote
 * path books those without repair times. Groups pass through untouched.
 * Pure — unit-tested.
 */
export function asQuoteOnly(
  nodes: readonly CatalogueNode[],
  bookable: ReadonlySet<string> = new Set(),
): CatalogueNode[] {
  return nodes.map((node) => {
    if (node.kind !== "repair" || bookable.has(node.id)) return node;
    // What survives is what names and places the row; nothing that prices it.
    const kept: CatalogueNode = {
      id: node.id,
      description: node.description,
      kind: node.kind,
      billedHours: null,
      pricePence: null,
      needsQuote: true,
    };
    if (node.bundleId !== undefined) kept.bundleId = node.bundleId;
    if (node.bundleName !== undefined) kept.bundleName = node.bundleName;
    if (node.optionLabel !== undefined) kept.optionLabel = node.optionLabel;
    if (node.custom) kept.custom = node.custom;
    if (node.productId !== undefined) kept.productId = node.productId;
    if (node.productCategory !== undefined) kept.productCategory = node.productCategory;
    if (node.summary !== undefined) kept.summary = node.summary;
    return kept;
  });
}

function quoteOnlyIf(context: CatalogueContext, nodes: CatalogueNode[]): CatalogueNode[] {
  return context.quoteOnly ? asQuoteOnly(nodes, selfPricedIds(context)) : nodes;
}

/** The product ids on this vehicle that book at their own price, quote-only or not. */
function selfPricedIds(context: CatalogueContext): Set<string> {
  return new Set(context.products.map(toQuotableProduct).filter(isSelfPricedProduct).map((p) => p.id));
}

/** How deep a category inside a category is followed when checking it has something. */
const CATEGORY_DEPTH = 4;

/**
 * Whether one of our categories has anything for this car (Brad, 2026-11-18:
 * "if a created group by us returns nothing for a vehicle it shouldn't show
 * in the list"). The category's own level is composed as the customer would
 * open it: jobs this car has a time for, not hidden, and (with parts priced)
 * not for a part the car doesn't have (Task 81, a "Rear Pads and Discs" on a
 * car with rear drums). A HaynesPro group inside counts as something; a
 * category inside is checked the same way.
 */
async function categoryHasContent(
  context: CatalogueContext,
  groupId: string,
  reg: string,
  db: SupabaseClient,
  priceParts: boolean,
  depth = 0,
): Promise<boolean> {
  if (depth >= CATEGORY_DEPTH) return true;
  const { nodes, rawById } = await composeLevelFor(context, groupId, []);
  const shown = priceParts ? await withLevelParts(context, nodes, rawById, reg, db) : nodes;
  for (const node of shown) {
    if (node.kind !== "group" || !node.custom) return true;
  }
  for (const node of shown) {
    if (await categoryHasContent(context, node.id, reg, db, priceParts, depth + 1)) return true;
  }
  return false;
}

/** A level without the categories of ours that have nothing for this car. */
async function withoutEmptyCategories(
  context: CatalogueContext,
  nodes: CatalogueNode[],
  reg: string,
  db: SupabaseClient,
  priceParts: boolean,
): Promise<CatalogueNode[]> {
  const categories = nodes.filter((node) => node.kind === "group" && node.custom);
  if (categories.length === 0) return nodes;
  const hasContent = await Promise.all(
    categories.map((node) => categoryHasContent(context, node.id, reg, db, priceParts).catch(() => true)),
  );
  const empty = new Set(categories.filter((_, i) => !hasContent[i]).map((node) => node.id));
  return empty.size === 0 ? nodes : nodes.filter((node) => !empty.has(node.id));
}

// ---------------------------------------------------------------------------
// Search.
// ---------------------------------------------------------------------------

/**
 * HaynesPro has no keyword search over repair times, so we walk the tree.
 *
 * The walk is capped because every uncached expansion is a metered upstream
 * call, and it is **best-first, not breadth-first**. That is not a refinement,
 * it's the difference between working and not: the tree has ~43 groups at the
 * root and the priced repairs sit two levels below them, so a breadth-first
 * walk spends its whole budget on the root's children and returns nothing.
 * Verified — a 40-expansion breadth-first walk for "brake pads" found zero
 * hits on a live T-Roc.
 *
 * Task 74: what steers it is the group's VOCABULARY — every word used beneath
 * it on four reference cars (lib/haynespro/search-vocabulary.json) — not its
 * name. Names alone failed in practice: "Renew the front brake pads" sits under
 * "Brake pad" under "Brakes (Mechanical)", so "pads" scored nothing anywhere and
 * the budget ran out before reaching the brakes. Group ids are one taxonomy on
 * every vehicle, so the reference cars' words hold for all of them. A group the
 * vocabulary doesn't know falls back to its own name.
 *
 * Groups whose vocabulary lacks any of the query's terms are not opened while
 * there are hits: on the reference cars they hold nothing that matches (a job
 * must carry every term, so its group's words must), and opening them
 * costs a metered call each. If nothing at all is found, the walk carries on
 * into them as it always did, in case this car has a job the reference cars
 * lack.
 *
 * `truncated` means a group that could still hold a match was left unopened.
 * Both clients MUST surface it: "closest matches", never "all matches".
 *
 * Expansions run in bounded-concurrency batches so the wall clock stays inside
 * a serverless request even on a cold memo.
 */
const SEARCH_MAX_EXPANSIONS = 40;
const SEARCH_MAX_HITS = 50;
const SEARCH_CONCURRENCY = 8;

export { MIN_SEARCH_QUERY_LENGTH } from "./search-query";

/** A group waiting to be expanded, with what earned it its place in the queue. */
interface PendingGroup {
  id: string;
  depth: number;
  /** How many query terms the group's vocabulary (or, unknown, its name) contains. */
  affinity: number;
  /** How many the group's own name contains — the tie-break. */
  nameAffinity: number;
  /**
   * False when the vocabulary knows the group and it lacks one of the terms a
   * job must match: no job beneath it can match.
   */
  promising: boolean;
  /** Discovery order, for a stable tie-break. */
  seq: number;
}

/**
 * `priceParts` (2026-11-18): price each bookable hit's parts as a browsed
 * level does (withLevelParts), so a search for "pads" shows what the job
 * costs, not "£100 + parts". Opt-in, like the level's.
 */
export async function searchRepairCatalogue(
  reg: string,
  query: string,
  db: SupabaseClient,
  options: { priceParts?: boolean } = {},
): Promise<CatalogueSearch> {
  const loaded = await loadContext(reg, db);
  if (!loaded.ok) return loaded;
  const rawById = new Map<string, HpRepairtimeNode>();
  const result = await runSearch(loaded.context, query, { bundles: true, rawById });
  if (!result.ok) return result;
  if (loaded.context.quoteOnly) {
    return { ...result, hits: asQuoteOnly(result.hits, selfPricedIds(loaded.context)) };
  }
  if (!options.priceParts) return result;
  return { ...result, hits: await withLevelParts(loaded.context, result.hits, rawById, reg, db) };
}

/**
 * The same walk for the admin, on a car type rather than a reg (Task 26: the
 * job search on a combined repair's card). Nothing is hidden here — the admin
 * is choosing jobs, not booking them — and combined repairs are left out,
 * because they are what's being built.
 */
export async function searchJobsForCarType(
  carTypeId: number,
  query: string,
  db: SupabaseClient,
): Promise<CatalogueSearch> {
  const repairtimeTypeId = await getRepairtimeTypeId(carTypeId);
  if (repairtimeTypeId == null) return NO_REPAIR_DATA;
  const [hourlyRatePence, overlay] = await Promise.all([
    getHourlyRatePence(db),
    loadCatalogueOverlay(db),
  ]);
  const context: CatalogueContext = {
    carTypeId,
    repairtimeTypeId,
    quoteOnly: false,
    vehicle: { description: `car type ${carTypeId}`, hourlyRatePence },
    excluded: NO_EXCLUSIONS,
    overlay,
    combineHours: async () => null,
    products: [],
    oilFor: async () => null,
  };
  return runSearch(context, query, { bundles: false });
}

/**
 * Products whose name or summary matches the query (Task 31), priced for
 * this vehicle. Like combined repairs, they aren't in HaynesPro's tree, so
 * the walk can't find them.
 */
async function productSearchHits(context: CatalogueContext, query: SearchQuery): Promise<CatalogueNode[]> {
  const matching = context.products
    .filter((row) => row.is_active)
    .filter(
      (row) =>
        matchRank(row.name, query) != null ||
        (row.summary != null && matchRank(row.summary, query) != null),
    );
  if (matching.length === 0) return [];
  const products = matching.map(toQuotableProduct);
  const oil = products.some((p) => p.includesEngineOil) ? await context.oilFor() : null;
  return products
    .map((p) => toProductNode(p, context.vehicle.hourlyRatePence, oil))
    .filter((n): n is CatalogueNode => n != null);
}

async function runSearch(
  context: CatalogueContext,
  query: string,
  options: {
    bundles: boolean;
    /** Filled with every HaynesPro job the hits book, for pricing their parts. */
    rawById?: Map<string, HpRepairtimeNode>;
  },
): Promise<CatalogueSearch> {
  const parsed = parseSearchQuery(query);
  if (parsed.terms.length === 0) {
    return { ok: true, vehicle: context.vehicle, hits: [], truncated: false };
  }

  const hits: Array<{ node: CatalogueNode; rank: number; order: number }> = [];
  const seen = new Set<string>();
  // Guards against spending an expansion twice on a group that HaynesPro lists
  // under more than one parent.
  const queued = new Set<string>([ROOT_NODE_ID]);
  const queue: PendingGroup[] = [
    { id: ROOT_NODE_ID, depth: 0, affinity: 0, nameAffinity: 0, promising: true, seq: 0 },
  ];
  let expansions = 0;
  let seq = 1;
  const required = requiredTermCount(parsed);

  // Combined repairs (Task 26) aren't in HaynesPro's tree, so the walk can't
  // find them. Match them by name up front — cheap, and exactly what someone
  // typing "pads discs" is after.
  if (options.bundles) {
    const [bundleHits, productHits] = await Promise.all([
      bundleSearchHits(context, parsed, options.rawById),
      productSearchHits(context, parsed),
    ]);
    for (const node of [...productHits, ...bundleHits]) {
      seen.add(`${node.kind}:${node.description.toLowerCase()}`);
      hits.push({ node, rank: matchRank(node.description, parsed) ?? 3, order: seq++ });
    }
  }

  while (queue.length > 0 && expansions < SEARCH_MAX_EXPANSIONS) {
    // Most promising first: vocabulary affinity, then name, then shallowest,
    // then discovery order. Re-sorted each round because a round can discover
    // a better branch than anything already waiting.
    queue.sort(
      (a, b) =>
        Number(b.promising) - Number(a.promising) ||
        b.affinity - a.affinity ||
        b.nameAffinity - a.nameAffinity ||
        a.depth - b.depth ||
        a.seq - b.seq,
    );
    // Open only groups that can hold a match; once none are left, stop if
    // anything was found, else fall back to opening the rest (see above).
    const promising = queue.filter((p) => p.promising).length;
    if (promising === 0 && hits.length > 0) break;

    const batch = queue.splice(
      0,
      Math.min(SEARCH_CONCURRENCY, SEARCH_MAX_EXPANSIONS - expansions, promising || queue.length),
    );
    expansions += batch.length;

    const levels = await Promise.all(
      batch.map((p) => getRepairtimeSubnodes(context,p.id)),
    );

    for (let i = 0; i < levels.length; i++) {
      const depth = batch[i].depth + 1;

      for (const hpNode of levels[i]) {
        if (hpNode.id == null || context.excluded.has(hpNode.id, hpNode.description)) continue;

        // The admin's name for it, if any (Task 26). A moved node is still
        // found — it exists on the vehicle wherever we list it.
        const custom = overrideFor({ id: hpNode.id, description: hpNode.description }, context.overlay)?.custom_name?.trim();
        const node = toCatalogueNode(
          custom ? { ...hpNode, description: custom } : hpNode,
          context.vehicle.hourlyRatePence,
        );
        // Untimed leaves are dropped, but groups are still queued — an
        // unmatched group name can still contain a matching repair.
        if (node?.kind === "group" && !queued.has(node.id)) {
          queued.add(node.id);
          const vocabulary = groupVocabulary(node.id);
          const nameAffinity = affinityFor(node.description, parsed);
          const affinity = vocabulary
            ? affinityFor([...vocabulary, ...haystackOf(node.description)], parsed)
            : nameAffinity;
          queue.push({
            id: node.id,
            depth,
            affinity,
            nameAffinity,
            promising: vocabulary == null || affinity >= required,
            seq: seq++,
          });
        }
        if (!node) continue;

        const rank = matchRank(node.description, parsed);
        if (rank == null) continue;

        // Dedupe on the NAME, not the id. HaynesPro files the same group under
        // several parents — a T-Roc has four distinct "Clutch" nodes — and four
        // identical rows is not a search result, it's noise. Kind is part of the
        // key so a "Brakes" group and a "Brakes" repair can coexist.
        const key = `${node.kind}:${node.description.toLowerCase()}`;
        if (seen.has(key)) continue;

        seen.add(key);
        hits.push({ node, rank, order: seq++ });
        if (node.kind === "repair") options.rawById?.set(node.id, hpNode);
        if (hits.length >= SEARCH_MAX_HITS) {
          return finish(context, hits, true);
        }
      }
    }
  }

  return finish(context, hits, queue.some((p) => p.promising));
}

/**
 * Combined repairs whose name (or option label) matches the query, priced for
 * this vehicle. Only options every job of which the vehicle has are returned.
 */
async function bundleSearchHits(
  context: CatalogueContext,
  query: SearchQuery,
  rawById?: Map<string, HpRepairtimeNode>,
): Promise<CatalogueNode[]> {
  const candidates: Array<{ bundle: (typeof context.overlay.bundles)[number]; options: ReturnType<typeof bundlesAt>[number]["options"] }> = [];
  for (const bundle of context.overlay.bundles) {
    if (!bundle.is_active) continue;
    const options = context.overlay.optionsByBundle.get(bundle.id) ?? [];
    const matching = options.filter(
      (o) => matchRank(optionDisplayName(bundle, o, options.length), query) != null,
    );
    if (matching.length) candidates.push({ bundle, options: matching });
  }
  if (candidates.length === 0) return [];

  const ids = [...new Set(candidates.flatMap((c) => c.options.flatMap((o) => o.node_ids)))];
  const { hours: nodeHours, raw: rawNodes } = await fetchNodes(context, ids);
  for (const [id, node] of rawNodes) rawById?.set(id, node);
  const nodeGenarts = genartIdsByNode(rawNodes);
  const out: CatalogueNode[] = [];
  for (const { bundle, options } of candidates) {
    const optionCount = (context.overlay.optionsByBundle.get(bundle.id) ?? []).length;
    for (const option of options) {
      if (option.node_ids.length === 0) continue;
      // Hidden jobs still count inside a combined repair, as on a browsed level
      // (lib/catalogue/overlay.ts).
      if (option.node_ids.some((id) => !((nodeHours.get(id) ?? 0) > 0))) continue;
      const raw = await context.combineHours(option.node_ids, nodeHours);
      const billed = billableHours(raw);
      if (billed == null) continue;
      out.push({
        id: bundleOptionId(option.id),
        description: optionDisplayName(bundle, option, optionCount),
        kind: "repair",
        billedHours: billed,
        pricePence: Math.round(billed * context.vehicle.hourlyRatePence),
        bundleId: bundle.id,
        bundleName: bundle.name,
        optionLabel: optionCount > 1 ? option.label : null,
        // The part groups the option's jobs use between them: a search hit must
        // say "+ parts" for the same rows a browsed one does.
        ...genartExtraFor(option.node_ids, nodeGenarts),
      });
    }
  }
  return out;
}

// The matching itself (stems, synonyms, verbs) lives in ./search-terms.
export { affinityFor, matchRank } from "./search-terms";

function finish(
  context: CatalogueContext,
  hits: Array<{ node: CatalogueNode; rank: number; order: number }>,
  truncated: boolean,
): CatalogueSearch {
  // Bookable repairs ahead of ALL groups, not merely at equal rank: someone
  // typing "clutch" wants the priced job, and a group named exactly "Clutch"
  // would otherwise out-rank "Renew the clutch" (whole-name match beats
  // all-tokens-present) and bury every repair beneath a wall of folders.
  // Groups stay on as the browse-instead fallback. Then best match, then
  // discovery order.
  hits.sort(
    (a, b) =>
      Number(a.node.kind === "group") - Number(b.node.kind === "group") ||
      a.rank - b.rank ||
      a.order - b.order,
  );

  return {
    ok: true,
    vehicle: context.vehicle,
    hits: hits.map((h) => h.node),
    truncated,
  };
}
