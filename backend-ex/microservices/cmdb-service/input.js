/** Input rules of the CMDB routes (see shared/validate.js). Column sizes are those of cmdb_assets / cmdb_business_services. */
import { text, oneOf, uuid, num, object, list, LIMITS } from '../../shared/validate.js';

// Asset / business service input rules (shape and length; the column sizes are those of cmdb_assets / cmdb_business_services).
const optionalText = (max) => text({ max, required: false, nullable: true, min: 0 });
const jsonObject = (label) => object({ required: false, label, maxBytes: 100000 });
// tags are stored as a JSON array by the UI and as an object by older imports: both are fine, anything else is not
const tagsRule = (label) => (value, field) => (Array.isArray(value)
  ? list(text({ max: 100, label: 'Tag' }), { required: false, max: 100, unique: false, label })(value, field)
  : jsonObject(label)(value, field));
export const assetSchema = (partial) => ({
  asset_type_id: uuid({ required: false, nullable: true, label: 'Asset type' }),
  name: text({ max: LIMITS.name, required: !partial, label: 'Name' }),
  description: text({ max: LIMITS.long, multiline: true, required: false, nullable: true, min: 0 }),
  category: text({ max: 50, required: !partial, label: 'Category' }),
  subcategory: optionalText(50),
  environment: text({ max: 50, required: false, label: 'Environment' }),
  status: text({ max: 50, required: false, label: 'Status' }),
  criticality: oneOf(['critical', 'high', 'medium', 'low'], { required: false, label: 'Criticality' }),
  attributes: jsonObject('Attributes'),
  technical_specs: jsonObject('Technical specs'),
  location: optionalText(255),
  cost_center: optionalText(100),
  department: optionalText(100),
  owner_user_id: uuid({ required: false, nullable: true, label: 'Owner' }),
  technical_contact: uuid({ required: false, nullable: true, label: 'Technical contact' }),
  business_contact: uuid({ required: false, nullable: true, label: 'Business contact' }),
  cloud_provider: optionalText(50),
  cloud_resource_id: optionalText(255),
  cloud_region: optionalText(100),
  cloud_zone: optionalText(100),
  cloud_account_id: optionalText(100),
  tags: tagsRule('Tags'),
  labels: jsonObject('Labels'),
});
export const businessServiceSchema = (partial) => ({
  name: text({ max: 200, required: !partial, label: 'Name' }),
  description: text({ max: LIMITS.long, multiline: true, required: false, nullable: true, min: 0 }),
  service_type: text({ max: 50, required: false, label: 'Service type' }),
  criticality: text({ max: 20, required: false, label: 'Criticality' }),
  status: text({ max: 20, required: false, label: 'Status' }),
  sla_target: num({ min: 0, max: 100, required: false, nullable: true, label: 'SLA target' }),
  cost_center: optionalText(100),
});
