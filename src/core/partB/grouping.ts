import { RECENTLY_INSTALLED_DAYS, daysBetween } from "./meterLevel.ts";
import type { CalloutRow, MeterCase, RuleId, SharedCause } from "./types.ts";

/**
 * Step 2 of the triage: put meters that probably share one cause together.
 *
 * The unit of grouping is building + primary rule, because a work order goes to
 * one building and describes one fault. Inside that, meters are linked when
 * they share something physical or temporal, and the groups are the connected
 * components of those links. Connected components, rather than a cluster
 * score, so that every group can be explained to a dispatcher in one sentence:
 * "these are on the same gateway", "these were installed the same week".
 */

export const INSTALL_WINDOW_DAYS = 7;
export const FIRST_FLAGGED_WINDOW_NIGHTS = 1;
/** At or above this many meters, one cause is more likely than several faults. */
export const SHARED_CAUSE_MIN_METERS = 3;

export type LinkKind =
  | "gateway"
  | "install_window"
  | "both_recently_installed"
  | "signature"
  | "first_flagged";

export interface Component {
  buildingId: string;
  buildingName: string;
  rule: RuleId;
  meterIds: string[];
  linkKinds: LinkKind[];
  links: string[];
  sharedCause: SharedCause;
  calloutNote: string | null;
}

export function linkReasons(a: MeterCase, b: MeterCase): LinkKind[] {
  const kinds: LinkKind[] = [];

  if (a.gatewayId !== "" && a.gatewayId === b.gatewayId) kinds.push("gateway");

  const installGap =
    a.installed !== "" && b.installed !== "" ? daysBetween(a.installed, b.installed) : null;
  if (installGap !== null && Math.abs(installGap) <= INSTALL_WINDOW_DAYS) {
    kinds.push("install_window");
  }

  if (a.recentlyInstalled && b.recentlyInstalled) kinds.push("both_recently_installed");

  if (a.signature !== null && a.signature === b.signature) kinds.push("signature");

  // A flag that is new tonight has tonight's date by definition, so sharing it
  // says nothing: on a busy night it would link every fresh flag in a building
  // into one invented fault. Only a flag that has been running links on timing.
  const bothRunning = a.nightsInARow > 1 && b.nightsInARow > 1;
  const flaggedGap = daysBetween(a.firstFlaggedNight, b.firstFlaggedNight);
  if (bothRunning && flaggedGap !== null && Math.abs(flaggedGap) <= FIRST_FLAGGED_WINDOW_NIGHTS) {
    kinds.push("first_flagged");
  }

  return kinds;
}

function connectedComponents(cases: MeterCase[]): { members: MeterCase[]; kinds: LinkKind[] }[] {
  const parent = cases.map((_, i) => i);
  const find = (i: number): number => {
    let root = i;
    while (parent[root] !== root) root = parent[root] ?? root;
    return root;
  };
  const union = (i: number, j: number): void => {
    const a = find(i);
    const b = find(j);
    if (a !== b) parent[b] = a;
  };

  const kindsByRoot = new Map<number, Set<LinkKind>>();
  const edges: { i: number; j: number; kinds: LinkKind[] }[] = [];

  for (let i = 0; i < cases.length; i += 1) {
    for (let j = i + 1; j < cases.length; j += 1) {
      const a = cases[i];
      const b = cases[j];
      if (!a || !b) continue;
      const kinds = linkReasons(a, b);
      if (kinds.length > 0) {
        union(i, j);
        edges.push({ i, j, kinds });
      }
    }
  }

  for (const edge of edges) {
    const root = find(edge.i);
    const set = kindsByRoot.get(root) ?? new Set<LinkKind>();
    for (const kind of edge.kinds) set.add(kind);
    kindsByRoot.set(root, set);
  }

  const byRoot = new Map<number, MeterCase[]>();
  cases.forEach((item, i) => {
    const root = find(i);
    const list = byRoot.get(root) ?? [];
    list.push(item);
    byRoot.set(root, list);
  });

  return [...byRoot.entries()].map(([root, members]) => ({
    members,
    kinds: [...(kindsByRoot.get(root) ?? new Set<LinkKind>())],
  }));
}

