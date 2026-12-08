import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { writeReport } from "../src/core/partB/report.ts";
import {
  buildView,
  listNights,
  loadView,
  matchesFilter,
  readReview,
  readTriage,
  recordDecision,
  ReviewError,
  workOrderText,
} from "../src/core/partB/review.ts";
import { runTriage } from "../src/core/partB/triage.ts";
import type { TriageReport } from "../src/core/partB/types.ts";
import { createNullLogger } from "../src/core/shared/logger.ts";
import { twoJobNight } from "./helpers/partB.ts";

/**
 * Step 3: the review step, without a browser.
 *
 * The page is a thin layer over this file, so everything worth proving is
 * provable here: that a decision is recorded, that an edit keeps the draft it
 * replaced, that a rejection without a reason is refused, that the history
 * only ever grows, and that re-running the triage does not quietly throw a
 * night's decisions away.
 */

const NIGHT = "2026-11-26";

/** A real triage report on disk, in a throwaway data root. */
function triaged(): { root: string; report: TriageReport } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "chs-review-"));
  const report = runTriage({
    dir: twoJobNight(),
    logger: createNullLogger(),
    now: new Date("2026-11-26T04:00:00Z"),
  });
  writeReport(root, report);
  return { root, report };
}

function at(minute: number): Date {
  return new Date(`2026-11-26T05:${String(minute).padStart(2, "0")}:00Z`);
}

describe("recording a decision", () => {
  it("approves a draft without sending anything", () => {
    const { root, report } = triaged();
    const target = report.groups[0]!;

    const { decision, view } = recordDecision(root, NIGHT, {
      groupId: target.id,
      action: "approve",
      reviewer: "Aisha",
      now: at(10),
    });

    expect(decision.status).toBe("approved");
    expect(decision.reviewer).toBe("Aisha");
    expect(decision.at).toBe("2026-11-26T05:10:00.000Z");

    const row = view.groups.find((group) => group.id === target.id)!;
    expect(row.status).toBe("approved");
    expect(row.statusLabel).toBe("approved - not sent");
    expect(view.counts.approved).toBe(1);
    expect(view.counts.pending).toBe(view.groups.length - 1);

    // The triage is the machine's account of the night and is left alone.
    const onDisk = fs.readFileSync(path.join(root, NIGHT, "triage.json"), "utf8");
    expect(JSON.parse(onDisk)).toEqual(JSON.parse(JSON.stringify(report)));
  });

  it("keeps the original draft when the text is edited", () => {
    const { root, report } = triaged();
    const target = report.groups[0]!;
    const original = workOrderText(target);

    const { decision } = recordDecision(root, NIGHT, {
      groupId: target.id,
      action: "edit",
      reviewer: "Aisha",
      text: `${original}\n- Take the riser key from the guard desk.`,
      now: at(11),
    });

    expect(decision.status).toBe("edited_approved");
    expect(decision.originalText).toBe(original);
    expect(decision.editedText).toContain("riser key");
    // The draft itself is untouched; the edit lives beside it.
    expect(readTriage(root, NIGHT).groups[0]!.workOrder.title).toBe(target.workOrder.title);
  });

  it("refuses a rejection with no reason", () => {
    const { root, report } = triaged();
    const target = report.groups[0]!;

    expect(() =>
      recordDecision(root, NIGHT, {
        groupId: target.id,
        action: "reject",
        reviewer: "Aisha",
        reason: "   ",
      }),
    ).toThrow(ReviewError);

    // And nothing was written: a refused decision is not a decision.
    expect(readReview(root, NIGHT).history).toHaveLength(0);
  });

  it("refuses a decision on a job that is not in this night's triage", () => {
    const { root } = triaged();

    expect(() =>
      recordDecision(root, NIGHT, {
        groupId: "BLK-Z-R1-9",
        action: "approve",
        reviewer: "Aisha",
      }),
    ).toThrow(/no job "BLK-Z-R1-9"/i);
    expect(readReview(root, NIGHT).history).toHaveLength(0);
  });

  it("refuses an unnamed reviewer and an empty edit", () => {
    const { root, report } = triaged();
    const target = report.groups[0]!;

    expect(() =>
      recordDecision(root, NIGHT, { groupId: target.id, action: "approve", reviewer: " " }),
    ).toThrow(/your name/i);
    expect(() =>
      recordDecision(root, NIGHT, {
        groupId: target.id,
        action: "edit",
        reviewer: "Aisha",
        text: "",
      }),
    ).toThrow(ReviewError);
  });
});

