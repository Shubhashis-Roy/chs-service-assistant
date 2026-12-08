import type { BillDirection, GroupMoney, MeterCase, MeterMoney, Tariff } from "./types.ts";

/**
 * Step 3 of the triage: what each flag is worth, in AED.
 *
 * All of it is arithmetic over numbers that came out of the CSVs, done here in
 * code. No model multiplies anything: a language model that is 1% wrong about a
 * tariff is wrong about every bill, and the error is invisible. The model's job
 * in Step 2 is to write the sentence around a figure this file produced.
 *
 * Every figure rests on three stated assumptions:
 *   - the baseline is meters.csv typical_kwh_per_night, not the "usual" quoted
 *     in a flag message: the two can differ, and only the first is a column we
 *     can re-read tomorrow;
 *   - "total so far" multiplies one night by nights_in_a_row, which is
 *     deliberately conservative: it assumes the loss has been flat since the
 *     problem started;
 *   - a meter is priced once, from its primary rule, so money is never counted
 *     twice for a meter that broke three rules.
 */

/** A night's use this far above the per-night typical still reads as catch-up. */
export const CATCHUP_MULTIPLE = 2;

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * A reading that covers several nights and averages out near the unit's usual
 * night is a catch-up, not a spike: the bill is right. Exported so that the
 * cause text and the money cannot disagree about which meters these are.
 */
/** The partition that keeps unlike meters out of the same group. */
export function outcomeKey(money: MeterMoney): string {
  return `${money.direction}|${money.subCause}`;
}

export function isCatchUp(item: MeterCase): boolean {
  return (
    item.gapNights > 1 &&
    item.incrementPerNight !== null &&
    item.incrementPerNight <= CATCHUP_MULTIPLE * item.typicalKwhPerNight
  );
}

