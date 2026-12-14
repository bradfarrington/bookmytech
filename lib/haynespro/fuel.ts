import { fuelFamilyOf, type FuelFamily } from "@/lib/catalogue/products";
import { getCarTypeNode } from "./tree";

/**
 * The fuel of a HaynesPro car type, as the product catalogue filters by it
 * (Task 74). Memoised with the type node in tree.ts — engine oil reads the same
 * node — so it's normally free. Null when unknown: the vehicle then sees every
 * product, as before fuels existed.
 */
export async function vehicleFuelFamily(carTypeId: number, reg?: string): Promise<FuelFamily | null> {
  try {
    const node = await getCarTypeNode(carTypeId);
    const fuel = fuelFamilyOf(node?.fuelType ?? null);
    if (fuel || !reg) return fuel;
  } catch {
    if (!reg) return null;
  }
  return dvlaFuelFamily(reg);
}

/**
 * The fuel DVLA holds for the reg, when HaynesPro's type node gives none.
 * Seen on a 2024 Movano (2026-12-14): no fuel on the node, so a diesel van
 * was offered the petrol and EV services. DVLA answered at step 1, so this is
 * a cache hit. Imported dynamically: lib/dvla is "server-only".
 */
async function dvlaFuelFamily(reg: string): Promise<FuelFamily | null> {
  try {
    const { lookupVehicleAction } = await import("@/app/actions/lookup-vehicle");
    const result = await lookupVehicleAction(reg);
    return result.ok ? fuelFamilyOf(result.details.fuelType ?? null) : null;
  } catch {
    return null;
  }
}
