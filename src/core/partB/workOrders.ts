import { round2 } from "./money.ts";
import type { GroupMoney, MeterCase, Owner, RuleId, SharedCause, Tariff, Urgency, WorkOrder } from "./types.ts";

/**
 * Step 5 of the triage: the draft a person reads.
 *
 * These are templates, filled from fields the code worked out. Every meter id,
 * floor and figure in the text came from a CSV column, so the draft cannot name
 * a meter that was not flagged or a number nobody calculated. Step 2 will put a
 * model in front of this to write the same thing in better English; when the
 * model is unavailable, or says something the checks do not like, this is what
 * goes out instead.
 */

/** Long lists of meter ids help nobody on a phone; the full list is in the JSON. */
const MAX_METERS_IN_TEXT = 12;

function checksFor(rule: RuleId, owner: Owner, sharedSignature: boolean): string[] {
  switch (rule) {
    case "R1":
      return sharedSignature && owner === "developer"
        ? [
            "Compare last night's raw payload with the stored reading for each meter listed.",
            "Check the decoder for a register rollover, a unit change or a wrong register index.",
            "Confirm no meter was physically replaced before any bill is corrected.",
          ]
        : [
            "Read the register on site and record the old and the new value.",
            "Confirm whether the meter was replaced, and on what date.",
            "If nothing was replaced, hand it to the developer: the pipeline may be reading the wrong register.",
          ];
    case "R2":
      return [
        "Record the old and the new reading, with photographs of both.",
        "Confirm the replacement date so billing can split the month correctly.",
        "Give the figures to the billing team before the next billing run.",
      ];
    case "R3":
      return [
        "Trace the negative value back through the decoder to the raw payload.",
        "Check for a signed/unsigned mix-up or a counter rollover.",
        "Quarantine the reading so it cannot reach a bill while this is open.",
      ];
    case "E1":
      return [
        "Check both temperature sensors are fitted, in the correct pockets and the right way round.",
        "Check the sensor cable is landed at the calculator.",
        "Re-commission the meter and confirm the energy register starts moving.",
      ];
    case "E2":
      return [
        "Check the temperature sensors and the calculator on the meter.",
        "Confirm when the energy register last moved and what changed around that date.",
        "Replace the calculator if water is flowing and energy still does not count.",
      ];
    case "E3":
      return [
        "Check the sensors are in the correct pockets: supply in supply, return in return.",
        "Look for a bypass around the fan coil unit.",
        "Compare the meter's temperature difference against a hand-held reading.",
      ];
    case "E4":
      return [
        "Check the return sensor's placement and calibration.",
        "Check the meter's configured pipe size and pulse value.",
        "Hold any credit until the configuration has been confirmed on site.",
      ];
    case "E5":
      return [
        "Check the meter's configuration: pipe size, pulse value and units.",
        "Compare the meter's own power figure against flow times temperature difference on site.",
      ];
    case "T1":
      return [
        "Check the sensor is plugged in and undamaged. A reading of 120 C usually means an unplugged sensor.",
        "Replace the sensor and confirm readings come back inside 4 to 40 C.",
      ];
    case "T2":
      return [
        "Check the supply and return sensors are in the correct pockets.",
        "Check the meter is not configured in heating mode.",
        "Ask what work was carried out on this riser around the night the flag started.",
      ];
    case "T3":
      return owner === "plant_operator"
        ? [
            "Check the chilled water supply temperature leaving the plant.",
            "Check chiller staging, the set point and any open bypass valve.",
            "Confirm the secondary pumps are running as designed.",
          ]
        : [
            "Check the supply temperature sensor and its pocket on this meter.",
            "Compare against a neighbouring meter on the same riser.",
          ];
    case "F1":
      return [
        "Check the flow sensor orientation against the arrow on the meter body.",
        "Refit it the right way round and confirm the flow reads positive.",
      ];
    case "F2":
      return [
        "Check the control valve and actuator on the fan coil unit.",
        "Confirm the valve closes when the flat is calling for no cooling.",
        "No bill change here: the waste is pump and chiller energy, not the resident's kWh.",
      ];
    case "U1":
      return [
        "Check Dashboard 1 for missed nights on this meter first.",
        "If no nights were missed, compare the jump against the flat's own history before raising a credit.",
        "Do not send a field visit on this flag alone.",
      ];
    case "U2":
      return [
        "Check whether the gateway is polling the meters or replaying its cache.",
        "Check the gateway's last successful poll and its firmware version.",
        "Only send a site visit once the pipeline has been confirmed clean.",
      ];
    default:
      return ["Check the meter against the rule that flagged it."];
  }
}

