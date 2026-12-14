import { describe, expect, it } from "vitest";
import { describeDvlaEngine, engineMatchesDvla } from "./vehicle-picker";

// The engine guard on a manual vehicle pick. The case that prompted it: DVLA
// has DP24LDD as a 2184cc diesel Movano, and an Adam 1.0 petrol was saved
// against it because the make guard alone passed.

describe("engineMatchesDvla", () => {
  const movano = { engineCapacity: 2184, fuelType: "DIESEL" };

  it("refuses a different engine of the same make", () => {
    expect(engineMatchesDvla({ id: 1, capacity: 999, fuelType: "PETROL" }, movano)).toBe(false);
  });

  it("refuses the right size with the wrong fuel", () => {
    expect(engineMatchesDvla({ id: 1, capacity: 2184, fuelType: "PETROL" }, movano)).toBe(false);
  });

  it("refuses the right fuel more than 100cc out", () => {
    expect(engineMatchesDvla({ id: 1, capacity: 2287, fuelType: "DIESEL" }, movano)).toBe(false);
  });

  it("accepts the matching engine, within the matcher's tolerance", () => {
    expect(engineMatchesDvla({ id: 1, capacity: 2184, fuelType: "DIESEL" }, movano)).toBe(true);
    expect(engineMatchesDvla({ id: 1, capacity: 2198, fuelType: ["DIESEL"] }, movano)).toBe(true);
  });

  it("accepts a petrol hybrid tagged with its combustion fuel", () => {
    expect(
      engineMatchesDvla(
        { id: 1, capacity: 1798, fuelType: "PETROL" },
        { engineCapacity: 1798, fuelType: "HYBRID ELECTRIC" },
      ),
    ).toBe(true);
  });

  it("accepts an EV, whose HaynesPro capacity is 0", () => {
    expect(
      engineMatchesDvla(
        { id: 1, capacity: 0, fuelType: "ELECTRICAL" },
        { engineCapacity: null, fuelType: "ELECTRICITY" },
      ),
    ).toBe(true);
  });

  it("doesn't gate on a side neither source reports", () => {
    expect(engineMatchesDvla({ id: 1, capacity: null, fuelType: null }, movano)).toBe(true);
    expect(
      engineMatchesDvla({ id: 1, capacity: 999, fuelType: "PETROL" }, { engineCapacity: null, fuelType: null }),
    ).toBe(true);
  });
});

describe("describeDvlaEngine", () => {
  it("reads DVLA's details as a customer would say them", () => {
    expect(describeDvlaEngine({ engineCapacity: 2184, fuelType: "DIESEL" })).toBe("2.2 litre diesel");
    expect(describeDvlaEngine({ engineCapacity: 1798, fuelType: "HYBRID ELECTRIC" })).toBe(
      "1.8 litre petrol hybrid",
    );
    expect(describeDvlaEngine({ engineCapacity: 0, fuelType: "ELECTRICITY" })).toBe("electric");
    expect(describeDvlaEngine({ engineCapacity: null, fuelType: null })).toBeNull();
  });
});
