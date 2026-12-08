/**
 * Part B: morning triage over one night of billing flags.
 *
 * Every type here describes data read from the night's files or derived from
 * them by code. No model writes any of these fields: the arithmetic and the
 * rule table are deterministic, so a number in the summary can always be
 * traced back to a row in the CSVs. Step 2 adds AI-written prose beside the
 * template text; it never replaces a figure.
 */

export type RuleId =
  | "R1" | "R2" | "R3"
  | "E1" | "E2" | "E3" | "E4" | "E5"
  | "T1" | "T2" | "T3"
  | "F1" | "F2"
  | "U1" | "U2";

export type Severity = "High" | "Medium" | "Low";

/** Who fixes it. From Appendix 1: "who does what". */
export type Owner = "site_team" | "developer" | "plant_operator" | "billing_team";

/** cannot_tell is a first-class answer, not a missing value. */
export type Confidence = "high" | "medium" | "low" | "cannot_tell";

/** What the flag does to the bill. */
export type BillDirection = "too_low" | "too_high" | "held" | "none";

export type Urgency = "today" | "this_week" | "scheduled" | "monitor";

/** How sure we are that the meters in a group share one cause. */
export type SharedCause = "probable" | "possible" | "none";

export type GroupKind = "shared_cause" | "separate_faults_one_visit";

// --- rows as they come out of the night's files -----------------------------

export interface FlagRow {
  flagId: string;
  night: string;
  buildingId: string;
  buildingName: string;
  unit: string;
  floor: number;
  meterId: string;
  rule: RuleId;
  severity: Severity;
  message: string;
  nightsInARow: number;
  firstFlaggedNight: string;
  supplyC: number | null;
  returnC: number | null;
  flowM3h: number | null;
  powerKw: number | null;
  coolingKwh: number | null;
  volumeM3: number | null;
}

export interface MeterRow {
  meterId: string;
  buildingId: string;
  unit: string;
  floor: number;
  unitType: string;
  gatewayId: string;
  installed: string;
  typicalKwhPerNight: number;
}

export interface ReadingRow {
  meterId: string;
  night: string;
  coolingKwh: number | null;
  volumeM3: number | null;
  flowM3h: number | null;
  powerKw: number | null;
  supplyC: number | null;
  returnC: number | null;
}

export interface BuildingRow {
  buildingId: string;
  buildingName: string;
  floors: number;
  metersChecked: number;
}

export interface CalloutRow {
  night: string;
  buildingId: string;
  buildingName: string;
  rule: RuleId;
  metersFlagged: number;
  metersChecked: number;
  line: string;
}

export interface Tariff {
  currency: string;
  perKwh: number;
  conversionConstant: number;
  typicalDeltaTC: number;
  label: string;
}

export interface NightData {
  night: string;
  dir: string;
  flags: FlagRow[];
  meters: MeterRow[];
  readings: ReadingRow[];
  buildings: BuildingRow[];
  callouts: CalloutRow[];
  tariff: Tariff;
  /** Anything the loader had to decide or skip, repeated in the summary. */
  notes: string[];
}

// --- meter level ------------------------------------------------------------

export interface AlsoFlagged {
  rule: RuleId;
  severity: Severity;
  message: string;
  /** Set when a more specific rule on the same meter explains this one. */
  explainedByPrimary: boolean;
}

/**
 * One meter, after its (possibly several) flag rows have been merged.
 * `increment` is the kWh the running total moved since the previous reading we
 * actually have, which is not always last night: `gapNights` says how many
 * nights that covers.
 */
export interface MeterCase {
  meterId: string;
  buildingId: string;
  buildingName: string;
  unit: string;
  floor: number;
  unitType: string;
  gatewayId: string;
  installed: string;
  night: string;

  primaryRule: RuleId;
  primarySeverity: Severity;
  primaryMessage: string;
  alsoFlagged: AlsoFlagged[];

  nightsInARow: number;
  firstFlaggedNight: string;

  /** Baseline for every money figure: meters.csv typical_kwh_per_night. */
  typicalKwhPerNight: number;

  previousNight: string | null;
  /** Nights covered by `incrementKwh`. 1 is normal; more means missed nights. */
  gapNights: number;
  incrementKwh: number | null;
  /** incrementKwh spread over gapNights, so it can be compared with typical. */
  incrementPerNight: number | null;

  daysSinceInstall: number | null;
  recentlyInstalled: boolean;
  /** Readings we hold from before firstFlaggedNight. */
  priorNightsSeen: number;
  /** Of those, how many had the return water warmer than the supply, as it should be. */
  priorNormalNights: number;
  /** Readings we hold from before firstFlaggedNight that recorded a flow rate. */
  priorFlowNightsSeen: number;
  /** Of those, how many had water running the right way through the meter. */
  priorForwardFlowNights: number;
  /** Fingerprint of the anomaly itself, e.g. an R1 drop of exactly 450.0 kWh. */
  signature: string | null;
}

// --- money ------------------------------------------------------------------

