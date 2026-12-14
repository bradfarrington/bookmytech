import { describe, expect, it } from "vitest";
import { affinityFor, matchRank, toCatalogueNode } from "./catalogue";
import { parseSearchQuery } from "./search-terms";
import { groupVocabulary } from "./search-vocabulary";
import { extractStatusCode, isAuthFailure } from "./client";
import {
  GLOBAL_SCOPE,
  excludedRepairNodeIdsForLabel,
  variantKey,
  isSameVariantJob,
  exclusionStateForModel,
  isGlobalExclusionRow,
  isNodeVisible,
  loadRepairExclusionRows,
  nodeAvailability,
  normaliseLabel,
} from "./exclusions";
import {
  buildModelCandidates,
  deriveModelLabel,
  pickBestCandidate,
  scoreCandidate,
} from "./vehicle";
import {
  flattenFuelType,
  kwToBhp,
  makesMatch,
  toPickerMake,
  toPickerModel,
  toPickerType,
} from "./vehicle-picker";
import type { HpCarType } from "./types";


/** The ids among the test rows' nodes that a hide set covers, asked without wording (by id). */
function hiddenIds(set: { has(id: string, description: string | null): boolean }): Set<string> {
  return new Set(["1P1", "1M01510000WV0", "1M2", "X", "A", "B", "C", "1F11100000GCJ", "1F11101000WV0"].filter((id) => set.has(id, null)));
}

describe("extractStatusCode", () => {
  it("reads the auth envelope ({statusCode})", () => {
    expect(extractStatusCode({ vrid: "ABC", statusCode: 0 })).toBe(0);
    expect(extractStatusCode({ statusCode: 2 })).toBe(2);
  });

  it("reads a per-item status inside arrays (verified live shape for a bad vrid)", () => {
    const payload = [
      {
        make: null,
        repairtimeTypeId: null,
        status: { statusCode: 5, confirmationLink: "incorrect vrid: DEAD" },
      },
    ];
    expect(extractStatusCode(payload)).toBe(5);
    expect(isAuthFailure(extractStatusCode(payload))).toBe(true);
  });

  it("treats status-0 items and missing statuses as OK", () => {
    expect(extractStatusCode([{ status: { statusCode: 0 } }, { status: null }])).toBeNull();
    expect(extractStatusCode([{ description: "x", value: 70 }])).toBeNull();
    expect(extractStatusCode(null)).toBeNull();
  });
});

