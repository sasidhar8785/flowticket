import type { ParsedSheet } from '@/lib/tabular';

/**
 * Custom field definitions <-> spreadsheet rows (Excel / CSV).
 * Columns: Name, Type, Category, Required, Options (separated by ; , or |), Description. Header names are matched
 * loosely so a sheet written by hand or exported from another tool works.
 */

export const FIELD_SHEET_COLUMNS = ['Name', 'Type', 'Category', 'Required', 'Options', 'Description'];

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const ALIASES: Record<string, string[]> = {
  name: ['name', 'fieldname', 'field', 'label', 'title'],
  type: ['type', 'fieldtype', 'datatype', 'kind'],
  category: ['category', 'group', 'section'],
  required: ['required', 'isrequired', 'mandatory'],
  options: ['options', 'values', 'choices', 'staticoptions', 'allowedvalues', 'list'],
  description: ['description', 'help', 'helptext', 'notes'],
};

const TYPE_WORDS: Record<string, string> = {
  text: 'text', string: 'text', shorttext: 'text', singlelinetext: 'text',
  textarea: 'textarea', longtext: 'textarea', multiline: 'textarea', paragraph: 'textarea',
  number: 'number', numeric: 'number', integer: 'number', int: 'number', decimal: 'number', float: 'number',
  select: 'select', dropdown: 'select', list: 'select', picklist: 'select', singleselect: 'select',
  multiselect: 'multiselect', multichoice: 'multiselect', multipleselect: 'multiselect',
  checkbox: 'checkbox', boolean: 'checkbox', yesno: 'checkbox', bool: 'checkbox', toggle: 'checkbox',
  date: 'date', datetime: 'datetime', timestamp: 'datetime', email: 'email', url: 'url', link: 'url', file: 'file',
  dynamicselect: 'dynamic_select', searchableselect: 'searchable_select', cascadingselect: 'cascading_select',
};

export interface FieldSheetResult {
  fields: Record<string, unknown>[];
  problems: string[];
}

export function sheetToFieldDocs(sheet: ParsedSheet): FieldSheetResult {
  const column: Partial<Record<keyof typeof ALIASES, string>> = {};
  for (const [key, aliases] of Object.entries(ALIASES)) {
    column[key] = sheet.columns.find((c) => aliases.includes(norm(c)) && !Object.values(column).includes(c));
  }
  const problems: string[] = [];
  if (!column.name) problems.push('No "Name" column found. The first row must contain column names such as Name, Type, Options.');
  if (!column.type) problems.push('No "Type" column found.');
  if (problems.length) return { fields: [], problems };

  const fields: Record<string, unknown>[] = [];
  sheet.rows.forEach((row, i) => {
    const name = String(row[column.name!] ?? '').trim();
    if (!name) return;
    const typeRaw = String(row[column.type!] ?? '').trim();
    const fieldType = TYPE_WORDS[norm(typeRaw)] || norm(typeRaw);
    const options = column.options
      ? String(row[column.options] ?? '')
          .split(/[;,|\n]/)
          .map((o) => o.trim())
          .filter(Boolean)
      : [];
    const requiredRaw = column.required ? String(row[column.required] ?? '').trim().toLowerCase() : '';
    const doc: Record<string, unknown> = { name, fieldType, isRequired: ['yes', 'y', 'true', '1', 'x', 'required'].includes(requiredRaw) };
    if (column.category && String(row[column.category] ?? '').trim()) doc.category = String(row[column.category]).trim();
    if (column.description && String(row[column.description] ?? '').trim()) doc.description = String(row[column.description]).trim();
    if (options.length > 0) doc.staticOptions = options;
    else if (['select', 'multiselect'].includes(fieldType)) problems.push(`Row ${i + 2} (${name}): a ${fieldType} field needs Options`);
    fields.push(doc);
  });
  if (fields.length === 0) problems.push('The sheet has no rows with a field name.');
  return { fields, problems };
}

export function fieldDocsToSheet(fields: Record<string, unknown>[]): { columns: string[]; rows: Record<string, unknown>[] } {
  const rows = fields.map((f) => ({
    Name: f.name ?? '',
    Type: f.fieldType ?? '',
    Category: f.category ?? '',
    Required: f.isRequired ? 'yes' : 'no',
    Options: Array.isArray(f.staticOptions) ? (f.staticOptions as string[]).join('; ') : '',
    Description: f.description ?? '',
  }));
  return { columns: FIELD_SHEET_COLUMNS, rows };
}
