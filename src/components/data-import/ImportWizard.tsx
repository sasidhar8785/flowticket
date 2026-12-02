import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Boxes,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Loader2,
  MessageSquare,
  Server,
  Ticket,
  UploadCloud,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';
import { downloadTable, parseFile, TabularError, type ParsedFile } from '@/lib/tabular';
import {
  autoMap,
  buildRecords,
  dataImportService,
  defaultOptions,
  downloadTemplate,
  loadSavedMapping,
  saveMapping,
  viewRouteFor,
  type EntityDefinition,
  type EntityId,
  type Mapping,
  type OptionValues,
  type RowResult,
  type Summary,
} from '@/services/dataImportService';
import { getErrorMessage } from '@/lib/form-errors';

const ICONS: Record<EntityId, React.ElementType> = {
  tickets: Ticket,
  ticket_comments: MessageSquare,
  users: Users,
  cmdb: Server,
  kb_articles: BookOpen,
  agent_assignments: UserCog,
};

type Step = 'choose' | 'map' | 'review' | 'importing' | 'done';
const STEPS: { id: Step; label: string }[] = [
  { id: 'choose', label: 'File' },
  { id: 'map', label: 'Columns' },
  { id: 'review', label: 'Review' },
  { id: 'done', label: 'Import' },
];

const NOT_IMPORTED = '__none__';

const summarize = (results: RowResult[]): Summary => {
  const s: Summary = { total: results.length, created: 0, updated: 0, skipped: 0, errors: 0, warnings: 0 };
  for (const r of results) {
    if (r.status === 'created') s.created += 1;
    else if (r.status === 'updated') s.updated += 1;
    else if (r.status === 'skipped') s.skipped += 1;
    else s.errors += 1;
    if (r.warnings.length > 0) s.warnings += 1;
  }
  return s;
};

const StepIndicator = ({ step }: { step: Step }) => {
  const current = step === 'importing' ? 'done' : step;
  const index = STEPS.findIndex((s) => s.id === current);
  return (
    <ol className="flex items-center gap-2 text-sm" aria-label="Progress">
      {STEPS.map((s, i) => (
        <li key={s.id} className="flex items-center gap-2" aria-current={i === index ? 'step' : undefined}>
          <span
            className={cn(
              'flex h-7 w-7 items-center justify-center rounded-full text-xs font-semibold',
              i < index && 'bg-primary text-primary-foreground',
              i === index && 'bg-primary text-primary-foreground ring-4 ring-primary/20',
              i > index && 'bg-muted text-muted-foreground'
            )}
          >
            {i < index ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> : i + 1}
          </span>
          <span className={cn('hidden sm:inline', i === index ? 'font-medium' : 'text-muted-foreground')}>{s.label}</span>
          {i < STEPS.length - 1 && <span className="mx-1 h-px w-6 bg-border sm:w-10" aria-hidden="true" />}
        </li>
      ))}
    </ol>
  );
};

const Stat = ({ label, value, tone }: { label: string; value: number; tone?: 'good' | 'warn' | 'bad' | 'muted' }) => (
  <div className="rounded-xl border bg-card p-4">
    <div
      className={cn(
        'text-3xl font-semibold tabular-nums',
        tone === 'good' && 'text-emerald-600 dark:text-emerald-400',
        tone === 'warn' && 'text-amber-600 dark:text-amber-400',
        tone === 'bad' && 'text-destructive',
        tone === 'muted' && 'text-muted-foreground'
      )}
    >
      {value.toLocaleString()}
    </div>
    <div className="text-sm text-muted-foreground">{label}</div>
  </div>
);

