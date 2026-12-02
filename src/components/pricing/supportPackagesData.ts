/**
 * Support packages shown on /pricing. Edit this file to change what is offered.
 *
 * IMPORTANT: these are proposed starting points, not market research. Only publish response times and prices you can
 * actually deliver. Prices are USD. `price: null` means "agreed individually".
 */
export interface SupportPackage {
  id: string;
  name: string;
  tagline: string;
  /** Per month, per installation (self-hosted) or per organization (hosted). null = contact us. */
  price: number | null;
  priceNote: string;
  responseTime: string;
  channel: string;
  highlights: string[];
  popular?: boolean;
}

export const SUPPORT_PACKAGES: SupportPackage[] = [
  {
    id: 'community',
    name: 'Community',
    tagline: 'Docs and the open-source community',
    price: 0,
    priceNote: 'Included with the open-source project',
    responseTime: 'Best effort',
    channel: 'GitHub issues and discussions',
    highlights: ['Documentation and guides', 'Bug reports and feature requests', 'Help from other self-hosters'],
  },
  {
    id: 'standard',
    name: 'Standard',
    tagline: 'Email support for a team that runs FlowTicket every day',
    price: 199,
    priceNote: 'per month, billed per installation',
    responseTime: 'Next business day',
    channel: 'Email',
    popular: true,
    highlights: ['Help with installs, upgrades and backups', 'Configuration and integration questions', 'Security advisories before public release'],
  },
  {
    id: 'priority',
    name: 'Priority',
    tagline: 'Faster answers and a named contact for critical desks',
    price: 599,
    priceNote: 'per month, billed per installation',
    responseTime: '4 business hours',
    channel: 'Email and scheduled video calls',
    highlights: ['Everything in Standard', 'A named support contact', 'Upgrade planning and a yearly health check'],
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    tagline: 'Support agreement built around your requirements',
    price: null,
    priceNote: 'Agreed individually',
    responseTime: 'Agreed in the contract',
    channel: 'Dedicated channel',
    highlights: ['Uptime and response commitments in writing', 'Dedicated or customer-cloud hosting', 'Security reviews and custom development'],
  },
];

export interface ServicePackage {
  id: string;
  name: string;
  description: string;
  price: string;
}

/** One-off work, quoted per project. */
export const SERVICE_PACKAGES: ServicePackage[] = [
  {
    id: 'install',
    name: 'Installation and go-live',
    description: 'Production setup with HTTPS, backups, single sign-on and your first integrations.',
    price: 'From $1,500',
  },
  {
    id: 'migrate',
    name: 'Migration from another help desk',
    description: 'Move tickets, users and knowledge-base articles using the built-in import, with a checked dry run first.',
    price: 'From $2,500',
  },
  {
    id: 'custom',
    name: 'Custom integrations and training',
    description: 'Integrations with your own systems, custom workflows and agent training.',
    price: 'Day rate, quoted per project',
  },
];