describe("the history", () => {
  it("keeps every decision when one is changed", () => {
    const { root, report } = triaged();
    const target = report.groups[0]!;

    recordDecision(root, NIGHT, {
      groupId: target.id,
      action: "approve",
      reviewer: "Aisha",
      now: at(10),
    });
    const second = recordDecision(root, NIGHT, {
      groupId: target.id,
      action: "reject",
      reviewer: "Omar",
      reason: "The meter was swapped last week; this is the old register.",
      now: at(20),
    });

    const history = readReview(root, NIGHT).history;
    expect(history).toHaveLength(2);
    // The first decision is still there, unchanged, with its own name and time.
    expect(history[0]).toMatchObject({
      seq: 1,
      action: "approve",
      reviewer: "Aisha",
      at: "2026-11-26T05:10:00.000Z",
    });
    expect(history[1]).toMatchObject({ seq: 2, action: "reject", reviewer: "Omar" });

    // The status is the last word, not the first.
    const row = second.view.groups.find((group) => group.id === target.id)!;
    expect(row.status).toBe("rejected");
    expect(row.decision?.reason).toContain("old register");
  });
});

describe("re-running the triage", () => {
  it("keeps decisions for groups that are still there", () => {
    const { root, report } = triaged();
    const target = report.groups[0]!;
    recordDecision(root, NIGHT, {
      groupId: target.id,
      action: "approve",
      reviewer: "Aisha",
      now: at(10),
    });

    // The same night, triaged again from the same files: triage.json is
    // rewritten, review.json is not.
    const again = runTriage({
      dir: twoJobNight(),
      logger: createNullLogger(),
      now: new Date("2026-11-27T04:00:00Z"),
    });
    writeReport(root, again);

    const view = loadView(root)!;
    expect(view.generatedAt).toBe(again.generatedAt);
    expect(view.groups.find((group) => group.id === target.id)?.status).toBe("approved");
    expect(view.counts.approved).toBe(1);
    expect(view.orphanedDecisions).toBe(0);
  });

  it("puts a group back to pending when its id is no longer in the triage", () => {
    const { root, report } = triaged();
    const target = report.groups[0]!;
    recordDecision(root, NIGHT, {
      groupId: target.id,
      action: "approve",
      reviewer: "Aisha",
      now: at(10),
    });

    // A night whose grouping came out differently: same job, new id.
    const renamed: TriageReport = {
      ...report,
      groups: report.groups.map((group) =>
        group.id === target.id ? { ...group, id: `${group.id}-split` } : group,
      ),
    };
    writeReport(root, renamed);

    const view = loadView(root)!;
    expect(view.groups.every((group) => group.status === "pending")).toBe(true);
    // The decision is not deleted - it is kept, and counted as no longer joined.
    expect(view.orphanedDecisions).toBe(1);
    expect(readReview(root, NIGHT).history).toHaveLength(1);
  });
});

describe("the list the page draws", () => {
  it("offers the nights that have a triage, newest first", () => {
    const { root, report } = triaged();
    writeReport(root, { ...report, night: "2026-11-20" });
    writeReport(root, { ...report, night: "2026-12-01" });

    expect(listNights(root)).toEqual(["2026-12-01", NIGHT, "2026-11-20"]);
    expect(loadView(root)?.night).toBe("2026-12-01");
    expect(loadView(root, NIGHT)?.night).toBe(NIGHT);
  });

  it("has nothing to show before the first triage run", () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), "chs-review-empty-"));
    expect(listNights(empty)).toEqual([]);
    expect(loadView(empty)).toBeNull();
    expect(() => loadView(empty, NIGHT)).toThrow(/npm run triage/);
  });

  it("filters by owner and by status", () => {
    const { root, report } = triaged();
    const target = report.groups[0]!;
    const { view } = recordDecision(root, NIGHT, {
      groupId: target.id,
      action: "approve",
      reviewer: "Aisha",
    });

    const approved = view.groups.filter((group) => matchesFilter(group, { status: "approved" }));
    expect(approved.map((group) => group.id)).toEqual([target.id]);

    const owner = target.workOrder.owner;
    const byOwner = view.groups.filter((group) => matchesFilter(group, { owner }));
    expect(byOwner.length).toBeGreaterThan(0);
    expect(byOwner.every((group) => group.owner === owner)).toBe(true);

    // No filter set means everything, not nothing.
    expect(view.groups.filter((group) => matchesFilter(group, {}))).toHaveLength(
      view.groups.length,
    );
  });

  it("carries the facts and the draft the detail panel needs", () => {
    const { root, report } = triaged();
    const view = buildView(report, readReview(root, NIGHT));
    const row = view.groups[0]!;

    expect(row.group.meterIds.length).toBe(row.meterCount);
    expect(row.rulePlain).not.toBe("");
    expect(row.ownerLabel).not.toBe("");
    expect(row.draftText).toContain(row.group.workOrder.whatToCheck[0]!);
    expect(view.assumptions.length).toBeGreaterThan(0);
  });
});