describe("scoreCandidate / pickBestCandidate", () => {
  const details = {
    make: "VOLKSWAGEN",
    model: "GOLF",
    engineCapacity: 1390,
    fuelType: "PETROL",
    yearOfManufacture: 1999,
  };

  const golf14: HpCarType = {
    id: 26650,
    fullName: "VOLKSWAGEN Golf IV (1J) 1.4",
    capacity: 1390,
    fuelType: ["PETROL"],
    madeFrom: "1998",
    madeUntil: "2001",
  };
  const golf19tdi: HpCarType = {
    id: 26800,
    fullName: "VOLKSWAGEN Golf IV (1J) 1.9 TDi",
    capacity: 1896,
    fuelType: ["DIESEL"],
    madeFrom: "1998",
    madeUntil: "2003",
  };
  const golf16: HpCarType = {
    id: 26700,
    fullName: "VOLKSWAGEN Golf IV (1J) 1.6",
    capacity: 1595,
    fuelType: ["PETROL"],
    madeFrom: "1998",
    madeUntil: "2003",
  };

  it("rejects wrong engine sizes and wrong fuels outright", () => {
    expect(scoreCandidate(golf19tdi, details)).toBe(-1);
    expect(scoreCandidate(golf16, details)).toBe(-1); // 1595 vs 1390 > 100cc
  });

  it("prefers the exact-capacity, in-production-window candidate", () => {
    expect(pickBestCandidate([golf19tdi, golf16, golf14], details)).toBe(golf14);
  });

  it("out-of-range year loses points but is not disqualifying", () => {
    const outOfRange = { ...golf14, madeFrom: "1998", madeUntil: "1998" };
    expect(scoreCandidate(outOfRange, details)).toBeGreaterThan(0);
    expect(
      scoreCandidate(outOfRange, details) < scoreCandidate(golf14, details),
    ).toBe(true);
  });

  it("returns null when every candidate is rejected", () => {
    expect(pickBestCandidate([golf19tdi], details)).toBeNull();
    expect(pickBestCandidate([], details)).toBeNull();
  });

  it("tolerates missing details (fuel/capacity unknown → no filter applied)", () => {
    expect(
      pickBestCandidate([golf14, golf16], { make: "VOLKSWAGEN", model: "GOLF" }),
    ).toBe(golf14); // tie on 0 → first wins
  });

  // Live Cayenne shapes (2026-07-10): HaynesPro tags hybrids as PETROL with
  // "Hybrid" only in the type name; DVLA says "HYBRID ELECTRIC".
  describe("hybrids and EVs", () => {
    const hybridDetails = {
      make: "PORSCHE",
      model: "CAYENNE",
      engineCapacity: 2995,
      fuelType: "HYBRID ELECTRIC",
      yearOfManufacture: 2023,
    };
    const cayennePetrol: HpCarType = {
      id: 619009373,
      fullName: "PORSCHE Cayenne (9YA) 3.0",
      capacity: 2995,
      fuelType: "PETROL",
      madeFrom: "2018",
      madeUntil: null,
    };
    const cayenneEHybrid: HpCarType = {
      id: 619013069,
      fullName: "PORSCHE Cayenne (9YA) 3.0 E-Hybrid",
      capacity: 2995,
      fuelType: "PETROL",
      madeFrom: "2018",
      madeUntil: null,
    };
    const cayenneDiesel: HpCarType = {
      id: 102001922,
      fullName: "PORSCHE Cayenne (92A) 3.0 Diesel",
      capacity: 2967,
      fuelType: "DIESEL",
      madeFrom: "2011",
      madeUntil: "2013",
    };

    it("a petrol hybrid is NOT disqualified by HaynesPro's PETROL tag", () => {
      expect(scoreCandidate(cayennePetrol, hybridDetails)).toBeGreaterThan(0);
    });

    it("prefers the hybrid-named variant for an electrified vehicle", () => {
      expect(
        pickBestCandidate([cayennePetrol, cayenneEHybrid], hybridDetails),
      ).toBe(cayenneEHybrid);
    });

    it("diesel candidates still disqualify against a petrol hybrid", () => {
      expect(scoreCandidate(cayenneDiesel, hybridDetails)).toBe(-1);
    });

    it("diesel hybrids ('ELECTRIC DIESEL') accept DIESEL candidates", () => {
      expect(
        scoreCandidate(cayenneDiesel, {
          engineCapacity: 2967,
          fuelType: "ELECTRIC DIESEL",
          yearOfManufacture: 2012,
        }),
      ).toBeGreaterThan(0);
    });

    it("pure EVs ('ELECTRICITY') reject combustion candidates", () => {
      expect(
        scoreCandidate(cayennePetrol, { fuelType: "ELECTRICITY" }),
      ).toBe(-1);
    });
  });
});

describe("deriveModelLabel", () => {
  it("strips the type-name suffix off the full name", () => {
    expect(deriveModelLabel("VOLKSWAGEN Golf IV (1J) 1.4", "1.4")).toBe(
      "VOLKSWAGEN Golf IV (1J)",
    );
    expect(deriveModelLabel("AUDI Q3 (8U) 1.4 TSI", "1.4 TSI")).toBe("AUDI Q3 (8U)");
  });

  it("suffix match is case-insensitive", () => {
    expect(deriveModelLabel("FORD Focus II 1.6 TDCi", "1.6 tdci")).toBe("FORD Focus II");
  });

  it("keeps the full name when the type name is missing or not a suffix", () => {
    expect(deriveModelLabel("VOLKSWAGEN Golf IV (1J) 1.4", null)).toBe(
      "VOLKSWAGEN Golf IV (1J) 1.4",
    );
    expect(deriveModelLabel("VOLKSWAGEN Golf IV (1J) 1.4", "2.0 GTI")).toBe(
      "VOLKSWAGEN Golf IV (1J) 1.4",
    );
  });

  it("never returns an empty label", () => {
    expect(deriveModelLabel(null, "1.4")).toBeNull();
    expect(deriveModelLabel("  ", "1.4")).toBeNull();
    // pathological: full name IS the type name — keep it rather than empty
    expect(deriveModelLabel("1.4", "1.4")).toBe("1.4");
  });
});

