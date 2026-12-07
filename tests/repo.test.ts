import path from "node:path";
import { describe, expect, it } from "vitest";
import { createRepo, normalisePhone, normaliseSerial } from "../src/core/partA/repo.ts";
import { testConfig } from "./helpers/fakes.ts";

function repo() {
  const config = testConfig();
  config.paths = { ...config.paths, sampleData: path.join(process.cwd(), "sample_data") };
  return createRepo(config);
}

describe("normalisePhone", () => {
  it("strips the ways humans type a number", () => {
    for (const written of ["+971 50 000 0101", "+971-50-000-0101", "+971 (50) 000.0101"]) {
      expect(normalisePhone(written)).toBe("+971500000101");
    }
  });

  it("treats a 00 prefix as +", () => {
    expect(normalisePhone("00971500000101")).toBe("+971500000101");
  });

  it("leaves an already-normal number alone", () => {
    expect(normalisePhone("+971500000101")).toBe("+971500000101");
  });
});

describe("normaliseSerial", () => {
  it("upper-cases and removes spaces but keeps dashes", () => {
    expect(normaliseSerial(" vrf-hd 4410 ")).toBe("VRF-HD4410");
  });
});

describe("findSenderByPhone", () => {
  it("verifies an authorised contact however the number is written", () => {
    const sender = repo().findSenderByPhone("00971 500 000 101");
    expect(sender.verified).toBe(true);
    expect(sender.customer?.customer_id).toBe("C-1001");
    expect(sender.contact?.name).toBe("Dr. Sara Haddad");
  });

  it("returns nothing at all for an unknown number", () => {
    const sender = repo().findSenderByPhone("+971500009999");
    expect(sender).toEqual({
      verified: false,
      customer: null,
      contact: null,
      knownButNotAuthorised: false,
    });
  });

  it("treats a known but unauthorised contact as unverified and reveals no record", () => {
    const live = repo();
    const customer = live.customers()[0];
    expect(customer).toBeDefined();

    // Flip the flag on the loaded copy: the rule is about `authorised`,
    // not about whether we have seen the number before.
    const contact = customer!.contacts[0]!;
    contact.authorised = false;

    const sender = live.findSenderByPhone(contact.phone);
    expect(sender.verified).toBe(false);
    expect(sender.knownButNotAuthorised).toBe(true);
    expect(sender.customer).toBeNull();
    expect(sender.contact).toBeNull();
  });
});

describe("machines", () => {
  it("lists every machine across a customer's sites", () => {
    const machines = repo().listMachinesForCustomer("C-1005");
    expect(machines.length).toBeGreaterThan(1);
    expect(machines.every((machine) => machine.site_id === "S-105")).toBe(true);
  });

  it("returns nothing for a customer that does not exist", () => {
    expect(repo().listMachinesForCustomer("C-0000")).toEqual([]);
  });

  it("matches a serial whatever the spacing, case or dashes", () => {
    const live = repo();
    for (const written of ["vrf-hd-4410", "VRF HD 4410", "VRFHD4410"]) {
      expect(live.findMachineBySerial(written)?.serial).toBe("VRF-HD-4410");
    }
  });

  it("knows which customer a machine belongs to", () => {
    const live = repo();
    const machine = live.findMachineBySerial("CR-MD-6602");
    expect(machine).not.toBeNull();
    expect(live.machineBelongsToCustomer(machine!, "C-1003")).toBe(true);
    expect(live.machineBelongsToCustomer(machine!, "C-1001")).toBe(false);
  });

  it("reads the contract level from the machine, for the ticket only", () => {
    const live = repo();
    expect(live.getMachineContractLevel("CR-MD-6602")).toBe("AMC-24x7");
    expect(live.getMachineContractLevel("SPL-SB-1288")).toBeNull();
    expect(live.getMachineContractLevel("NOT-A-SERIAL")).toBeNull();
  });
});