function describeLinks(members: MeterCase[], kinds: LinkKind[]): string[] {
  const out: string[] = [];

  if (kinds.includes("gateway")) {
    const counts = new Map<string, number>();
    for (const m of members) {
      if (m.gatewayId === "") continue;
      counts.set(m.gatewayId, (counts.get(m.gatewayId) ?? 0) + 1);
    }
    const shared = [...counts.entries()].filter(([, n]) => n > 1).sort();
    if (shared.length > 0) {
      out.push(
        `same communications gateway: ${shared
          .map(([id, n]) => `${id} (${n} meters)`)
          .join(", ")}`,
      );
    }
  }

  if (kinds.includes("install_window")) {
    const dates = members.map((m) => m.installed).filter((d) => d !== "").sort();
    const first = dates[0];
    const last = dates[dates.length - 1];
    if (first !== undefined && last !== undefined) {
      // The link fired on a pair, which does not mean the whole group went in
      // the same week. Saying "the same batch" of meters two years apart would
      // be the grouping flattering itself.
      const span = daysBetween(first, last) ?? 0;
      out.push(
        first === last
          ? `all installed on ${first}`
          : span <= INSTALL_WINDOW_DAYS
            ? `installed in the same batch, ${first} to ${last}`
            : `some installed within ${INSTALL_WINDOW_DAYS} days of each other ` +
              `(the group as a whole spans ${first} to ${last})`,
      );
    }
  }

  if (kinds.includes("both_recently_installed")) {
    const n = members.filter((m) => m.recentlyInstalled).length;
    out.push(`${n} of them installed in the last ${RECENTLY_INSTALLED_DAYS} days`);
  }

  if (kinds.includes("signature")) {
    const signatures = [...new Set(members.map((m) => m.signature).filter((s): s is string => s !== null))];
    out.push(`identical anomaly on each meter: ${signatures.join("; ")}`);
  }

  if (kinds.includes("first_flagged")) {
    const nights = members.map((m) => m.firstFlaggedNight).sort();
    const first = nights[0];
    const last = nights[nights.length - 1];
    if (first !== undefined && last !== undefined) {
      const span = daysBetween(first, last) ?? 0;
      out.push(
        first === last
          ? `all first flagged on ${first}`
          : span <= FIRST_FLAGGED_WINDOW_NIGHTS
            ? `first flagged within a night of each other, ${first} and ${last}`
            : `first flagged in an unbroken run of nights, ${first} to ${last}: ` +
              `each meter started within a night of another, not all on one night`,
      );
    }
  }

  // Said plainly, because a run of dates is the weakest link we accept and a
  // reviewer should be able to see when it is the only one holding a group up.
  if (kinds.length === 1 && kinds[0] === "first_flagged" && members.length > 1) {
    out.push("nothing else links these meters: on its own, the timing is weak evidence");
  }

  return out;
}

export interface GroupingResult {
  components: Component[];
  calloutChecks: string[];
}

export interface GroupingOptions {
  /** Which team a lone meter belongs to, so leftover singletons of the same
   *  building, rule and owner become one visit. */
  ownerForSingleton: (item: MeterCase) => string;
  /**
   * What the flag costs and which arm of the rule it fell down. Meters that
   * differ here never share a group: one work order cannot say "hold the bill"
   * and "the bill is fine" at the same time, and a reviewer approving it would
   * be approving two different decisions at once.
   */
  outcomeOf: (item: MeterCase) => string;
}