describe("buildModelCandidates", () => {
  it("walks trim-noisy DVLA model strings down to the bare model name", () => {
    // Real case (2026-07-10): a 2024 Ranger's DVLA/MOT model string.
    expect(buildModelCandidates("RANGER WILDTRAK ECOBLUE 4X4 A")).toEqual([
      "RANGER WILDTRAK ECOBLUE 4X4 A",
      "RANGER WILDTRAK ECOBLUE 4X4",
      "RANGER WILDTRAK ECOBLUE",
      "RANGER WILDTRAK",
      "RANGER",
    ]);
  });

  it("single-word models yield a single candidate", () => {
    expect(buildModelCandidates("GOLF")).toEqual(["GOLF"]);
  });

  it("collapses odd whitespace and handles empty input", () => {
    expect(buildModelCandidates("  GRAND   CHEROKEE ")).toEqual([
      "GRAND CHEROKEE",
      "GRAND",
    ]);
    expect(buildModelCandidates("")).toEqual([]);
  });

  // HaynesPro names these series "3 (F30…)", "C (W205)", "3 (BM, BN)" —
  // verified live 2026-07-10. The derived candidates are LAST resorts.
  it("derives the series from BMW-style badges", () => {
    expect(buildModelCandidates("320D M SPORT")).toEqual([
      "320D M SPORT",
      "320D M",
      "320D",
      "3",
    ]);
    expect(buildModelCandidates("118I SPORT").at(-1)).toBe("1");
  });

  it("derives the class from Mercedes-style badges", () => {
    expect(buildModelCandidates("C220 D AMG LINE AUTO").at(-1)).toBe("C");
    expect(buildModelCandidates("GLC250 4MATIC").at(-1)).toBe("GLC");
    expect(buildModelCandidates("A180 SPORT CDI").at(-1)).toBe("A");
  });

  it("strips a leading make prefix off the model (MAZDA3 → 3)", () => {
    expect(buildModelCandidates("MAZDA3 SE-L NAV D", "MAZDA")).toContain("3");
  });

  it("plain models gain no derived candidates", () => {
    expect(buildModelCandidates("FIESTA ZETEC")).toEqual([
      "FIESTA ZETEC",
      "FIESTA",
    ]);
  });
});

describe("normaliseLabel", () => {
  it("collapses whitespace and uppercases", () => {
    expect(normaliseLabel("  Volkswagen   Golf IV  (1J) ")).toBe(
      "VOLKSWAGEN GOLF IV (1J)",
    );
    expect(normaliseLabel(null)).toBe("");
  });
});

