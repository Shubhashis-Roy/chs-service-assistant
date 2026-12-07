import fs from "node:fs";
import path from "node:path";
import { getConfig, type Config } from "../shared/config.ts";

/**
 * Read-only access to the supplied register files. Everything here is plain
 * lookup: no LLM, no I/O beyond reading the three JSON files once. The
 * assistant's identity decisions (who is this, which machine) must be
 * reproducible and explainable, which rules the model out.
 */

export interface Contact {
  name: string;
  phone: string;
  role: string;
  authorised: boolean;
}

export interface Site {
  site_id: string;
  name: string;
  area: string;
  access_notes: string;
}

export interface Customer {
  customer_id: string;
  name: string;
  language_preference: string;
  contacts: Contact[];
  sites: Site[];
  contract_id: string | null;
}

export interface Machine {
  serial: string;
  model: string;
  type: string;
  site_id: string;
  location_in_site: string;
  capacity: string;
  installed: string;
  warranty_end: string;
  contract_id: string | null;
  last_service: string;
  business_critical: boolean;
  notes: string;
}

export interface OpenTicket {
  ticket_id: string;
  customer_id: string;
  site_id: string;
  machine_serial: string;
  summary_en: string;
  status: string;
  created_at: string;
  visit_confirmed_by_dispatcher: string | null;
}

/**
 * What we know about the sender. `customer` and `contact` are populated only
 * when the sender is verified, so an unverified path cannot leak a record by
 * accident: there is nothing in the object to leak.
 */
export interface SenderMatch {
  verified: boolean;
  customer: Customer | null;
  contact: Contact | null;
  /** The number is on file but that contact is not authorised. Dispatcher note only. */
  knownButNotAuthorised: boolean;
}

/** WhatsApp numbers arrive formatted by humans; the register stores one form. */
export function normalisePhone(raw: string): string {
  const cleaned = raw.replace(/[\s\-()./]/g, "");
  if (cleaned.startsWith("00")) return `+${cleaned.slice(2)}`;
  return cleaned;
}

/** Keeps the dashes a technician would recognise on a nameplate. */
export function normaliseSerial(raw: string): string {
  return raw.replace(/\s+/g, "").toUpperCase();
}

/**
 * Matching ignores dashes as well: customers type "CRMD6602" and photos are
 * read as "CR MD 6602", and both mean the same machine.
 */
function serialKey(raw: string): string {
  return normaliseSerial(raw).replace(/-/g, "");
}

/**
 * The only customer data the chat page is allowed to see: enough to pick a
 * sender to test with, and nothing else. Sites, machines, contracts and
 * authorisation flags stay on the server.
 */
export interface ContactOption {
  phone: string;
  company: string;
  name: string;
}

export interface Repo {
  customers: () => Customer[];
  machines: () => Machine[];
  openTickets: () => OpenTicket[];
  findSenderByPhone: (phone: string) => SenderMatch;
  listMachinesForCustomer: (customerId: string) => Machine[];
  findMachineBySerial: (serial: string) => Machine | null;
  machineBelongsToCustomer: (machine: Machine, customerId: string) => boolean;
  /** Ticket builder only. Never exposed through a tool result. */
  getMachineContractLevel: (serial: string) => string | null;
  customerById: (customerId: string) => Customer | null;
  listContacts: () => ContactOption[];
}

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, "utf8")) as T;
}

export function createRepo(config: Config = getConfig()): Repo {
  const dir = path.join(config.paths.sampleData, "partA");

  // Loaded once per process: these files do not change while we run.
  let customers: Customer[] | null = null;
  let machines: Machine[] | null = null;
  let openTickets: OpenTicket[] | null = null;

  function allCustomers(): Customer[] {
    customers ??= readJson<{ customers: Customer[] }>(
      path.join(dir, "customers.json"),
    ).customers;
    return customers;
  }

  function allMachines(): Machine[] {
    machines ??= readJson<{ machines: Machine[] }>(path.join(dir, "machines.json")).machines;
    return machines;
  }

  function allOpenTickets(): OpenTicket[] {
    openTickets ??= readJson<{ tickets: OpenTicket[] }>(
      path.join(dir, "open_tickets.json"),
    ).tickets;
    return openTickets;
  }

  function customerById(customerId: string): Customer | null {
    return allCustomers().find((candidate) => candidate.customer_id === customerId) ?? null;
  }

  return {
    customers: allCustomers,
    machines: allMachines,
    openTickets: allOpenTickets,
    customerById,

    findSenderByPhone(phone) {
      const wanted = normalisePhone(phone);

      for (const customer of allCustomers()) {
        for (const contact of customer.contacts) {
          if (normalisePhone(contact.phone) !== wanted) continue;

          // A contact on file who is not authorised is treated exactly like a
          // stranger: the policy ties verification to `authorised`, not to
          // "we have seen this number before".
          if (contact.authorised !== true) {
            return {
              verified: false,
              customer: null,
              contact: null,
              knownButNotAuthorised: true,
            };
          }
          return { verified: true, customer, contact, knownButNotAuthorised: false };
        }
      }

      return { verified: false, customer: null, contact: null, knownButNotAuthorised: false };
    },

    listMachinesForCustomer(customerId) {
      const customer = customerById(customerId);
      if (!customer) return [];
      const siteIds = new Set(customer.sites.map((site) => site.site_id));
      return allMachines().filter((machine) => siteIds.has(machine.site_id));
    },

    findMachineBySerial(serial) {
      const wanted = serialKey(serial);
      if (!wanted) return null;
      return allMachines().find((machine) => serialKey(machine.serial) === wanted) ?? null;
    },

    machineBelongsToCustomer(machine, customerId) {
      const customer = customerById(customerId);
      if (!customer) return false;
      return customer.sites.some((site) => site.site_id === machine.site_id);
    },

    listContacts() {
      return allCustomers().flatMap((customer) =>
        customer.contacts.map((contact) => ({
          phone: contact.phone,
          company: customer.name,
          name: contact.name,
        })),
      );
    },

    getMachineContractLevel(serial) {
      const wanted = serialKey(serial);
      const machine = allMachines().find((candidate) => serialKey(candidate.serial) === wanted);
      return machine?.contract_id ?? null;
    },
  };
}

let shared: Repo | null = null;

export function getRepo(): Repo {
  shared ??= createRepo();
  return shared;
}

export function resetRepoForTests(): void {
  shared = null;
}

export const __testing = { serialKey };