export interface MeterMoney {
  meterId: string;
  direction: BillDirection;
  /**
   * Which arm of a rule this meter fell down. Two meters on the same rule can
   * need different work and different money (a U1 that caught up after missed
   * nights against a U1 nobody can explain), so this is part of what keeps
   * them out of the same group.
   */
  subCause: string;
  /** False when the data explains the flag away and the bill is already right. */
  requiresAction: boolean;
  aedPerNight: number;
  aedTotal: number;
  /** R1/R2/R3 only: what the bill would be if tonight's figure were billed. */
  aedIfBilledUnchecked: number | null;
  basis: string;
}

export interface GroupMoney {
  direction: BillDirection;
  subCause: string;
  aedPerNight: number;
  aedTotal: number;
  aedIfBilledUnchecked: number | null;
  /** One line per distinct way a figure in this group was worked out. */
  basis: string[];
}

// --- groups and work orders -------------------------------------------------

export interface WorkOrder {
  owner: Owner;
  title: string;
  whatToCheck: string[];
  where: string;
  whyItMatters: string;
  urgency: Urgency;
  /** "template" now; Step 2 writes "ai" when a model drafts the prose. */
  textSource: "template" | "ai";
  /** Nothing is sent. A person approves, edits or rejects each draft. */
  status: "draft";
}

export interface TriageGroup {
  id: string;
  kind: GroupKind;
  sharedCause: SharedCause;
  buildingId: string;
  buildingName: string;
  rule: RuleId;
  severity: Severity;
  meterIds: string[];
  meterCount: number;
  floors: number[];
  /** Why these meters were put together, in plain words. */
  links: string[];
  /** Set when the dashboard's own call-out does not match this group. */
  calloutNote: string | null;
  cause: string;
  confidence: Confidence;
  confidenceReason: string;
  owner: Owner;
  urgency: Urgency;
  /** The scoring behind the urgency, kept for the audit trail. Not shown to a
   *  reviewer: see wording.ts for the sentence they read instead. */
  urgencyReason: string;
  /** Longest unbroken run of flagged nights in the group. 1 means tonight. */
  nightsRunning: number;
  money: GroupMoney;
  /** Context that does not change the bill, e.g. the cooling shortfall on T3. */
  notes: string[];
  /**
   * The same cause in plain prose, written by the model in Step 2 and checked
   * against this group's facts. null when the model was off, unavailable or
   * said something the check would not accept; `cause` above is always there.
   */
  causeText: string | null;
  /** Where the prose came from. The figures are code's either way. */
  textSource: "template" | "ai";
  /**
   * The title the model wrote, kept and not used.
   *
   * A list is scanned, not read: every row has to say building, rule and size
   * in the same order, or a reviewer has to parse each line to compare two.
   * The model writes a better sentence and a worse column, so the title stays
   * the one code builds, for an AI group exactly as for a template one. This
   * field is here so the model's version is still in the record.
   */
  ai_title_unused: string | null;
  /** Why a draft was rejected, or that a correction was accepted. */
  textNotes: string[];
  workOrder: WorkOrder;
  rank: number;
}

/** What the AI writing pass did, so the run can be read back afterwards. */
export interface TextStats {
  enabled: boolean;
  /** Fingerprint of the Part B prompt set that wrote the text. */
  promptVersion: string | null;
  model: string | null;
  groupsAi: number;
  groupsTemplate: number;
  summarySource: "ai" | "template";
  summaryParagraph: string | null;
  /** LLM calls made, including correction attempts. */
  calls: number;
  corrections: number;
  /** One line per fallback, in the summary so a reader knows what was dropped. */
  notes: string[];
}

export interface DirectionTotal {
  aedPerNight: number;
  aedTotal: number;
  groups: number;
  meters: number;
}

/**
 * A flag the data explains away. It belongs in the morning summary so that
 * nobody chases it, but it is not a job and nobody is sent anywhere.
 */
export interface InfoNote {
  id: string;
  buildingId: string;
  buildingName: string;
  rule: RuleId;
  meterIds: string[];
  meterCount: number;
  headline: string;
  detail: string;
  basis: string[];
}

export interface TriageReport {
  night: string;
  generatedAt: string;
  runId: string;
  source: string;
  tariff: Tariff;
  assumptions: string[];
  totals: {
    flagRows: number;
    meters: number;
    groups: number;
    infoNotes: number;
    noBillEffectGroups: number;
    /**
     * Money is only ever totalled inside one direction. Revenue we are not
     * billing, revenue we cannot bill yet and money we may have to give back
     * are three different conversations; one combined figure would answer none
     * of them.
     */
    byDirection: Record<BillDirection, DirectionTotal>;
    /** R1/R2/R3 only: what tonight's figures would bill if nobody checked. */
    aedIfBilledUnchecked: number | null;
  };
  inputNotes: string[];
  /** Step 2: whether a model wrote any of the prose, and what it cost. */
  text: TextStats;
  groups: TriageGroup[];
  /** Flags that need no action, kept visible so they are not chased twice. */
  infoNotes: InfoNote[];
  meters: MeterCase[];
  money: MeterMoney[];
  calloutChecks: string[];
}