describe("repair node exclusions", () => {
  const rows = [
    { node_id: "1F11100000GCJ", make_name: "FORD", model_name: "Ranger" }, // group
    { node_id: "1F11101000WV0", make_name: "FORD", model_name: "Ranger" }, // leaf
    { node_id: "1F11101000WV0", make_name: "VOLKSWAGEN", model_name: "Golf IV (1J1, 1J5, 9B1)" },
  ];

  it("matches groups and leaves for the vehicle's model label", () => {
    expect(hiddenIds(excludedRepairNodeIdsForLabel("FORD Ranger", rows))).toEqual(
      new Set(["1F11100000GCJ", "1F11101000WV0"]),
    );
    expect(
      hiddenIds(excludedRepairNodeIdsForLabel("VOLKSWAGEN Golf IV (1J1, 1J5, 9B1)", rows)),
    ).toEqual(new Set(["1F11101000WV0"]));
  });

  it("unresolved vehicles and other models match nothing (default ON)", () => {
    expect(excludedRepairNodeIdsForLabel(null, rows).size).toBe(0);
    expect(excludedRepairNodeIdsForLabel("FORD Focus II", rows).size).toBe(0);
  });

  // Task 23: global hides + per-model overrides. Ids are real — verified live
  // 2026-09-04: 1P1 "Body - Exterior", 1M2 "Brakes (Mechanical)",
  // 1M01510000WV0 "Renew the front brake pads" on a Golf VII and a Ranger.
  const scoped = [
    { node_id: "1P1", make_name: GLOBAL_SCOPE, model_name: GLOBAL_SCOPE, mode: "hide" },
    { node_id: "1M01510000WV0", make_name: GLOBAL_SCOPE, model_name: GLOBAL_SCOPE, mode: "hide" },
    { node_id: "1M01510000WV0", make_name: "VOLKSWAGEN", model_name: "Golf VII", mode: "show" },
    { node_id: "1M2", make_name: "FORD", model_name: "Ranger", mode: "hide" },
  ];

  it("global hides apply to every vehicle, resolved or not", () => {
    const everywhere = new Set(["1P1", "1M01510000WV0"]);
    expect(hiddenIds(excludedRepairNodeIdsForLabel(null, scoped))).toEqual(everywhere);
    expect(hiddenIds(excludedRepairNodeIdsForLabel("", scoped))).toEqual(everywhere);
    expect(hiddenIds(excludedRepairNodeIdsForLabel("SEAT Leon", scoped))).toEqual(everywhere);
  });

  it("a model's 'show' row lifts a global hide for that model only", () => {
    expect(hiddenIds(excludedRepairNodeIdsForLabel("VOLKSWAGEN Golf VII", scoped))).toEqual(
      new Set(["1P1"]),
    );
    expect(hiddenIds(excludedRepairNodeIdsForLabel("VOLKSWAGEN Golf VI", scoped))).toEqual(
      new Set(["1P1", "1M01510000WV0"]),
    );
  });

  it("a model's own hides add to the global set", () => {
    expect(hiddenIds(excludedRepairNodeIdsForLabel("FORD Ranger", scoped))).toEqual(
      new Set(["1P1", "1M01510000WV0", "1M2"]),
    );
  });

  it("a 'show' row with no global hide behind it changes nothing", () => {
    const lonely = [{ node_id: "X", make_name: "FORD", model_name: "Ranger", mode: "show" }];
    expect(excludedRepairNodeIdsForLabel("FORD Ranger", lonely).size).toBe(0);
  });

  it("rows written before the mode column exist behave as hides", () => {
    const legacy = [{ node_id: "1M2", make_name: "FORD", model_name: "Ranger" }];
    expect(hiddenIds(excludedRepairNodeIdsForLabel("FORD Ranger", legacy))).toEqual(new Set(["1M2"]));
  });

  it("partial wildcards are inert and a global 'show' row never hides", () => {
    const odd = [
      { node_id: "A", make_name: GLOBAL_SCOPE, model_name: "Golf VII", mode: "hide" },
      { node_id: "B", make_name: "VOLKSWAGEN", model_name: GLOBAL_SCOPE, mode: "hide" },
      { node_id: "C", make_name: GLOBAL_SCOPE, model_name: GLOBAL_SCOPE, mode: "show" },
    ];
    expect(excludedRepairNodeIdsForLabel("VOLKSWAGEN Golf VII", odd).size).toBe(0);
    expect(excludedRepairNodeIdsForLabel(null, odd).size).toBe(0);
    expect(isGlobalExclusionRow(odd[0])).toBe(false);
    expect(isGlobalExclusionRow(odd[1])).toBe(false);
    expect(isGlobalExclusionRow(odd[2])).toBe(true);
  });

  it("partitions rows for the admin model page and names each node's state", () => {
    const golf = exclusionStateForModel(scoped, "VOLKSWAGEN", "Golf VII");
    expect(hiddenIds(golf.globalHidden)).toEqual(new Set(["1P1", "1M01510000WV0"]));
    expect(hiddenIds(golf.modelShown)).toEqual(new Set(["1M01510000WV0"]));
    expect(golf.modelHidden.size).toBe(0); // the Ranger's row is not the Golf's
    expect(nodeAvailability("1P1", null, golf)).toBe("hidden_global");
    expect(nodeAvailability("1M01510000WV0", null, golf)).toBe("shown_override");
    expect(nodeAvailability("1M2", null, golf)).toBe("shown");

    // Same normalised match as the funnel — case and spacing don't matter.
    const ranger = exclusionStateForModel(scoped, "ford", "  ranger ");
    expect(nodeAvailability("1M2", null, ranger)).toBe("hidden_model");
    expect(nodeAvailability("1M01510000WV0", null, ranger)).toBe("hidden_global");

    expect(isNodeVisible("shown")).toBe(true);
    expect(isNodeVisible("shown_override")).toBe(true);
    expect(isNodeVisible("hidden_global")).toBe(false);
    expect(isNodeVisible("hidden_model")).toBe(false);
  });
});

describe("toCatalogueNode", () => {
  it("prices a timed leaf from its book time (min 1h) × the hourly rate", () => {
    expect(
      toCatalogueNode(
        { id: "1M01534000WV0", description: "Renew the rear brake pads", value: 110 },
        6000,
      ),
    ).toEqual({
      id: "1M01534000WV0",
      description: "Renew the rear brake pads",
      kind: "repair",
      billedHours: 1.1,
      pricePence: 6600,
    });
  });

  it("carries no price on a group", () => {
    expect(
      toCatalogueNode({ id: "0CJ0", description: "Common jobs", hasSubnodes: true }, 6000),
    ).toEqual({
      id: "0CJ0",
      description: "Common jobs",
      kind: "group",
      billedHours: null,
      pricePence: null,
    });
  });

  it("drops what can't be presented: no id, and untimed leaves", () => {
    // An untimed leaf can't be priced, so it can't be booked — showing it
    // would be a dead end in both the website and the app.
    expect(toCatalogueNode({ id: "X", description: "Untimed", value: null }, 6000)).toBeNull();
    expect(toCatalogueNode({ id: "X", description: "Zero", value: 0 }, 6000)).toBeNull();
    expect(toCatalogueNode({ id: null, description: "No id" }, 6000)).toBeNull();
  });
});

