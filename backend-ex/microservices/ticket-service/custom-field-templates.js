/**
 * Built-in custom field templates ("apply a predefined field set"). Plain data: applying one creates the missing fields
 * of the set in the tenant (existing names are skipped, never overwritten).
 *
 * Field shape = the portable shape also used by JSON import/export:
 *   { name, fieldType (UI type), description?, isRequired?, staticOptions?, validation? }
 * UI types: text | textarea | number | select | multiselect | checkbox | date | datetime
 */

const f = (name, fieldType, extra = {}) => ({ name, fieldType, ...extra });

export const FIELD_TEMPLATES = [
  {
    id: 'it-incident',
    name: 'IT incident',
    description: 'Capture impact, urgency and environment for incident tickets.',
    category: 'Incident',
    industry: 'IT',
    fields: [
      f('Affected service', 'text', { description: 'Application or system that is impacted' }),
      f('Impact', 'select', { staticOptions: ['Single user', 'Team', 'Department', 'Whole company'], isRequired: true }),
      f('Urgency', 'select', { staticOptions: ['Low', 'Medium', 'High', 'Critical'] }),
      f('Environment', 'select', { staticOptions: ['Production', 'Staging', 'Development'] }),
      f('Error code', 'text'),
      f('Steps to reproduce', 'textarea')
    ]
  },
  {
    id: 'hardware-asset',
    name: 'Hardware and assets',
    description: 'Track the device a hardware ticket is about.',
    category: 'Hardware',
    industry: 'IT',
    fields: [
      f('Asset tag', 'text'),
      f('Device type', 'select', { staticOptions: ['Laptop', 'Desktop', 'Monitor', 'Phone', 'Printer', 'Network equipment', 'Other'] }),
      f('Serial number', 'text'),
      f('Office location', 'text'),
      f('Under warranty', 'checkbox')
    ]
  },
  {
    id: 'access-request',
    name: 'Access request',
    description: 'Collect what is needed to approve and grant access.',
    category: 'Access',
    industry: 'IT',
    fields: [
      f('System or application', 'text', { isRequired: true }),
      f('Access level', 'select', { staticOptions: ['Read only', 'Standard', 'Admin'], isRequired: true }),
      f('Business justification', 'textarea', { isRequired: true }),
      f('Manager approved', 'checkbox'),
      f('Needed by', 'date')
    ]
  },
  {
    id: 'employee-onboarding',
    name: 'Employee onboarding',
    description: 'Everything IT and HR need to prepare a new hire.',
    category: 'HR',
    industry: 'HR',
    fields: [
      f('Employee name', 'text', { isRequired: true }),
      f('Start date', 'date', { isRequired: true }),
      f('Department', 'text'),
      f('Manager email', 'text', { validation: { pattern: '^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$' } }),
      f('Equipment needed', 'multiselect', { staticOptions: ['Laptop', 'Monitor', 'Phone', 'Headset', 'Badge', 'VPN token'] })
    ]
  },
  {
    id: 'customer-support',
    name: 'Customer support',
    description: 'Account and product context for customer-facing tickets.',
    category: 'Support',
    industry: 'Customer support',
    fields: [
      f('Customer account ID', 'text'),
      f('Product', 'text'),
      f('Plan', 'select', { staticOptions: ['Free', 'Pro', 'Business', 'Enterprise'] }),
      f('Order number', 'text'),
      f('Customer sentiment', 'select', { staticOptions: ['Happy', 'Neutral', 'Frustrated', 'Angry'] })
    ]
  },
  {
    id: 'change-request',
    name: 'Change request',
    description: 'Plan, risk and rollback for change management.',
    category: 'Change',
    industry: 'IT',
    fields: [
      f('Change type', 'select', { staticOptions: ['Standard', 'Normal', 'Emergency'], isRequired: true }),
      f('Risk level', 'select', { staticOptions: ['Low', 'Medium', 'High'] }),
      f('Planned start', 'datetime'),
      f('Planned end', 'datetime'),
      f('Rollback plan', 'textarea'),
      f('Estimated downtime (minutes)', 'number', { validation: { min: 0 } })
    ]
  }
];

export const getTemplate = (id) => FIELD_TEMPLATES.find((t) => t.id === id) || null;