export function priceMeter(item: MeterCase, tariff: Tariff): MeterMoney {
  const rate = tariff.perKwh;
  const typical = item.typicalKwhPerNight;
  const nights = item.nightsInARow;
  const rule = item.primaryRule;
  const increment = item.incrementKwh;
  const perNight = item.incrementPerNight;
  const gap = item.gapNights;

  const none = (subCause: string, basis: string, requiresAction = true): MeterMoney => ({
    meterId: item.meterId,
    direction: "none",
    subCause,
    requiresAction,
    aedPerNight: 0,
    aedTotal: 0,
    aedIfBilledUnchecked: null,
    basis,
  });

  if (rule === "U1") {
    if (isCatchUp(item) && perNight !== null) {
      // The reading gap accounts for the whole jump, so there is nothing to
      // fix and nobody to send. It still belongs in the summary, as a line
      // saying so, or the same meter gets chased again tomorrow.
      return none(
        "catch_up",
        `U1: ${gap} nights of use arrived in one reading (${perNight.toFixed(1)} kWh a night ` +
          `against a usual ${typical.toFixed(1)}). Catch-up after missed nights: the bill is right.`,
        false,
      );
    }
    const excessKwh = increment === null ? 0 : Math.max(0, increment - typical * gap);
    const aedPerNight = (excessKwh * rate) / gap;
    return {
      meterId: item.meterId,
      direction: aedPerNight > 0 ? "too_high" : "none",
      subCause: "unexplained_spike",
      requiresAction: true,
      aedPerNight,
      aedTotal: aedPerNight * nights,
      aedIfBilledUnchecked: null,
      basis:
        `U1: ${excessKwh.toFixed(1)} kWh above the usual ${typical.toFixed(1)} a night. ` +
        `Cannot tell from this data whether that is real use or a meter error, so it is ` +
        `carried as a possible over-bill.`,
    };
  }

  if (rule === "T3") {
    const shortfall = perNight === null ? null : typical - perNight;
    const pct = shortfall !== null && typical > 0 ? (shortfall / typical) * 100 : null;
    return none(
      "service_only",
      `T3: the bill follows the cooling actually delivered, so it is unaffected. ` +
        (pct !== null && pct > 0
          ? `The flat is getting ${pct.toFixed(0)}% less cooling than usual: a service problem, not a billing one.`
          : `This is a service problem, not a billing one.`),
    );
  }

  if (rule === "E3") {
    const lostKwh = perNight === null ? 0 : Math.max(0, typical - perNight);
    const aedPerNight = lostKwh * rate;
    return {
      meterId: item.meterId,
      direction: aedPerNight > 0 ? "too_low" : "none",
      subCause: "under_counting",
      requiresAction: true,
      aedPerNight,
      aedTotal: aedPerNight * nights,
      aedIfBilledUnchecked: null,
      basis:
        `E3: the meter counted ${(perNight ?? 0).toFixed(1)} kWh against a usual ` +
        `${typical.toFixed(1)}, so the bill is ${lostKwh.toFixed(1)} kWh a night too low.`,
    };
  }

  if (rule === "E4") {
    const overKwh = perNight === null ? 0 : Math.max(0, perNight - typical);
    const aedPerNight = overKwh * rate;
    return {
      meterId: item.meterId,
      direction: aedPerNight > 0 ? "too_high" : "none",
      subCause: "over_counting",
      requiresAction: true,
      aedPerNight,
      aedTotal: aedPerNight * nights,
      aedIfBilledUnchecked: null,
      basis:
        `E4: the meter counted ${(perNight ?? 0).toFixed(1)} kWh against a usual ` +
        `${typical.toFixed(1)}, so the bill is ${overKwh.toFixed(1)} kWh a night too high ` +
        `and open to dispute.`,
    };
  }

  if (item.primarySeverity === "High") {
    const aedPerNight = typical * rate;
    const resetRule = rule === "R1" || rule === "R2" || rule === "R3";
    return {
      meterId: item.meterId,
      direction: "held",
      subCause: "reading_held",
      requiresAction: true,
      aedPerNight,
      aedTotal: aedPerNight * nights,
      aedIfBilledUnchecked: resetRule && increment !== null ? increment * rate : null,
      basis:
        `${rule}: the reading cannot be trusted, so the bill is held or estimated at the ` +
        `unit's usual ${typical.toFixed(1)} kWh a night.`,
    };
  }

  if (item.primarySeverity === "Low") {
    return none(
      "no_bill_effect",
      `${rule}: no effect on the bill. The waste is pump and chiller energy at the plant, ` +
        `which is not billed to the unit.`,
    );
  }

  // A Medium rule with no formula of its own, E5 among them: the reading is
  // worth checking but nothing in these files says the bill moved. Saying zero
  // and saying why beats inventing a number.
  return none(
    "bill_effect_unknown",
    `${rule}: this data does not show the bill moving. Flagged for a check, not for a credit.`,
  );
}

export function sumMoney(parts: MeterMoney[]): GroupMoney {
  const aedPerNight = parts.reduce((sum, p) => sum + p.aedPerNight, 0);
  const aedTotal = parts.reduce((sum, p) => sum + p.aedTotal, 0);

  const unchecked = parts
    .map((p) => p.aedIfBilledUnchecked)
    .filter((v): v is number => v !== null);

  const totals = new Map<BillDirection, number>();
  for (const part of parts) {
    if (part.direction === "none") continue;
    totals.set(part.direction, (totals.get(part.direction) ?? 0) + part.aedTotal);
  }

  let direction: BillDirection = "none";
  if (totals.has("held")) {
    // A held bill outranks the rest: nothing is billed at all until it is fixed.
    direction = "held";
  } else if (totals.size === 1) {
    const only = [...totals.keys()][0];
    direction = only ?? "none";
  } else if (totals.size > 1) {
    const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1]);
    direction = ranked[0]?.[0] ?? "none";
  }

  const subCauses = [...new Set(parts.map((p) => p.subCause))].sort();

  return {
    direction,
    // Grouping keeps one sub-cause per group, so this is a single label in
    // practice; joining rather than picking means a regression shows up in the
    // report instead of hiding behind the first meter in the list.
    subCause: subCauses.join("+"),
    aedPerNight,
    aedTotal,
    aedIfBilledUnchecked: unchecked.length > 0 ? unchecked.reduce((a, b) => a + b, 0) : null,
    basis: [...new Set(parts.map((p) => p.basis))],
  };
}
