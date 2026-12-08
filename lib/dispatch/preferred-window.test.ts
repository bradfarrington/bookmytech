import { describe, expect, it } from "vitest";
import { preferredOfferUntil, reservationActive, reservationDue } from "./preferred-window";

const NOW = new Date("2026-12-08T10:00:00Z");
const at = (hhmm: string) => `2026-12-08T${hhmm}:00Z`;

describe("preferredOfferUntil", () => {
  it("gives the full 2 hours when the slot is a day away", () => {
    expect(preferredOfferUntil(NOW, "2026-12-09T09:00:00Z")?.toISOString()).toBe(new Date(at("12:00")).toISOString());
  });

  it("gives the full 2 hours with no slot to respect", () => {
    expect(preferredOfferUntil(NOW, null)?.toISOString()).toBe(new Date(at("12:00")).toISOString());
  });

  it("ends 2 hours before a slot that's soon", () => {
    // Slot at 13:00 → reservation to 11:00, one hour.
    expect(preferredOfferUntil(NOW, at("13:00"))?.toISOString()).toBe(new Date(at("11:00")).toISOString());
  });

  it("skips the reservation when under 30 minutes would be left", () => {
    expect(preferredOfferUntil(NOW, at("12:29"))).toBeNull();
    expect(preferredOfferUntil(NOW, at("12:30"))?.toISOString()).toBe(new Date(at("10:30")).toISOString());
    expect(preferredOfferUntil(NOW, at("11:00"))).toBeNull();
  });
});

describe("reservationActive / reservationDue", () => {
  const live = { preferred_offer_until: at("11:00"), preferred_released_at: null, scheduled_at: "2026-12-09T09:00:00Z" };

  it("is active until its time, then due", () => {
    expect(reservationActive(live, NOW)).toBe(true);
    expect(reservationDue(live, NOW)).toBe(false);
    const later = new Date(at("11:00"));
    expect(reservationActive(live, later)).toBe(false);
    expect(reservationDue(live, later)).toBe(true);
  });

  it("is never active or due once released, or if never made", () => {
    expect(reservationActive({ ...live, preferred_released_at: at("10:05") }, NOW)).toBe(false);
    expect(reservationDue({ ...live, preferred_released_at: at("10:05") }, NOW)).toBe(false);
    expect(reservationDue({ ...live, preferred_offer_until: null }, NOW)).toBe(false);
  });

  it("is due early when a reschedule brings the slot within 2 hours", () => {
    expect(reservationDue({ ...live, scheduled_at: at("11:30") }, NOW)).toBe(true);
  });
});