/**
 * The name is asked for on each job, next to the buttons, because a night's
 * jobs are split between people. These two tests are what the page's disabled
 * buttons are only a convenience for: the refusal has to live here.
 */
describe("who decided", () => {
  it("refuses a decision nobody signed, whatever the action", () => {
    const { root, report } = triaged();
    const target = report.groups[0]!;

    expect(() =>
      recordDecision(root, NIGHT, { groupId: target.id, action: "approve", reviewer: "" }),
    ).toThrow(/your name/i);
    expect(() =>
      recordDecision(root, NIGHT, {
        groupId: target.id,
        action: "reject",
        reviewer: "   ",
        reason: "The meter was swapped last week.",
      }),
    ).toThrow(ReviewError);
    expect(() =>
      recordDecision(root, NIGHT, {
        groupId: target.id,
        action: "edit",
        reviewer: "\t",
        text: "Something else entirely.",
      }),
    ).toThrow(ReviewError);

    // Nothing was written: an unsigned decision is not half-recorded.
    expect(readReview(root, NIGHT).history).toHaveLength(0);
  });

  it("stores a name on each decision and reads it back on the row", () => {
    const { root, report } = triaged();
    const first = report.groups[0]!;
    const second = report.groups[1]!;

    recordDecision(root, NIGHT, {
      groupId: first.id,
      action: "approve",
      reviewer: "Aisha",
      now: at(10),
    });
    const { view } = recordDecision(root, NIGHT, {
      groupId: second.id,
      action: "reject",
      reviewer: "Omar",
      reason: "The meter was swapped last week; this is the old register.",
      now: at(25),
    });

    // One name per decision, not one name per page.
    const history = readReview(root, NIGHT).history;
    expect(history.map((entry) => [entry.groupId, entry.reviewer])).toEqual([
      [first.id, "Aisha"],
      [second.id, "Omar"],
    ]);

    // 05:10 UTC is 09:10 in the office that reads this.
    const approved = view.groups.find((group) => group.id === first.id)!;
    expect(approved.decisionLine).toBe("Approved by Aisha, 26 Nov 2026, 09:10 Dubai time");
    expect(approved.earlier).toHaveLength(0);

    const rejected = view.groups.find((group) => group.id === second.id)!;
    expect(rejected.decisionLine).toBe("Rejected by Omar, 26 Nov 2026, 09:25 Dubai time");
    expect(rejected.decision?.reason).toContain("old register");

    // A job nobody has looked at says nothing about who looked at it.
    for (const group of view.groups) {
      if (group.status === "pending") expect(group.decisionLine).toBeNull();
    }
  });

  it("keeps the name and time of a decision that was replaced", () => {
    const { root, report } = triaged();
    const target = report.groups[0]!;

    recordDecision(root, NIGHT, {
      groupId: target.id,
      action: "approve",
      reviewer: "Aisha",
      now: at(10),
    });
    const { view } = recordDecision(root, NIGHT, {
      groupId: target.id,
      action: "edit",
      reviewer: "Omar",
      text: "Check the gateway first, then the register.",
      now: at(40),
    });

    const row = view.groups.find((group) => group.id === target.id)!;
    expect(row.decisionLine).toBe("Edited and approved by Omar, 26 Nov 2026, 09:40 Dubai time");
    expect(row.earlier.map((entry) => entry.line)).toEqual([
      "Approved by Aisha, 26 Nov 2026, 09:10 Dubai time",
    ]);
  });
});
