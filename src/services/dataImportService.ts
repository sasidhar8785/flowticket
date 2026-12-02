import { apiClient } from '@/lib/api-client';
import { downloadTable, type ExportFormat } from '@/lib/tabular';

/**
 * Client of the data import / export API (integration-engine, through the gateway at /api/data-import).
 * The file is parsed in the browser (src/lib/tabular.ts); this service maps columns, sends chunks and collects results.
 */

export type EntityId = 'tickets' | 'ticket_comments' | 'users' | 'cmdb' | 'kb_articles' | 'agent_assignments';

export interface EntityField {
  key: string;
  label: string;
  required: boolean;
  description: string;
  example: string;
  aliases: string[];
  values?: string[];
}

export interface EntityOption {
  key: string;
  label: string;
  type: 'boolean' | 'text' | 'select';
  default: boolean | string;
  help?: string;
  choices?: string[];
}

export interface EntityDefinition {
  id: EntityId;
  label: string;
  description: string;
  idempotency: string;
  options: EntityOption[];
  fields: EntityField[];
  exportable: boolean;
}

export type RowStatus = 'created' | 'updated' | 'skipped' | 'error';

export interface RowResult {
  row: number;
  status: RowStatus;
  id?: string;
  errors: { field?: string | null; message: string }[];
  warnings: string[];
  invite?: string;
}

export interface Summary {
  total: number;
  created: number;
  updated: number;
  skipped: number;
  errors: number;
  warnings: number;
}

export type Mapping = Record<string, string>; // field key -> source column ('' = not imported)
export type OptionValues = Record<string, boolean | string>;

export const CHUNK_SIZE = 200;

const ENTITY_ROUTES: Record<EntityId, { view: string; viewLabel: string }> = {
  tickets: { view: '/tickets', viewLabel: 'Open tickets' },
  ticket_comments: { view: '/tickets', viewLabel: 'Open tickets' },
  users: { view: '/users', viewLabel: 'Open users' },
  cmdb: { view: '/cmdb', viewLabel: 'Open the CMDB' },
  kb_articles: { view: '/knowledge-base', viewLabel: 'Open the knowledge base' },
  agent_assignments: { view: '/agent-assignments', viewLabel: 'Open agent assignments' },
};
export const viewRouteFor = (id: EntityId) => ENTITY_ROUTES[id];

const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Suggests, for each field, the uploaded column that most likely holds it. A column is used once. */
export function autoMap(columns: string[], fields: EntityField[]): Mapping {
  const mapping: Mapping = {};
  const used = new Set<string>();
  const norm = columns.map((c) => ({ column: c, key: normalize(c) }));
  const attempt = (field: EntityField, score: (key: string) => boolean) => {
    if (mapping[field.key]) return;
    const hit = norm.find((c) => !used.has(c.column) && score(c.key));
    if (hit) {
      mapping[field.key] = hit.column;
      used.add(hit.column);
    }
  };
  // Exact key / label first so "email" does not steal "requester_email".
  for (const f of fields) attempt(f, (k) => k === normalize(f.key) || k === normalize(f.label));
  for (const f of fields) attempt(f, (k) => f.aliases.some((a) => normalize(a) === k));
  for (const f of fields) mapping[f.key] ??= '';
  return mapping;
}

const mappingStore = (entity: EntityId) => `import-mapping:${entity}`;

export function loadSavedMapping(entity: EntityId, columns: string[], fields: EntityField[]): Mapping | null {
  try {
    const raw = localStorage.getItem(mappingStore(entity));
    if (!raw) return null;
    const saved = JSON.parse(raw) as Mapping;
    const result: Mapping = {};
    let matched = 0;
    for (const f of fields) {
      const col = saved[f.key];
      result[f.key] = col && columns.includes(col) ? col : '';
      if (result[f.key]) matched += 1;
    }
    return matched > 0 ? result : null;
  } catch {
    return null;
  }
}