describe("repair search ranking", () => {
  const rank = (description: string, query: string) => matchRank(description, parseSearchQuery(query));

  it("promotes whole-name and prefix matches above scattered tokens", () => {
    expect(rank("Brake pads", "brake pads")).toBe(0); // starts with
    expect(rank("Renew the front brake pads", "brake pads")).toBe(1); // contains
    expect(rank("Renew the brake caliper and pads", "brake pads")).toBe(2); // all terms
  });

  it("requires every term, in any order, and ignores case on both sides", () => {
    expect(rank("Renew the brake caliper and pads", "PADS Brake")).toBe(2);
    expect(rank("Renew the front brake discs", "brake pads")).toBeNull();
    expect(rank("Renew the air filter", "brake")).toBeNull();
  });

  // Task 74: the searches from Brad's screen recording, and their cousins.
  it("meets plurals and singulars, and matches while the word is still being typed", () => {
    expect(rank("Renew the front brake pads", "pad")).not.toBeNull();
    expect(rank("Check the brake pad wear", "pads")).not.toBeNull();
    expect(rank("Renew all the brake discs", "disc")).not.toBeNull();
    expect(rank("Renew the front brake pads", "brak")).not.toBeNull();
    expect(rank("Renew the battery", "batteries")).not.toBeNull();
  });

  it("finds HaynesPro's words for the customer's", () => {
    expect(rank("Renew the diesel particulate filter", "dpf")).not.toBeNull();
    expect(rank("Renew the diesel particulate filter", "dpf replacement")).toBe(2);
    expect(rank("Renew the coolant pump", "water pump")).not.toBeNull();
    expect(rank("Renew the ancillary drive belt", "fan belt")).not.toBeNull();
    expect(rank("Renew the timing belt*", "cambelt")).not.toBeNull();
    expect(rank("Renew the left track rod end", "tie rod end")).not.toBeNull();
    expect(rank("Renew the front left stabiliser link", "drop links")).not.toBeNull();
    expect(rank("Renew the parking brake cable", "handbrake cable")).not.toBeNull();
    expect(rank("Air-conditioning compressor", "aircon compressor")).not.toBeNull();
    // The word itself still matches: a synonym never takes a match away.
    expect(rank("DPF chemical clean and regeneration", "dpf")).toBe(0);
    expect(rank("DPF forced regeneration", "regen")).not.toBeNull();
  });

  it("ranks a job with the customer's verb first but still finds one without it", () => {
    expect(rank("Renew the front brake pads", "change my brake pads")).toBe(2);
    expect(rank("Check the brake pad wear", "change my brake pads")).toBe(3);
    expect(rank("Check the brake pad wear", "check pads")).toBe(2);
    // A query of nothing but a verb still searches for it.
    expect(rank("Renew the front brake pads", "replace")).not.toBeNull();
  });

  it("scores group affinity by how many terms the text carries, never verbs", () => {
    const q = parseSearchQuery("brake pads");
    expect(affinityFor("Brake pad", q)).toBe(2);
    expect(affinityFor("Brakes (Mechanical)", q)).toBe(1);
    expect(affinityFor("Cooling system", q)).toBe(0);
    expect(affinityFor("Renew everything", parseSearchQuery("renew pads"))).toBe(0);
  });
});

