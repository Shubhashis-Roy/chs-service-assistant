import type { Confidence, Owner, RuleId, Severity } from "./types.ts";

/**
 * The rule table from Appendix 1 of the brief, in code.
 *
 * It lives here, not in a prompt, for two reasons: the cause and the owner for
 * a rule are facts about the business, not something to re-derive every night;
 * and a model that invents a cause is a model that sends the wrong team to the
 * wrong building. Step 2's AI writes the prose around these fields; it does not
 * choose them.
 */

export interface RuleInfo {
  id: RuleId;
  /** Appendix 1, "in plain words". */
  plain: string;
  /** Severity as declared in Appendix 1. The flag file's own value wins. */
  declaredSeverity: Severity;
  /**
   * How specific the rule is about what went wrong. When two rules of equal
   * severity hit the same meter, the more specific one is the headline:
   * "running total is negative" says more than "running total went down".
   */
  specificity: number;
  /** Rules on the same meter that this one already accounts for. */
  explains: RuleId[];
  usualCause: string;
  defaultOwner: Owner;
  defaultConfidence: Confidence;
  /**
   * Set when the rule's usual cause is something decided when the meter was
   * fitted: sensors crossed, a flow sensor in backwards, the wrong
   * configuration loaded. The value names the history that would disprove it -
   * a meter that measured correctly for weeks was not fitted wrong - so the
   * triage can say "it worked before" instead of repeating the textbook cause.
   */
  installationEvidence: "temperature" | "flow" | null;
}

export const RULES: Record<RuleId, RuleInfo> = {
  R1: {
    id: "R1",
    plain: "Running total went down",
    declaredSeverity: "High",
    specificity: 1,
    explains: [],
    usualCause: "the meter was replaced, or the wrong register was read",
    defaultOwner: "site_team",
    defaultConfidence: "medium",
    installationEvidence: null,
  },
  R2: {
    id: "R2",
    plain: "Running total reset to zero",
    declaredSeverity: "High",
    specificity: 2,
    explains: ["R1"],
    usualCause: "the meter was replaced, or its memory was reset",
    defaultOwner: "site_team",
    defaultConfidence: "high",
    installationEvidence: null,
  },
  R3: {
    id: "R3",
    plain: "Running total is negative",
    declaredSeverity: "High",
    specificity: 3,
    explains: ["R1", "R2"],
    usualCause: "a software or decoding error in the reading pipeline",
    defaultOwner: "developer",
    defaultConfidence: "high",
    installationEvidence: null,
  },
  E1: {
    id: "E1",
    plain: "No energy counted although water passed",
    declaredSeverity: "High",
    specificity: 2,
    explains: ["E3"],
    usualCause: "temperature sensors missing, swapped or broken, or a calculator fault",
    defaultOwner: "site_team",
    defaultConfidence: "high",
    installationEvidence: "temperature",
  },
  E2: {
    id: "E2",
    plain: "kWh stopped counting for 3 nights while water flowed",
    declaredSeverity: "High",
    specificity: 1,
    explains: [],
    usualCause: "a sensor or calculator fault that started recently",
    defaultOwner: "site_team",
    defaultConfidence: "high",
    installationEvidence: null,
  },
  E3: {
    id: "E3",
    plain: "Very low kWh for the water used",
    declaredSeverity: "Medium",
    specificity: 1,
    explains: [],
    usualCause: "sensors in the wrong place, or a bypass around the meter",
    defaultOwner: "site_team",
    defaultConfidence: "medium",
    installationEvidence: null,
  },
  E4: {
    id: "E4",
    plain: "Very high kWh for the water used",
    declaredSeverity: "Medium",
    specificity: 1,
    explains: [],
    usualCause: "the return sensor reads too warm, or the meter is set up wrongly",
    defaultOwner: "site_team",
    defaultConfidence: "medium",
    installationEvidence: null,
  },
  E5: {
    id: "E5",
    plain: "Meter's own power does not match flow x temperature difference",
    declaredSeverity: "Medium",
    specificity: 1,
    explains: [],
    usualCause: "wrong meter configuration",
    defaultOwner: "site_team",
    defaultConfidence: "medium",
    installationEvidence: null,
  },
  T1: {
    id: "T1",
    plain: "Temperature outside 4 to 40 C",
    declaredSeverity: "High",
    specificity: 1,
    explains: [],
    usualCause: "a failed or disconnected temperature sensor",
    defaultOwner: "site_team",
    defaultConfidence: "high",
    installationEvidence: null,
  },
  T2: {
    id: "T2",
    plain: "Return colder than supply while water flows",
    declaredSeverity: "High",
    specificity: 2,
    explains: ["E5", "F2"],
    usualCause: "supply and return sensors swapped, or the meter left in heating mode",
    defaultOwner: "site_team",
    defaultConfidence: "high",
    installationEvidence: "temperature",
  },
  T3: {
    id: "T3",
    plain: "Supply water too warm while water flows",
    declaredSeverity: "Medium",
    specificity: 1,
    explains: [],
    usualCause: "on one meter a sensor; across a building, the central plant",
    defaultOwner: "site_team",
    defaultConfidence: "medium",
    installationEvidence: null,
  },
  F1: {
    id: "F1",
    plain: "Water flowing backwards",
    declaredSeverity: "High",
    specificity: 1,
    explains: [],
    usualCause: "the flow sensor was fitted the wrong way round",
    defaultOwner: "site_team",
    defaultConfidence: "high",
    installationEvidence: "flow",
  },
  F2: {
    id: "F2",
    plain: "Water flowing with no temperature difference for 3 nights",
    declaredSeverity: "Low",
    specificity: 1,
    explains: [],
    usualCause: "a valve stuck open, or a failed actuator",
    defaultOwner: "site_team",
    defaultConfidence: "high",
    installationEvidence: null,
  },
  U1: {
    id: "U1",
    plain: "Tonight's use is 4 or more times the unit's usual night",
    declaredSeverity: "Medium",
    specificity: 1,
    explains: [],
    usualCause: "real heavy use, a catch-up after missed nights, or a meter error",
    defaultOwner: "billing_team",
    defaultConfidence: "cannot_tell",
    installationEvidence: null,
  },
  U2: {
    id: "U2",
    plain: "All six values identical to the last readings",
    declaredSeverity: "High",
    specificity: 1,
    explains: [],
    usualCause: "the software resent stored values, or the meter stopped updating",
    defaultOwner: "developer",
    defaultConfidence: "high",
    installationEvidence: null,
  },
};

export const RULE_IDS = Object.keys(RULES) as RuleId[];

export function isRuleId(value: string): value is RuleId {
  return Object.prototype.hasOwnProperty.call(RULES, value);
}

export function ruleInfo(rule: RuleId): RuleInfo {
  return RULES[rule];
}

export function severityRank(severity: Severity): number {
  if (severity === "High") return 3;
  if (severity === "Medium") return 2;
  return 1;
}

export const OWNER_LABELS: Record<Owner, string> = {
  site_team: "Site team",
  developer: "Developer (data pipeline)",
  plant_operator: "Plant operator",
  billing_team: "Billing team",
};