export function saveMapping(entity: EntityId, mapping: Mapping) {
  try {
    localStorage.setItem(mappingStore(entity), JSON.stringify(mapping));
  } catch {
    /* private mode: mapping is simply not remembered */
  }
}

export function buildRecords(rows: Record<string, unknown>[], columns: string[], mapping: Mapping, keepExtras: boolean): Record<string, unknown>[] {
  const mapped = new Set(Object.values(mapping).filter(Boolean));
  const extraColumns = keepExtras ? columns.filter((c) => !mapped.has(c)) : [];
  return rows.map((row) => {
    const record: Record<string, unknown> = {};
    for (const [field, column] of Object.entries(mapping)) if (column) record[field] = row[column];
    if (extraColumns.length > 0) {
      const extra: Record<string, unknown> = {};
      for (const c of extraColumns) if (row[c] !== '' && row[c] !== undefined && row[c] !== null) extra[c] = row[c];
      record.extra = extra;
    }
    return record;
  });
}

export const defaultOptions = (entity: EntityDefinition): OptionValues => Object.fromEntries(entity.options.map((o) => [o.key, o.default]));

export function templateRow(entity: EntityDefinition): Record<string, unknown> {
  return Object.fromEntries(entity.fields.map((f) => [f.label, f.example]));
}

export function downloadTemplate(entity: EntityDefinition, format: ExportFormat) {
  downloadTable(`${entity.id}-template`, format, entity.fields.map((f) => f.label), [templateRow(entity)], entity.label);
}

interface ChunkResponse {
  success: boolean;
  dryRun: boolean;
  summary: Summary;
  results: RowResult[];
}

export const dataImportService = {
  async getEntities(): Promise<EntityDefinition[]> {
    const response = await apiClient.get<EntityDefinition[]>('/api/data-import/entities');
    return Array.isArray(response) ? response : [];
  },

  /**
   * Validates (dryRun) or imports all records in chunks. Calls `onProgress(done, total)` after each chunk. The server
   * rolls back a failed chunk completely, so a network failure never leaves half a chunk behind.
   */
  async process(
    entity: EntityId,
    records: Record<string, unknown>[],
    { dryRun, options, onProgress, signal }: { dryRun: boolean; options: OptionValues; onProgress?: (done: number, total: number) => void; signal?: AbortSignal }
  ): Promise<RowResult[]> {
    const results: RowResult[] = [];
    for (let start = 0; start < records.length; start += CHUNK_SIZE) {
      if (signal?.aborted) throw new DOMException('Cancelled', 'AbortError');
      const chunk = records.slice(start, start + CHUNK_SIZE);
      const response = await apiClient.post<ChunkResponse>(`/api/data-import/${entity}`, { records: chunk, dryRun, options, startRow: start + 1 });
      results.push(...(response?.results || []));
      onProgress?.(Math.min(start + CHUNK_SIZE, records.length), records.length);
    }
    return results;
  },

  /** Fetches every page and downloads the file. */
  async exportAll(entity: EntityDefinition, format: ExportFormat, onProgress?: (rows: number) => void): Promise<number> {
    const rows: Record<string, unknown>[] = [];
    let after: string | null = null;
    for (let page = 0; page < 1000; page++) {
      const query = `limit=1000${after ? `&after=${encodeURIComponent(after)}` : ''}`;
      const data = await apiClient.get<{ rows?: Record<string, unknown>[]; next?: string | null }>(`/api/data-import/${entity.id}/export?${query}`);
      rows.push(...(data.rows || []));
      onProgress?.(rows.length);
      if (!data.next) break;
      after = data.next;
    }
    const known = entity.fields.map((f) => f.key);
    const extra: string[] = [];
    for (const r of rows) for (const k of Object.keys(r)) if (!known.includes(k) && !extra.includes(k)) extra.push(k);
    const columns = [...known, ...extra];
    // Header row uses the keys; the importer maps them automatically.
    downloadTable(`${entity.id}-${new Date().toISOString().slice(0, 10)}`, format, columns, rows, entity.label);
    return rows.length;
  },
};