describe("repair search vocabulary", () => {
  // What fixes the recording: "pads" scores nothing on any group NAME on the
  // way down ("Brakes (Mechanical)" > "Brake pad" is fine, but the BMW's root
  // has 43 groups and none says "pads"), while the vocabulary knows where pads live.
  it("steers 'pads' to the brakes and 'dpf' to the exhaust", () => {
    const pads = parseSearchQuery("pads");
    expect(affinityFor(groupVocabulary("1M2")!, pads)).toBe(1); // Brakes (Mechanical)
    expect(affinityFor(groupVocabulary("1M01500000G")!, pads)).toBe(1); // Brake pad
    expect(affinityFor(groupVocabulary("1D1")!, pads)).toBe(0); // Cooling system
    const dpf = parseSearchQuery("dpf");
    expect(affinityFor(groupVocabulary("1G1")!, dpf)).toBe(1); // Exhaust system
    expect(affinityFor(groupVocabulary("1M2")!, dpf)).toBe(0);
  });

  it("knows every top-level group", () => {
    for (const id of ["0CJ0", "1A1", "1E1", "1G1", "1M2", "1R1", "1V1"]) {
      expect(groupVocabulary(id)).not.toBeNull();
    }
    expect(groupVocabulary("not-a-group")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Manual vehicle selection (Task 20). Node shapes below are copied verbatim
// from live replies captured on 2026-09-01.
// ---------------------------------------------------------------------------

describe("picker node flattening", () => {
  it("keeps a make to id + name", () => {
    expect(toPickerMake({ id: 270, level: "MAKE", name: "FORD", fullName: "FORD" })).toEqual({
      id: 270,
      name: "FORD",
    });
  });

  it("keeps a model's production years — customers pick by shape-and-era", () => {
    // FORD lists four vehicles called "Ranger"; the years are how they differ.
    expect(
      toPickerModel({
        id: 102000254,
        level: "MODEL",
        name: "Ranger",
        fullName: "FORD Ranger",
        madeFrom: "2011",
        madeUntil: "2023",
        image: "https://www.haynespro-assets.com/workshop/images/319045505.svgz",
      }),
    ).toEqual({
      id: 102000254,
      name: "Ranger",
      madeFrom: "2011",
      madeUntil: "2023",
      image: "https://www.haynespro-assets.com/workshop/images/319045505.svgz",
    });
  });

  it("sends a type's power as BOTH kW and bhp, never one unlabelled number", () => {
    expect(
      toPickerType({
        id: 619117140,
        level: "TYPE",
        name: "2.0 EcoBlue",
        fullName: "FORD Ranger 2.0 EcoBlue",
        madeFrom: "2023",
        madeUntil: null,
        engineCode: "YN2R",
        fuelType: ["DIESEL"],
        capacity: 1995,
        output: 155,
      }),
    ).toEqual({
      id: 619117140,
      name: "2.0 EcoBlue",
      fullName: "FORD Ranger 2.0 EcoBlue",
      engineCode: "YN2R",
      fuelType: "DIESEL",
      capacity: 1995,
      outputKw: 155,
      outputBhp: 208,
      madeFrom: "2023",
      madeUntil: null,
    });
  });

  it("reports an EV's capacity as null, not 0 cc", () => {
    const ev = toPickerType({
      id: 619017105,
      level: "TYPE",
      name: "Long Range",
      fullName: "TESLA Model 3 Long Range",
      capacity: 0,
      output: 211,
      fuelType: ["ELECTRICAL"],
    });
    expect(ev?.capacity).toBeNull();
    expect(ev?.outputKw).toBe(211);
    expect(ev?.outputBhp).toBe(283); // and NOT 211 — the kW/bhp trap
  });

  it("drops nodes with no id — including HaynesPro's 'Vehicle not found' node", () => {
    // An unknown id comes back at HTTP 200 as an all-null node with
    // status.statusCode 6, so a null id is the miss.
    expect(toPickerMake({ id: null, name: null })).toBeNull();
    expect(toPickerModel({ id: null, name: null })).toBeNull();
    expect(toPickerType({ id: null, name: null })).toBeNull();
  });

  it("flattens fuelType from either wire shape", () => {
    expect(flattenFuelType("DIESEL")).toBe("DIESEL");
    expect(flattenFuelType(["DIESEL"])).toBe("DIESEL");
    expect(flattenFuelType(["PETROL", "ELECTRIC"])).toBe("PETROL / ELECTRIC");
    expect(flattenFuelType(null)).toBeNull();
    expect(flattenFuelType([])).toBeNull();
  });

  it("treats a missing or zero output as no figure at all", () => {
    expect(kwToBhp(null)).toBeNull();
    expect(kwToBhp(0)).toBeNull();
  });
});

describe("makesMatch — the guard on a shared, unscoped price", () => {
  it("permits any variant of the make DVLA holds", () => {
    // The whole point: the variant is what's ambiguous, so a Ranger may be
    // repointed at any other Ford.
    expect(makesMatch("FORD", "FORD")).toBe(true);
    expect(makesMatch("ford", "FORD")).toBe(true);
  });

  it("refuses a different make — the attack this exists to stop", () => {
    expect(makesMatch("FORD", "PORSCHE")).toBe(false);
    expect(makesMatch("VOLKSWAGEN", "VOLVO")).toBe(false);
    expect(makesMatch("ALPINA", "ALPINE")).toBe(false);
  });

  it("survives the two sources spelling one manufacturer differently", () => {
    expect(makesMatch("MG MOTOR UK LTD", "MG")).toBe(true);
    expect(makesMatch("GREAT WALL", "GREAT WALL (GWM)")).toBe(true);
    expect(makesMatch("DS AUTOMOBILES", "DS")).toBe(true);
    expect(makesMatch("LAND ROVER", "LAND ROVER")).toBe(true);
    expect(makesMatch("CITROËN", "CITROEN")).toBe(true);
    expect(makesMatch("ŠKODA", "SKODA")).toBe(true);
    expect(makesMatch("VW", "VOLKSWAGEN")).toBe(true);
    expect(makesMatch("MERCEDES", "MERCEDES-BENZ")).toBe(true);
  });

  it("refuses when either side is missing — an unguarded write is the refusal", () => {
    expect(makesMatch(null, "FORD")).toBe(false);
    expect(makesMatch("FORD", null)).toBe(false);
    expect(makesMatch("", "")).toBe(false);
  });
});

describe("loadRepairExclusionRows", () => {
  // A stand-in for the Supabase query chain that serves `total` rows in the
  // ranges asked for, as PostgREST does — never more than 1,000 at once.
  function fakeDb(total: number) {
    const ranges: Array<[number, number]> = [];
    const db = {
      from: () => ({
        select: () => ({
          order: () => ({
            range: async (from: number, to: number) => {
              ranges.push([from, to]);
              const end = Math.min(to + 1, total, from + 1000);
              const data = Array.from({ length: Math.max(0, end - from) }, (_, i) => ({
                node_id: `n${from + i}`,
                make_name: GLOBAL_SCOPE,
                model_name: GLOBAL_SCOPE,
                mode: "hide",
              }));
              return { data, error: null };
            },
          }),
        }),
      }),
    };
    return { db: db as never, ranges };
  }

  it("reads past the 1,000-row cap a plain select stops at", async () => {
    const { db, ranges } = fakeDb(1208);
    const rows = await loadRepairExclusionRows(db);
    expect(rows).toHaveLength(1208);
    expect(rows.at(-1)?.node_id).toBe("n1207");
    expect(ranges).toEqual([[0, 999], [1000, 1999]]);
  });

  it("stops after one read when everything fits", async () => {
    const { db, ranges } = fakeDb(12);
    expect(await loadRepairExclusionRows(db)).toHaveLength(12);
    expect(ranges).toHaveLength(1);
  });
});

describe("hides on job variants follow the wording, not the variant number (Task 77)", () => {
  // Live, 2026-11-17: 1E05001991WV1 is "… Dual-clutch transmission" on the car
  // the hide was set on, and "… Manual transmission" on a 2010 Fiesta.
  const rows = [
    {
      node_id: "1E05001991WV1",
      make_name: GLOBAL_SCOPE,
      model_name: GLOBAL_SCOPE,
      mode: "hide",
      description: "Renew the starter motor Dual-clutch transmission",
    },
    { node_id: "1E05012000WV0", make_name: GLOBAL_SCOPE, model_name: GLOBAL_SCOPE, mode: "hide", description: "Repair the starter motor *" },
    { node_id: "1E05000000G", make_name: "FORD", model_name: "Fiesta Mk VI", mode: "hide", description: "Starter motor" },
  ];
  const fiesta = excludedRepairNodeIdsForLabel("FORD Fiesta Mk VI", rows);
  const other = excludedRepairNodeIdsForLabel("SEAT Leon III (5F)", rows);

  it("doesn't hide the manual-gearbox starter on a car where it has the dual-clutch one's number", () => {
    expect(fiesta.has("1E05001991WV1", "Renew the starter motor Manual transmission")).toBe(false);
  });

  it("hides the dual-clutch starter on any car, whatever its number there", () => {
    expect(other.has("1E05001991WV0", "Renew the starter motor Dual-clutch transmission")).toBe(true);
    expect(other.has("1E05001991WV1", "Renew the starter motor Dual-clutch transmission")).toBe(true);
  });

  it("never matches a different job with the same wording", () => {
    expect(other.has("1E99001991WV1", "Renew the starter motor Dual-clutch transmission")).toBe(false);
  });

  it("ignores HaynesPro's follow-up star, case and spacing", () => {
    expect(other.has("1E05012000WV0", "repair  the starter motor")).toBe(true);
  });

  it("matches by id when the wording isn't known, as before", () => {
    expect(other.has("1E05001991WV1", null)).toBe(true);
  });

  it("matches groups by id", () => {
    expect(fiesta.has("1E05000000G", "Anything")).toBe(true);
    expect(other.has("1E05000000G", "Starter motor")).toBe(false);
  });

  it("builds its key from the job number and wording", () => {
    expect(variantKey("1E05001991WV1", "Renew the starter motor Manual transmission ")).toBe(
      "1E05001991|RENEW THE STARTER MOTOR MANUAL TRANSMISSION",
    );
    expect(variantKey("1E05000000G", "Starter motor")).toBeNull();
  });
});

describe("isSameVariantJob", () => {
  it("tells another car's job under the same variant number apart", () => {
    expect(isSameVariantJob("1E05001991WV1", "Renew the starter motor Manual transmission", "Renew the starter motor")).toBe(false);
    expect(isSameVariantJob("1E05001991WV1", "Renew the starter motor*", "renew the  starter motor")).toBe(true);
  });

  it("treats groups, plain ids and unknown wording as the same job", () => {
    expect(isSameVariantJob("1E05000000G", "Starter motor", "Starting")).toBe(true);
    expect(isSameVariantJob("1E05001991WV1", null, "Renew the starter motor")).toBe(true);
    expect(isSameVariantJob("1E05001991WV1", "Renew the starter motor", null)).toBe(true);
  });
});

describe("asQuoteOnly keeps self-priced products bookable", () => {
  it("passes a bookable product through with its price", async () => {
    const { asQuoteOnly } = await import("./catalogue");
    const diag = {
      id: "p:diag",
      description: "Diagnostic",
      kind: "repair" as const,
      billedHours: 1,
      pricePence: 5999,
      productId: "diag",
      productCategory: "diagnostics" as const,
      fixedPrice: true as const,
      durationHours: 1,
      oil: null,
    };
    const service = { ...diag, id: "p:svc", productId: "svc", productCategory: "servicing" as const, genartIds: [7] };
    const [kept, quoted] = asQuoteOnly([diag, service], new Set(["p:diag"]));
    expect(kept).toEqual(diag);
    expect(quoted.needsQuote).toBe(true);
    expect(quoted.pricePence).toBeNull();
  });
});

describe("isSelfPricedProduct", () => {
  it("is a set price with no oil and no parts", async () => {
    const { isSelfPricedProduct } = await import("@/lib/catalogue/products");
    expect(isSelfPricedProduct({ pricePence: 5999, includesEngineOil: false, partTypes: [] })).toBe(true);
    expect(isSelfPricedProduct({ pricePence: null, includesEngineOil: false, partTypes: [] })).toBe(false);
    expect(isSelfPricedProduct({ pricePence: 9999, includesEngineOil: true, partTypes: [] })).toBe(false);
    expect(
      isSelfPricedProduct({ pricePence: 9999, includesEngineOil: false, partTypes: [{ genartId: 7, label: "Oil filter" }] as never }),
    ).toBe(false);
  });
});

describe("asQuoteOnly (no repair times for the vehicle)", () => {
  it("strips every price and flags each bookable row as a quote", async () => {
    const { asQuoteOnly } = await import("./catalogue");
    const out = asQuoteOnly([
      { id: "g1", description: "Brakes", kind: "group", billedHours: null, pricePence: null },
      {
        id: "r1",
        description: "Renew front pads",
        kind: "repair",
        billedHours: 1.2,
        pricePence: 7200,
        partsPence: 4000,
        totalPence: 11200,
        partsEstimated: true,
        genartIds: [402],
      },
      {
        id: "p:diag",
        description: "Diagnostic",
        kind: "repair",
        billedHours: 1,
        pricePence: 6000,
        productId: "diag",
        productCategory: "diagnostics",
        summary: "Finds the fault",
        fixedPrice: true,
        durationHours: 1,
        oil: null,
      },
    ]);
    expect(out[0]).toEqual({ id: "g1", description: "Brakes", kind: "group", billedHours: null, pricePence: null });
    expect(out[1]).toEqual({
      id: "r1",
      description: "Renew front pads",
      kind: "repair",
      billedHours: null,
      pricePence: null,
      needsQuote: true,
    });
    expect(out[2]).toEqual({
      id: "p:diag",
      description: "Diagnostic",
      kind: "repair",
      billedHours: null,
      pricePence: null,
      productId: "diag",
      productCategory: "diagnostics",
      summary: "Finds the fault",
      needsQuote: true,
    });
  });
});