function whereLine(buildingName: string, members: MeterCase[]): string {
  const floors = [...new Set(members.map((m) => m.floor))].sort((a, b) => a - b);
  const floorText =
    floors.length === 0
      ? ""
      : floors.length === 1
        ? `floor ${floors[0]}`
        : `floors ${floors[0]} to ${floors[floors.length - 1]}`;

  const ids = members.map((m) => m.meterId);
  const shown = ids.slice(0, MAX_METERS_IN_TEXT).join(", ");
  const rest = ids.length - MAX_METERS_IN_TEXT;
  const idText = rest > 0 ? `${shown} and ${rest} more` : shown;

  const units = members
    .slice(0, MAX_METERS_IN_TEXT)
    .map((m) => m.unit)
    .filter((u) => u !== "");

  return [
    buildingName,
    floorText,
    units.length > 0 ? `unit(s) ${units.join(", ")}${rest > 0 ? " and more" : ""}` : "",
    `meter(s) ${idText}`,
  ]
    .filter((part) => part !== "")
    .join(", ");
}

function whyLine(money: GroupMoney, members: MeterCase[], tariff: Tariff): string {
  const count = members.length;
  const perNight = `${tariff.currency} ${round2(money.aedPerNight).toFixed(2)}`;
  const total = `${tariff.currency} ${round2(money.aedTotal).toFixed(2)}`;
  const across = `across ${count} meter${count === 1 ? "" : "s"}`;

  const head =
    money.direction === "held"
      ? `${perNight} a night ${across} cannot be billed until this is fixed; ${total} so far.`
      : money.direction === "too_low"
        ? `We are under-billing about ${perNight} a night ${across}; ${total} so far.`
        : money.direction === "too_high"
          ? `Residents are being over-billed about ${perNight} a night ${across}; ${total} so far, ` +
            `which becomes a dispute and a credit if it stands.`
          : `No effect on the bill ${across}.`;

  const unchecked =
    money.aedIfBilledUnchecked === null
      ? ""
      : ` If tonight's figures were billed unchecked they would come to ` +
        `${tariff.currency} ${round2(money.aedIfBilledUnchecked).toFixed(2)}.`;

  return `${head}${unchecked}`;
}

export function draftWorkOrder(args: {
  buildingName: string;
  rule: RuleId;
  owner: Owner;
  urgency: Urgency;
  members: MeterCase[];
  money: GroupMoney;
  tariff: Tariff;
  sharedCause: SharedCause;
  sharedSignature: boolean;
  cause: string;
}): WorkOrder {
  const { buildingName, rule, owner, members } = args;
  const count = members.length;

  const scope =
    args.sharedCause === "probable"
      ? `${count} meters, one likely cause`
      : args.sharedCause === "possible"
        ? `${count} meters, possibly one cause`
        : count === 1
          ? `1 meter`
          : `${count} meters, separate faults`;

  return {
    owner,
    title: `${buildingName}: ${rule} - ${headline(rule, owner)} (${scope})`,
    whatToCheck: checksFor(rule, owner, args.sharedSignature),
    where: whereLine(buildingName, members),
    whyItMatters: `${args.cause} ${whyLine(args.money, members, args.tariff)}`,
    urgency: args.urgency,
    textSource: "template",
    status: "draft",
  };
}

function headline(rule: RuleId, owner: Owner): string {
  switch (rule) {
    case "R1": return owner === "developer" ? "identical losses in the reading pipeline" : "running total went backwards";
    case "R2": return "meter reset to zero";
    case "R3": return "negative running total";
    case "E1": return "meter counting no energy";
    case "E2": return "energy register stopped";
    case "E3": return "energy far too low for the water used";
    case "E4": return "energy far too high for the water used";
    case "E5": return "meter power does not match flow and temperature";
    case "T1": return "temperature sensor out of range";
    case "T2": return "return water colder than supply";
    case "T3": return owner === "plant_operator" ? "chilled water supply too warm" : "supply temperature reading too warm";
    case "F1": return "water flowing backwards";
    case "F2": return "valve not closing";
    case "U1": return "unusually high use";
    case "U2": return "readings not refreshing";
    default: return "flagged meter";
  }
}
