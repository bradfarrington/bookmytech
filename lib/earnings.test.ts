import { describe, it, expect } from "vitest";
import { calcEarnings, nettedPayout, allocateTransfers, reduceSplit, bookingPayoutPence, estimateCardFeePence } from "./earnings";

describe("calcEarnings", () => {
  it("takes commission on the whole total, mechanic keeps the rest", () => {
    const e = calcEarnings(10_000, 0.15);
    expect(e.platformFeePence).toBe(1_500);
    expect(e.mechanicPence).toBe(8_500);
  });
});

describe("nettedPayout", () => {
  it("pays the full payout when the mechanic has no debt", () => {
    expect(nettedPayout(0, 5_000)).toEqual({ transferPence: 5_000, recoveredPence: 0 });
  });

  it("nets a partial debt off the payout and pays the surplus", () => {
    // Owes £3, earns £50 → transfer £47, recover £3.
    expect(nettedPayout(-300, 5_000)).toEqual({ transferPence: 4_700, recoveredPence: 300 });
  });

  it("withholds the whole payout when the debt exceeds it", () => {
    // Owes £60, earns £50 → transfer £0, recover the whole £50 (still owes £10).
    expect(nettedPayout(-6_000, 5_000)).toEqual({ transferPence: 0, recoveredPence: 5_000 });
  });

  it("recovers exactly the debt when the payout equals it", () => {
    expect(nettedPayout(-5_000, 5_000)).toEqual({ transferPence: 0, recoveredPence: 5_000 });
  });

  it("carries a positive prior balance forward without a bogus recovery", () => {
    // BMT already owed £4 (a failed transfer); recoveredPence must never go negative.
    const r = nettedPayout(400, 5_000);
    expect(r.recoveredPence).toBe(0);
    expect(r.transferPence).toBe(5_400);
  });

  it("treats a zero payout as nothing to transfer or recover", () => {
    expect(nettedPayout(-300, 0)).toEqual({ transferPence: 0, recoveredPence: 0 });
  });

  it("rounds fractional pence inputs", () => {
    // round(-100.4) = -100, round(2000.6) = 2001 → transfer 1901, recover 100.
    expect(nettedPayout(-100.4, 2_000.6)).toEqual({ transferPence: 1_901, recoveredPence: 100 });
  });
});

describe("allocateTransfers (Task 33)", () => {
  it("draws a payout from each charge in order, capped at its capture", () => {
    expect(allocateTransfers([{ id: "ch_base", capturedPence: 5100 }, { id: "ch_quote", capturedPence: 8700 }], 11730)).toEqual({
      allocations: [
        { id: "ch_base", pence: 5100 },
        { id: "ch_quote", pence: 6630 },
      ],
      unallocated: 0,
    });
  });
  it("reports what it couldn't source and skips empty charges", () => {
    expect(allocateTransfers([{ id: "a", capturedPence: 0 }, { id: "b", capturedPence: 1000 }], 1500)).toEqual({
      allocations: [{ id: "b", pence: 1000 }],
      unallocated: 500,
    });
    expect(allocateTransfers([], 0)).toEqual({ allocations: [], unallocated: 0 });
  });
});

describe("reduceSplit (commission on what the customer pays, 2026-12-02)", () => {
  it("takes 15% of the charge on job 00139", () => {
    // £313.62 less a £31.36 WELCOME10 discount = £282.26 charged.
    const s = reduceSplit({ platformFeePence: 4704, mechanicPayoutPence: 26658 }, 31362, 3136, 0.15);
    expect(s).toEqual({ platformFeePence: 4234, mechanicPayoutPence: 23992 });
    expect(s.platformFeePence + s.mechanicPayoutPence).toBe(28226);
  });

  it("takes 15% of the charge on job 00140", () => {
    const s = reduceSplit({ platformFeePence: 3045, mechanicPayoutPence: 17257 }, 20302, 2030, 0.15);
    expect(s).toEqual({ platformFeePence: 2741, mechanicPayoutPence: 15531 });
  });

  it("leaves a split with no discount or credit alone", () => {
    expect(reduceSplit({ platformFeePence: 1500, mechanicPayoutPence: 8500 }, 10000, 0, 0.15)).toEqual({
      platformFeePence: 1500,
      mechanicPayoutPence: 8500,
    });
  });

  it("keeps BMT-sourced parts off the payout", () => {
    // £100 job, £30 of BMT parts already off the payout, £10 credit.
    const s = reduceSplit({ platformFeePence: 1500, mechanicPayoutPence: 5500 }, 10000, 1000, 0.15);
    expect(s).toEqual({ platformFeePence: 1350, mechanicPayoutPence: 4650 });
  });

  it("leaves nothing to split when the discount and credit cover the whole total", () => {
    expect(reduceSplit({ platformFeePence: 1500, mechanicPayoutPence: 8500 }, 10000, 12000, 0.15)).toEqual({
      platformFeePence: 0,
      mechanicPayoutPence: 0,
    });
  });
});

describe("estimateCardFeePence", () => {
  it("is 1.5% + 20p on a standard UK card, and nothing on nothing", () => {
    expect(estimateCardFeePence(24000)).toBe(380); // Task 88 Stage 0: £3.80 on £240
    expect(estimateCardFeePence(28226)).toBe(443);
    expect(estimateCardFeePence(0)).toBe(0);
  });
});

describe("bookingPayoutPence", () => {
  it("prefers the database's take-home", () => {
    expect(
      bookingPayoutPence({ mechanic_take_home_pence: 23083, mechanic_payout_pence: 23992, total_pence: 31362, commission_rate: 0.15 }),
    ).toBe(23083);
  });

  it("takes the real card fee off the stored share", () => {
    expect(
      bookingPayoutPence({ mechanic_payout_pence: 23992, stripe_fee_pence: 909, total_pence: 31362, commission_rate: 0.15, discount_pence: 3136 }),
    ).toBe(23083);
  });

  it("estimates the card fee, on the charge, for a row with neither", () => {
    expect(
      bookingPayoutPence({ mechanic_payout_pence: null, total_pence: 31362, commission_rate: 0.15, discount_pence: 3136 }),
    ).toBe(23992 - 443);
  });
});