export function buildComponents(
  cases: MeterCase[],
  callouts: CalloutRow[],
  options: GroupingOptions,
): GroupingResult {
  const { ownerForSingleton, outcomeOf } = options;

  const buckets = new Map<string, MeterCase[]>();
  for (const item of cases) {
    const key = `${item.buildingId}|${item.primaryRule}|${outcomeOf(item)}`;
    const list = buckets.get(key) ?? [];
    list.push(item);
    buckets.set(key, list);
  }

  const components: Component[] = [];
  const singletons: MeterCase[] = [];
  const calloutChecks: string[] = [];

  for (const [key, bucket] of [...buckets.entries()].sort()) {
    const parts = key.split("|");
    const buildingId = parts[0] ?? "";
    const rule = (parts[1] ?? "") as RuleId;
    const buildingName = bucket[0]?.buildingName ?? buildingId;
    const callout = callouts.find((c) => c.buildingId === buildingId && c.rule === rule) ?? null;

    const found = connectedComponents(bucket);
    found.sort((a, b) => b.members.length - a.members.length);

    for (const { members, kinds } of found) {
      const sorted = [...members].sort((a, b) => a.meterId.localeCompare(b.meterId));

      if (sorted.length === 1) {
        const only = sorted[0];
        if (only) singletons.push(only);
        continue;
      }

      const matchesCallout = callout !== null;
      const sharedCause: SharedCause =
        sorted.length >= SHARED_CAUSE_MIN_METERS || matchesCallout ? "probable" : "possible";

      components.push({
        buildingId,
        buildingName,
        rule,
        meterIds: sorted.map((m) => m.meterId),
        linkKinds: kinds,
        links: describeLinks(sorted, kinds),
        sharedCause,
        calloutNote:
          callout === null
            ? null
            : callout.metersFlagged === sorted.length
              ? `Matches the dashboard call-out: ${callout.line}`
              : `The dashboard call-out counts ${callout.metersFlagged} meters on ${rule}; ` +
                `this group holds ${sorted.length}.`,
      });
    }

  }

  // Leftover singletons: separate faults, but one trip to the building.
  const byVisit = new Map<string, MeterCase[]>();
  for (const item of singletons) {
    const key = `${item.buildingId}|${item.primaryRule}|${outcomeOf(item)}|${ownerForSingleton(item)}`;
    const list = byVisit.get(key) ?? [];
    list.push(item);
    byVisit.set(key, list);
  }

  for (const [key, members] of [...byVisit.entries()].sort()) {
    const parts = key.split("|");
    const sorted = [...members].sort((a, b) => a.meterId.localeCompare(b.meterId));
    const buildingId = parts[0] ?? "";
    const rule = (parts[1] ?? "") as RuleId;
    const callout = callouts.find((c) => c.buildingId === buildingId && c.rule === rule) ?? null;
    components.push({
      buildingId,
      buildingName: sorted[0]?.buildingName ?? buildingId,
      rule,
      meterIds: sorted.map((m) => m.meterId),
      linkKinds: [],
      links:
        sorted.length === 1
          ? ["a single meter: nothing links it to another fault tonight"]
          : [
              `${sorted.length} unrelated faults of the same kind in one building: ` +
                `one visit, separate repairs`,
            ],
      sharedCause: "none",
      calloutNote:
        callout === null
          ? null
          : `The dashboard counts ${callout.metersFlagged} meters on ${rule} in this ` +
            `building. Nothing links ${sorted.length === 1 ? "this meter" : `these ${sorted.length} meters`} ` +
            `to that group, so it is carried separately.`,
    });
  }

  for (const callout of callouts) {
    calloutChecks.push(describeCalloutCheck(callout, components, cases));
  }

  return { components, calloutChecks };
}

/**
 * The dashboard already prints a line when one rule hits more than 10% of a
 * building. Where the grouping disagrees with that count, the report says so
 * and says why, rather than quietly presenting a different number.
 */
function describeCalloutCheck(
  callout: CalloutRow,
  components: Component[],
  allCases: MeterCase[],
): string {
  const mine = components.filter(
    (c) => c.buildingId === callout.buildingId && c.rule === callout.rule,
  );
  const largest = mine.reduce((best, item) => Math.max(best, item.meterIds.length), 0);

  if (mine.length === 1 && callout.metersFlagged === largest) {
    return (
      `${callout.buildingId} ${callout.rule}: dashboard says ${callout.metersFlagged} meters, ` +
      `grouping agrees (one group of ${largest}).`
    );
  }

  const headlined = new Set(mine.flatMap((c) => c.meterIds));
  // Meters the dashboard counted under this rule but we headline differently,
  // because a worse rule on the same meter took over.
  const movedAway = allCases.filter(
    (item) =>
      item.buildingId === callout.buildingId &&
      !headlined.has(item.meterId) &&
      item.alsoFlagged.some((also) => also.rule === callout.rule),
  );

  const pieces: string[] = [
    `${callout.buildingId} ${callout.rule}: dashboard says ${callout.metersFlagged} meters; ` +
      `grouping produced ${mine.length} group(s), the largest holding ${largest}.`,
  ];

  if (movedAway.length > 0) {
    pieces.push(
      `${movedAway.length} meter(s) moved to a worse rule on the same meter: ` +
        movedAway.map((m) => `${m.meterId} (${m.primaryRule})`).join(", "),
    );
  }

  const outlierIds = new Set(
    mine.filter((c) => c.meterIds.length < largest).flatMap((c) => c.meterIds),
  );
  const outliers = allCases.filter((m) => outlierIds.has(m.meterId));
  if (outliers.length > 0) {
    pieces.push(
      `not linked to the main group: ` +
        outliers
          .map(
            (m) =>
              `${m.meterId} (gateway ${m.gatewayId || "unknown"}, first flagged ${m.firstFlaggedNight})`,
          )
          .join(", "),
    );
  }

  return pieces.join(" ");
}