const ResultsTable = ({
  results,
  rows,
  columns,
  mode,
}: {
  results: RowResult[];
  rows: Record<string, unknown>[];
  columns: string[];
  mode: 'issues' | 'all';
}) => {
  const [limit, setLimit] = useState(50);
  const visible = useMemo(() => (mode === 'issues' ? results.filter((r) => r.status === 'error' || r.warnings.length > 0) : results), [results, mode]);
  if (visible.length === 0) return <p className="py-6 text-center text-sm text-muted-foreground">Nothing to show.</p>;
  const preview = (row: number) => {
    const data = rows[row - 1];
    if (!data) return '';
    return columns
      .slice(0, 3)
      .map((c) => String(data[c] ?? ''))
      .filter(Boolean)
      .join(' | ')
      .slice(0, 90);
  };
  return (
    <div className="space-y-3">
      <div className="overflow-x-auto rounded-xl border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-20">Row</TableHead>
              <TableHead className="w-32">Result</TableHead>
              <TableHead>Details</TableHead>
              <TableHead className="hidden md:table-cell">Data</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.slice(0, limit).map((r) => (
              <TableRow key={r.row}>
                <TableCell className="tabular-nums text-muted-foreground">{r.row + 1}</TableCell>
                <TableCell>
                  <Badge variant={r.status === 'error' ? 'destructive' : 'secondary'} className="capitalize">
                    {r.status === 'error' ? 'Error' : r.status}
                  </Badge>
                </TableCell>
                <TableCell className="text-sm">
                  {r.errors.map((e, i) => (
                    <div key={i} className="text-destructive">{e.message}</div>
                  ))}
                  {r.warnings.map((w, i) => (
                    <div key={i} className="text-amber-700 dark:text-amber-400">{w}</div>
                  ))}
                  {r.invite && <div className="text-muted-foreground">Invitation: {inviteLabel(r.invite)}</div>}
                  {r.errors.length === 0 && r.warnings.length === 0 && !r.invite && <span className="text-muted-foreground">OK</span>}
                </TableCell>
                <TableCell className="hidden max-w-xs truncate text-sm text-muted-foreground md:table-cell">{preview(r.row)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {visible.length > limit && (
        <Button variant="outline" className="min-h-11" onClick={() => setLimit((l) => l + 200)}>
          Show more ({(visible.length - limit).toLocaleString()} remaining)
        </Button>
      )}
    </div>
  );
};

const inviteLabel = (status: string) =>
  ({ sent: 'e-mail sent', email_not_configured: 'e-mail is not configured on this server; share the set-password link manually', send_failed: 'e-mail could not be delivered', link_unavailable: 'APP_URL is not configured' }[status] || status);

export interface ImportWizardProps {
  entities: EntityDefinition[];
  /** Locks the wizard to one data type (used inside the CMDB page). */
  entityId?: EntityId;
  onFinished?: (summary: Summary) => void;
  onCancel?: () => void;
}

export const ImportWizard: React.FC<ImportWizardProps> = ({ entities, entityId, onFinished, onCancel }) => {
  const [step, setStep] = useState<Step>('choose');
  const [entity, setEntity] = useState<EntityDefinition | null>(entityId ? entities.find((e) => e.id === entityId) || null : null);
  const [file, setFile] = useState<ParsedFile | null>(null);
  const [sheetIndex, setSheetIndex] = useState(0);
  const [parsing, setParsing] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [mapping, setMapping] = useState<Mapping>({});
  const [options, setOptions] = useState<OptionValues>({});
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [dryResults, setDryResults] = useState<RowResult[] | null>(null);
  const [finalResults, setFinalResults] = useState<RowResult[] | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'issues' | 'all'>('issues');
  const [mappedFromSaved, setMappedFromSaved] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (entityId && !entity) setEntity(entities.find((e) => e.id === entityId) || null);
  }, [entityId, entities, entity]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const sheet = file?.sheets[sheetIndex] || null;

  const applyMapping = useCallback((e: EntityDefinition, columns: string[]) => {
    const saved = loadSavedMapping(e.id, columns, e.fields);
    setMappedFromSaved(Boolean(saved));
    setMapping(saved || autoMap(columns, e.fields));
  }, []);

  const chooseEntity = (e: EntityDefinition) => {
    setEntity(e);
    setOptions(defaultOptions(e));
    setFile(null);
    setParseError(null);
  };

  useEffect(() => {
    if (entity && Object.keys(options).length === 0) setOptions(defaultOptions(entity));
  }, [entity, options]);

  const handleFile = async (picked: File) => {
    if (!entity) return;
    setParsing(true);
    setParseError(null);
    try {
      const parsed = await parseFile(picked);
      setFile(parsed);
      setSheetIndex(0);
      applyMapping(entity, parsed.sheets[0].columns);
    } catch (error) {
      setFile(null);
      setParseError(error instanceof TabularError ? error.message : 'This file could not be read. Check that it is a CSV, Excel (.xlsx) or JSON file.');
    } finally {
      setParsing(false);
    }
  };

  const selectSheet = (index: number) => {
    setSheetIndex(index);
    if (entity && file) applyMapping(entity, file.sheets[index].columns);
  };

  const missingRequired = entity ? entity.fields.filter((f) => f.required && !mapping[f.key]) : [];
  // Name can come from first + last name for users.
  const effectiveMissing = missingRequired.filter((f) => !(entity?.id === 'users' && f.key === 'name' && mapping.first_name));
  const keepExtras = entity?.options.some((o) => o.key === 'extras_as_attributes') ? options.extras_as_attributes !== false : false;

  const records = useMemo(() => (sheet && entity ? buildRecords(sheet.rows, sheet.columns, mapping, keepExtras) : []), [sheet, entity, mapping, keepExtras]);

  const runReview = async () => {
    if (!entity || !sheet) return;
    saveMapping(entity.id, mapping);
    setStep('review');
    setDryResults(null);
    setRunError(null);
    setProgress({ done: 0, total: records.length });
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const results = await dataImportService.process(entity.id, records, {
        dryRun: true,
        options,
        signal: controller.signal,
        onProgress: (done, total) => setProgress({ done, total }),
      });
      setDryResults(results);
      setFilter(results.some((r) => r.status === 'error') ? 'issues' : 'all');
    } catch (error) {
      if ((error as Error).name !== 'AbortError') setRunError(getErrorMessage(error, 'The check failed'));
    }
  };

  const runImport = async () => {
    if (!entity || !sheet) return;
    setStep('importing');
    setFinalResults(null);
    setRunError(null);
    setProgress({ done: 0, total: records.length });
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const results = await dataImportService.process(entity.id, records, {
        dryRun: false,
        options,
        signal: controller.signal,
        onProgress: (done, total) => setProgress({ done, total }),
      });
      setFinalResults(results);
      setFilter(results.some((r) => r.status === 'error') ? 'issues' : 'all');
      setStep('done');
      onFinished?.(summarize(results));
    } catch (error) {
      if ((error as Error).name === 'AbortError') {
        setRunError('Import cancelled. Chunks that were already saved stay saved; run the same file again to finish: it will update, not duplicate.');
      } else {
        setRunError(`${getErrorMessage(error, 'The import failed')}. Chunks that were already saved stay saved; run the same file again to finish: it will update, not duplicate.`);
      }
      setStep('review');
    }
  };

  const downloadReport = (results: RowResult[]) => {
    if (!sheet || !entity) return;
    const columns = ['Row', 'Result', 'Message', ...sheet.columns];
    const rows = results
      .filter((r) => r.status === 'error' || r.warnings.length > 0)
      .map((r) => ({
        Row: r.row + 1,
        Result: r.status,
        Message: [...r.errors.map((e) => e.message), ...r.warnings].join(' / '),
        ...(sheet.rows[r.row - 1] || {}),
      }));
    downloadTable(`${entity.id}-import-report`, 'csv', columns, rows as Record<string, unknown>[]);
  };

  const reset = () => {
    setStep('choose');
    setFile(null);
    setDryResults(null);
    setFinalResults(null);
    setRunError(null);
    setParseError(null);
    if (!entityId) setEntity(null);
  };

  const dropProps = {
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
      setDragging(true);
    },
    onDragLeave: () => setDragging(false),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setDragging(false);
      const f = e.dataTransfer.files?.[0];
      if (f) void handleFile(f);
    },
  };

  const dry = dryResults ? summarize(dryResults) : null;
  const final = finalResults ? summarize(finalResults) : null;
  const importable = dry ? dry.created + dry.updated : 0;

  // -------------------------------------------------------------------------------------------------------------
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <StepIndicator step={step} />
        {onCancel && step !== 'importing' && (
          <Button variant="ghost" className="min-h-11" onClick={onCancel}>
            <X className="mr-2 h-4 w-4" aria-hidden="true" /> Close
          </Button>
        )}
      </div>

      {step === 'choose' && (
        <div className="space-y-6">
          {!entityId && (
            <section aria-labelledby="entity-heading" className="space-y-3">
              <h2 id="entity-heading" className="text-lg font-semibold">What are you importing?</h2>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {entities.map((e) => {
                  const Icon = ICONS[e.id] || Boxes;
                  const selected = entity?.id === e.id;
                  return (
                    <button
                      key={e.id}
                      type="button"
                      onClick={() => chooseEntity(e)}
                      aria-pressed={selected}
                      className={cn(
                        'flex min-h-11 flex-col items-start gap-2 rounded-xl border bg-card p-4 text-left transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        selected && 'border-primary ring-2 ring-primary/30'
                      )}
                    >
                      <Icon className="h-6 w-6 text-primary" aria-hidden="true" />
                      <span className="font-medium">{e.label}</span>
                      <span className="text-sm text-muted-foreground">{e.description}</span>
                    </button>
                  );
                })}
              </div>
            </section>
          )}

          {entity && (
            <section aria-labelledby="file-heading" className="space-y-3">
              <h2 id="file-heading" className="text-lg font-semibold">Upload your {entity.label.toLowerCase()} file</h2>
              <div
                {...dropProps}
                className={cn(
                  'flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed p-8 text-center transition-colors',
                  dragging ? 'border-primary bg-primary/5' : 'border-border bg-muted/30'
                )}
              >
                {parsing ? (
                  <Loader2 className="h-8 w-8 animate-spin text-primary" aria-hidden="true" />
                ) : file ? (
                  <FileSpreadsheet className="h-8 w-8 text-primary" aria-hidden="true" />
                ) : (
                  <UploadCloud className="h-8 w-8 text-primary" aria-hidden="true" />
                )}
                {file && sheet ? (
                  <div>
                    <p className="font-medium">{file.fileName}</p>
                    <p className="text-sm text-muted-foreground">
                      {sheet.rows.length.toLocaleString()} rows, {sheet.columns.length} columns
                      {file.kind === 'xlsx' && file.sheets.length > 1 ? `, sheet ${sheetIndex + 1} of ${file.sheets.length}` : ''}
                    </p>
                  </div>
                ) : (
                  <div>
                    <p className="font-medium">Drop a file here</p>
                    <p className="text-sm text-muted-foreground">CSV, Excel (.xlsx) or JSON, up to 25 MB and 50,000 rows</p>
                  </div>
                )}
                <input
                  ref={inputRef}
                  type="file"
                  accept=".csv,.tsv,.txt,.xlsx,.xlsm,.json,text/csv,application/json,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  className="sr-only"
                  aria-label={`Choose ${entity.label} file`}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleFile(f);
                    e.target.value = '';
                  }}
                />
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button className="min-h-11" onClick={() => inputRef.current?.click()} disabled={parsing}>
                    {file ? 'Choose another file' : 'Choose file'}
                  </Button>
                  <Button variant="outline" className="min-h-11" onClick={() => downloadTemplate(entity, 'csv')}>
                    <Download className="mr-2 h-4 w-4" aria-hidden="true" /> CSV template
                  </Button>
                  <Button variant="outline" className="min-h-11" onClick={() => downloadTemplate(entity, 'xlsx')}>
                    <Download className="mr-2 h-4 w-4" aria-hidden="true" /> Excel template
                  </Button>
                </div>
              </div>

              {file && file.sheets.length > 1 && (
                <div className="max-w-sm space-y-2">
                  <Label htmlFor="sheet-select">Sheet</Label>
                  <Select value={String(sheetIndex)} onValueChange={(v) => selectSheet(Number(v))}>
                    <SelectTrigger id="sheet-select" className="h-11"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {file.sheets.map((s, i) => (
                        <SelectItem key={s.name + i} value={String(i)}>{s.name} ({s.rows.length} rows)</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {parseError && (
                <Alert variant="destructive" role="alert">
                  <AlertCircle className="h-4 w-4" aria-hidden="true" />
                  <AlertTitle>That file could not be read</AlertTitle>
                  <AlertDescription>{parseError}</AlertDescription>
                </Alert>
              )}

              <p className="text-sm text-muted-foreground">{entity.idempotency}</p>

              <div className="flex justify-end">
                <Button className="min-h-11" disabled={!file || !sheet || sheet.rows.length === 0} onClick={() => setStep('map')}>
                  Continue <ArrowRight className="ml-2 h-4 w-4" aria-hidden="true" />
                </Button>
              </div>
            </section>
          )}
        </div>
      )}

      {step === 'map' && entity && sheet && (
        <div className="space-y-6">
          <div>
            <h2 className="text-lg font-semibold">Match your columns</h2>
            <p className="text-sm text-muted-foreground">
              We matched what we could{mappedFromSaved ? ' using your last mapping for this data type' : ''}. Check each line and change anything that is wrong.
            </p>
          </div>

          <div className="overflow-x-auto rounded-xl border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>FlowTicket field</TableHead>
                  <TableHead className="min-w-56">Column in your file</TableHead>
                  <TableHead className="hidden md:table-cell">Example from your file</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {entity.fields.map((f) => {
                  const column = mapping[f.key];
                  const samples = column ? sheet.rows.slice(0, 3).map((r) => String(r[column] ?? '')).filter(Boolean) : [];
                  const missing = f.required && !column && !(entity.id === 'users' && f.key === 'name' && mapping.first_name);
                  return (
                    <TableRow key={f.key}>
                      <TableCell className="align-top">
                        <div className="flex items-center gap-2 font-medium">
                          {f.label}
                          {f.required && <Badge variant="outline" className="text-xs">Required</Badge>}
                        </div>
                        {f.description && <p className="mt-1 max-w-sm text-xs text-muted-foreground">{f.description}</p>}
                      </TableCell>
                      <TableCell className="align-top">
                        <Select
                          value={column || NOT_IMPORTED}
                          onValueChange={(v) => setMapping((m) => ({ ...m, [f.key]: v === NOT_IMPORTED ? '' : v }))}
                        >
                          <SelectTrigger className={cn('h-11', missing && 'border-destructive')} aria-label={`Column for ${f.label}`}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={NOT_IMPORTED}>Do not import</SelectItem>
                            {sheet.columns.map((c) => (
                              <SelectItem key={c} value={c}>{c}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        {missing && <p className="mt-1 text-xs text-destructive">Choose a column for this required field.</p>}
                      </TableCell>
                      <TableCell className="hidden max-w-xs align-top text-sm text-muted-foreground md:table-cell">
                        {samples.length > 0 ? samples.map((s, i) => <div key={i} className="truncate">{s}</div>) : <span>-</span>}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>

          {entity.options.length > 0 && (
            <Card>
              <CardContent className="space-y-5 p-5">
                <h3 className="font-medium">Options</h3>
                {entity.options.map((o) => (
                  <div key={o.key} className="flex flex-wrap items-center justify-between gap-3">
                    <div className="max-w-md">
                      <Label htmlFor={`opt-${o.key}`}>{o.label}</Label>
                      {o.help && <p className="text-xs text-muted-foreground">{o.help}</p>}
                    </div>
                    {o.type === 'boolean' && (
                      <Switch id={`opt-${o.key}`} checked={options[o.key] !== false} onCheckedChange={(v) => setOptions((cur) => ({ ...cur, [o.key]: v }))} />
                    )}
                    {o.type === 'text' && (
                      <Input id={`opt-${o.key}`} className="h-11 w-56" value={String(options[o.key] ?? '')} maxLength={64} onChange={(e) => setOptions((cur) => ({ ...cur, [o.key]: e.target.value }))} />
                    )}
                    {o.type === 'select' && (
                      <Select value={String(options[o.key] ?? o.default)} onValueChange={(v) => setOptions((cur) => ({ ...cur, [o.key]: v }))}>
                        <SelectTrigger id={`opt-${o.key}`} className="h-11 w-56"><SelectValue /></SelectTrigger>
                        <SelectContent>{o.choices?.map((c) => <SelectItem key={c} value={c}>{c.replace(/_/g, ' ')}</SelectItem>)}</SelectContent>
                      </Select>
                    )}
                  </div>
                ))}
              </CardContent>
            </Card>
          )}

          <div className="flex flex-wrap justify-between gap-3">
            <Button variant="outline" className="min-h-11" onClick={() => setStep('choose')}>
              <ArrowLeft className="mr-2 h-4 w-4" aria-hidden="true" /> Back
            </Button>
            <Button className="min-h-11" disabled={effectiveMissing.length > 0} onClick={runReview}>
              Check my data <ArrowRight className="ml-2 h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        </div>
      )}

      {(step === 'review' || step === 'importing') && entity && sheet && (
        <div className="space-y-6">
          <div>
            <h2 className="text-lg font-semibold">{step === 'importing' ? 'Importing' : 'Review before importing'}</h2>
            <p className="text-sm text-muted-foreground">
              {step === 'importing'
                ? 'Keep this page open until it finishes.'
                : 'Nothing has been saved yet. This is exactly what the import will do with each row.'}
            </p>
          </div>

          {runError && (
            <Alert variant="destructive" role="alert">
              <AlertCircle className="h-4 w-4" aria-hidden="true" />
              <AlertTitle>{step === 'review' ? 'Something went wrong' : 'Import stopped'}</AlertTitle>
              <AlertDescription>{runError}</AlertDescription>
            </Alert>
          )}

          {(step === 'importing' || (!dryResults && !runError)) && (
            <div className="space-y-2 rounded-xl border p-5" role="status" aria-live="polite">
              <div className="flex items-center justify-between text-sm">
                <span className="flex items-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  {step === 'importing' ? 'Importing rows' : 'Checking rows'}
                </span>
                <span className="tabular-nums text-muted-foreground">
                  {progress.done.toLocaleString()} of {progress.total.toLocaleString()}
                </span>
              </div>
              <Progress value={progress.total ? (progress.done / progress.total) * 100 : 0} aria-label="Progress" />
              <div className="pt-2">
                <Button variant="outline" className="min-h-11" onClick={() => abortRef.current?.abort()}>Cancel</Button>
              </div>
            </div>
          )}

          {dry && step === 'review' && (
            <>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <Stat label="Will be created" value={dry.created} tone="good" />
                <Stat label="Will be updated" value={dry.updated} tone="warn" />
                <Stat label="Unchanged or skipped" value={dry.skipped} tone="muted" />
                <Stat label="Rows with errors" value={dry.errors} tone={dry.errors ? 'bad' : 'muted'} />
              </div>

              {dry.errors > 0 && (
                <Alert>
                  <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                  <AlertTitle>{dry.errors.toLocaleString()} rows will be skipped</AlertTitle>
                  <AlertDescription>
                    Fix them in your file and import again, or continue with the rest. Importing the same file twice never creates duplicates.
                  </AlertDescription>
                </Alert>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div role="tablist" aria-label="Rows to show" className="inline-flex rounded-lg bg-muted p-1">
                  {(['issues', 'all'] as const).map((m) => (
                    <button
                      key={m}
                      role="tab"
                      aria-selected={filter === m}
                      onClick={() => setFilter(m)}
                      className={cn('min-h-9 rounded-md px-4 text-sm', filter === m ? 'bg-background font-medium shadow-sm' : 'text-muted-foreground')}
                    >
                      {m === 'issues' ? `Problems (${dryResults!.filter((r) => r.status === 'error' || r.warnings.length > 0).length})` : `All rows (${dry.total})`}
                    </button>
                  ))}
                </div>
                {(dry.errors > 0 || dry.warnings > 0) && (
                  <Button variant="outline" className="min-h-11" onClick={() => downloadReport(dryResults!)}>
                    <Download className="mr-2 h-4 w-4" aria-hidden="true" /> Download problem report
                  </Button>
                )}
              </div>

              <ResultsTable results={dryResults!} rows={sheet.rows} columns={sheet.columns} mode={filter} />

              <div className="flex flex-wrap justify-between gap-3">
                <Button variant="outline" className="min-h-11" onClick={() => setStep('map')}>
                  <ArrowLeft className="mr-2 h-4 w-4" aria-hidden="true" /> Back to columns
                </Button>
                <Button className="min-h-11" disabled={importable === 0} onClick={runImport}>
                  Import {importable.toLocaleString()} {importable === 1 ? 'row' : 'rows'}
                </Button>
              </div>
            </>
          )}
        </div>
      )}

      {step === 'done' && entity && sheet && final && (
        <div className="space-y-6">
          <div className="flex items-center gap-3">
            <CheckCircle2 className="h-8 w-8 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            <div>
              <h2 className="text-lg font-semibold">Import finished</h2>
              <p className="text-sm text-muted-foreground">{entity.label} from {file?.fileName}</p>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4" role="status">
            <Stat label="Created" value={final.created} tone="good" />
            <Stat label="Updated" value={final.updated} tone="warn" />
            <Stat label="Unchanged or skipped" value={final.skipped} tone="muted" />
            <Stat label="Failed" value={final.errors} tone={final.errors ? 'bad' : 'muted'} />
          </div>
          {entity.id === 'users' && finalResults?.some((r) => r.invite) && (
            <Alert>
              <AlertCircle className="h-4 w-4" aria-hidden="true" />
              <AlertTitle>Invitations</AlertTitle>
              <AlertDescription>
                {finalResults.filter((r) => r.invite === 'sent').length} e-mails sent.
                {finalResults.some((r) => r.invite && r.invite !== 'sent') &&
                  ` ${finalResults.filter((r) => r.invite && r.invite !== 'sent').length} could not be e-mailed; use Resend on the Users page after e-mail is configured.`}
              </AlertDescription>
            </Alert>
          )}
          {(final.errors > 0 || final.warnings > 0) && (
            <>
              <div className="flex items-center justify-between">
                <h3 className="font-medium">Rows that need attention</h3>
                <Button variant="outline" className="min-h-11" onClick={() => downloadReport(finalResults!)}>
                  <Download className="mr-2 h-4 w-4" aria-hidden="true" /> Download problem report
                </Button>
              </div>
              <ResultsTable results={finalResults!} rows={sheet.rows} columns={sheet.columns} mode="issues" />
            </>
          )}
          <div className="flex flex-wrap gap-3">
            <Button asChild className="min-h-11">
              <Link to={viewRouteFor(entity.id).view}>{viewRouteFor(entity.id).viewLabel}</Link>
            </Button>
            <Button variant="outline" className="min-h-11" onClick={reset}>Import another file</Button>
            {onCancel && <Button variant="ghost" className="min-h-11" onClick={onCancel}>Close</Button>}
          </div>
        </div>
      )}
    </div>
  );
};

export default ImportWizard;
