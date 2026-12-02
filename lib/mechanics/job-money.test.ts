import { describe, it, expect } from "vitest";
import { jobMoney } from "./job-money";
import { joinCancelReason } from "./cancel-reasons";

describe("jobMoney", () => {
  const booking = {
    total_pence: 18000,
    commission_rate: 0.15,
    platform_fee_pence: 2700,
    credit_applied_pence: 0,
    discount_pence: 0,
  };

  it("takes BMT-sourced parts, and only those, off the mechanic's take-home", () => {
    const money = jobMoney(booking, [
      { total_pence: 8100, sourcing: "bmt" },
      { total_pence: 2500, sourcing: "self" },
    ]);
    expect(money).toEqual({
      customerPaysPence: 18000,
      chargePence: 18000,
      totalPence: 18000,
      discountPence: 0,
      creditPence: 0,
      bmtPartsPence: 8100,
      platformFeePence: 2700,
      commissionRate: 0.15,
      sharePence: 7200,
      // 1.5% + 20p of £180, estimated until the card is charged.
      cardFeePence: 290,
      cardFeeEstimated: true,
      payoutPence: 6910,
    });
  });

  it("splits what the customer pays, so a discount or credit is shared", () => {
    // Job 00139: £313.62 less a £31.36 discount. BMT takes 15% of £282.26.
    const money = jobMoney(
      { total_pence: 31362, commission_rate: 0.15, platform_fee_pence: 4234, discount_pence: 3136, credit_applied_pence: 0 },
      [],
    );
    expect(money.customerPaysPence).toBe(28226);
    expect(money.chargePence).toBe(28226);
    expect(money.totalPence).toBe(31362);
    expect(money.discountPence).toBe(3136);
    expect(money.platformFeePence).toBe(4234);
    expect(money.sharePence).toBe(23992);
    expect(jobMoney({ ...booking, credit_applied_pence: 20000, platform_fee_pence: 0 }, []).chargePence).toBe(0);
  });

  it("works the fee out on the charge when the booking has no stored fee", () => {
    const money = jobMoney({ total_pence: 31362, commission_rate: 0.15, discount_pence: 3136 }, []);
    expect(money.platformFeePence).toBe(4234);
    expect(money.sharePence).toBe(23992);
  });

  it("takes Stripe's real card fee off once the card is charged, so it matches the bank", () => {
    // Job 00139 charged on a US test card: Stripe took £9.09.
    const money = jobMoney(
      { total_pence: 31362, commission_rate: 0.15, platform_fee_pence: 4234, discount_pence: 3136, stripe_fee_pence: 909 },
      [],
    );
    expect(money.cardFeePence).toBe(909);
    expect(money.cardFeeEstimated).toBe(false);
    expect(money.payoutPence).toBe(23083);
  });

  it("estimates the card fee before it's charged", () => {
    const money = jobMoney({ total_pence: 31362, commission_rate: 0.15, platform_fee_pence: 4234, discount_pence: 3136 }, []);
    expect(money.cardFeePence).toBe(443); // 1.5% of £282.26 + 20p
    expect(money.cardFeeEstimated).toBe(true);
    expect(money.payoutPence).toBe(23549);
  });

  it("falls back to 15% and works the fee out when the booking has no snapshot", () => {
    const money = jobMoney({ total_pence: 10000, commission_rate: null }, []);
    expect(money.commissionRate).toBe(0.15);
    expect(money.platformFeePence).toBe(1500);
    expect(money.sharePence).toBe(8500);
    expect(money.payoutPence).toBe(8330); // less the estimated card fee, £1.70
  });
});

describe("joinCancelReason", () => {
  it("joins a reason and its detail the way the website always has", () => {
    expect(joinCancelReason("Unwell", "  back Thursday ")).toBe("Unwell: back Thursday");
    expect(joinCancelReason("Unwell", "   ")).toBe("Unwell");
    expect(joinCancelReason("Other")).toBe("Other");
  });
});
