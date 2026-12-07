import { getConfig, type Config } from "../shared/config.ts";
import { createCaseStore, type CaseStore } from "./caseState.ts";
import type { TicketEnvelope } from "./queue.ts";
import { createRepo, type Repo } from "./repo.ts";

/**
 * The customer panel the dispatcher sees beside a ticket.
 *
 * It exists because the ticket deliberately carries ids, not prose: a
 * dispatcher about to phone someone needs the name, the area and the access
 * notes, and looking up "C-1001" by hand on every call is how the wrong
 * person gets rung. Everything here is read from the register at display
 * time, so it is never stale and never travels through the model.
 *
 * INTERNAL ONLY. Nothing in this file may reach a customer: for an
 * unverified sender it is explicitly what they CLAIMED, which is exactly the
 * thing the assistant must not confirm back to them.
 */

export interface PanelSite {
  site_id: string;
  name: string;
  area: string;
  access_notes: string;
}

export interface PanelMachine {
  serial: string;
  model: string;
  type: string;
  location_in_site: string;
}

export interface CustomerPanel {
  verified: boolean;
  phone: string;
  /** From the register. Null for an unverified sender: we have no record. */
  customer_id: string | null;
  company: string | null;
  contact_name: string | null;
  contact_role: string | null;
  site: PanelSite | null;
  machine: PanelMachine | null;
  /** What an unverified sender said about themselves. Claims, not facts. */
  stated_name: string | null;
  stated_company: string | null;
  stated_site: string | null;
}

export interface PanelDeps {
  repo?: Repo;
  caseStore?: CaseStore;
  config?: Config;
}

export function buildCustomerPanel(envelope: TicketEnvelope, deps: PanelDeps = {}): CustomerPanel {
  const config = deps.config ?? getConfig();
  const repo = deps.repo ?? createRepo(config);
  const caseStore = deps.caseStore ?? createCaseStore(config);

  const { ticket } = envelope;
  const state = caseStore.load(envelope.case_id);

  const panel: CustomerPanel = {
    verified: ticket.customer_verified,
    phone: ticket.contact_phone,
    customer_id: null,
    company: null,
    contact_name: null,
    contact_role: null,
    site: null,
    machine: null,
    stated_name: state?.facts.contactName ?? ticket.contact_name,
    stated_company: state?.facts.companyStated ?? null,
    stated_site: state?.facts.siteStated ?? null,
  };

  // An unverified sender has no record to show, and inventing one from their
  // claims is the mistake this whole panel is meant to prevent.
  if (!ticket.customer_verified || !ticket.customer_id) return panel;

  const customer = repo.customerById(ticket.customer_id);
  if (!customer) return panel;

  panel.customer_id = customer.customer_id;
  panel.company = customer.name;

  const contact = customer.contacts.find((entry) => entry.phone === ticket.contact_phone);
  panel.contact_name = contact?.name ?? ticket.contact_name;
  panel.contact_role = contact?.role ?? null;

  const site = customer.sites.find((entry) => entry.site_id === ticket.site_id);
  if (site) {
    panel.site = {
      site_id: site.site_id,
      name: site.name,
      area: site.area,
      access_notes: site.access_notes,
    };
  }

  if (ticket.machine_serial) {
    const machine = repo.findMachineBySerial(ticket.machine_serial);
    // Only a machine we have actually tied to this customer. A serial read
    // off a photo can belong to somebody else entirely.
    if (machine && repo.machineBelongsToCustomer(machine, customer.customer_id)) {
      panel.machine = {
        serial: machine.serial,
        model: machine.model,
        type: machine.type,
        location_in_site: machine.location_in_site,
      };
      // The machine knows its site even when the conversation never named one.
      if (!panel.site) {
        const machineSite = customer.sites.find((entry) => entry.site_id === machine.site_id);
        if (machineSite) {
          panel.site = {
            site_id: machineSite.site_id,
            name: machineSite.name,
            area: machineSite.area,
            access_notes: machineSite.access_notes,
          };
        }
      }
    }
  }

  return panel;
}
