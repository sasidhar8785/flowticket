import React, { useRef } from 'react';
import { AlertTriangle, Check, Copy, Database, FileSpreadsheet, KeyRound, Link2, Loader2, RefreshCw, Upload } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { formatDateTime } from '@/lib/datetime';
import { apiClient } from '@/lib/api-client';
import type { DataSource, DataSourceCapabilities, DataSourceConfig } from '@/services/dynamicCustomFieldsService';

interface Props {
  source: Partial<DataSource>;
  onConfigChange: (patch: Partial<DataSourceConfig>) => void;
  editing: boolean;
  capabilities: DataSourceCapabilities | null;
  capabilitiesError: string | null;
  /** File source: the file chosen in this dialog; it is uploaded when the source is saved. */
  pendingFile: File | null;
  onPendingFile: (file: File | null) => void;
  /** Webhook source: rotate the signing secret (edit mode) */
  onRotateSecret: () => void;
  rotating: boolean;
}

/** Full URL of a push endpoint (the gateway origin + the path the server reports). */
export function webhookUrl(path?: string): string {
  const base = apiClient.getBaseUrl() || window.location.origin;
  return `${base.replace(/\/$/, '')}${path || ''}`;
}

function FieldMapping({ source, onConfigChange, valuePlaceholder, hint }: Pick<Props, 'source' | 'onConfigChange'> & { valuePlaceholder: string; hint: string }) {
  const c = source.configuration || {};
  return (
    <div className="space-y-2">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="ds-value-field">Value field</Label>
          <Input id="ds-value-field" className="min-h-[44px]" value={c.value_field || ''} onChange={(e) => onConfigChange({ value_field: e.target.value })} placeholder={valuePlaceholder} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="ds-label-field">Label field</Label>
          <Input id="ds-label-field" className="min-h-[44px]" value={c.label_field || ''} onChange={(e) => onConfigChange({ label_field: e.target.value })} placeholder="name" />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

function CopyField({ label, value, id }: { label: string; value: string; id: string }) {
  const [copied, setCopied] = React.useState(false);
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input id={id} readOnly value={value} className="min-h-[44px] font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="h-11 w-11 shrink-0"
          aria-label={`Copy ${label.toLowerCase()}`}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value);
              setCopied(true);
              setTimeout(() => setCopied(false), 1500);
            } catch {
              /* the field is selectable */
            }
          }}
        >
          {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
        </Button>
      </div>
    </div>
  );
}

/** The settings of the database, file and webhook source types (REST API sources have their own form). */
export const DataSourceTypeFields: React.FC<Props> = ({
  source, onConfigChange, editing, capabilities, capabilitiesError, pendingFile, onPendingFile, onRotateSecret, rotating,
}) => {
  const fileInput = useRef<HTMLInputElement>(null);
  const c = source.configuration || {};

  if (capabilitiesError) {
    return (
      <Alert variant="destructive">
        <AlertTriangle className="h-4 w-4" aria-hidden="true" />
        <AlertTitle>Couldn't check what this server supports</AlertTitle>
        <AlertDescription>{capabilitiesError}</AlertDescription>
      </Alert>
    );
  }

  if (source.type === 'database') {
    const db = c.db_config || {};
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-2 text-sm font-medium"><Database className="h-4 w-4" aria-hidden="true" /> Database query</div>
        {capabilities && !capabilities.encryptionConfigured && (
          <Alert variant="destructive">
            <AlertTriangle className="h-4 w-4" aria-hidden="true" />
            <AlertTitle>Encryption key missing</AlertTitle>
            <AlertDescription>Set INTEGRATION_ENCRYPTION_KEY on the server so the connection string can be stored encrypted.</AlertDescription>
          </Alert>
        )}
        <div className="space-y-2">
          <Label htmlFor="ds-conn">Connection string</Label>
          <Input
            id="ds-conn"
            type="password"
            autoComplete="off"
            className="min-h-[44px] font-mono text-sm"
            value={db.connection_string || ''}
            onChange={(e) => onConfigChange({ db_config: { ...db, connection_string: e.target.value } })}
            placeholder={editing && db.has_connection ? 'Leave empty to keep the saved connection' : 'postgres://user:password@host:5432/database'}
          />
          <p className="text-xs text-muted-foreground">
            {editing && db.connection_preview ? <>Saved connection: <span className="font-mono">{db.connection_preview}</span>. </> : null}
            Stored encrypted and never shown again. Use a read-only database user. Private and internal hosts are refused.
            Add <span className="font-mono">?sslmode=disable</span> for a server without TLS.
            {capabilities && ` Available drivers: ${capabilities.databaseDrivers.join(', ')}.`}
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="ds-query">SELECT statement</Label>
          <Textarea
            id="ds-query"
            className="min-h-[120px] font-mono text-sm"
            value={db.query || ''}
            onChange={(e) => onConfigChange({ db_config: { ...db, query: e.target.value } })}
            placeholder="SELECT id AS value, name AS label FROM departments ORDER BY name"
            spellCheck={false}
          />
          <p className="text-xs text-muted-foreground">
            One read-only statement. It runs with a {capabilities ? Math.round(capabilities.dbTimeoutMs / 1000) : 8} second limit and returns at most {capabilities ? capabilities.maxRecords.toLocaleString() : '5,000'} rows.
          </p>
        </div>
        <FieldMapping source={source} onConfigChange={onConfigChange} valuePlaceholder="value" hint="Columns used for each option. Leave empty to use the columns named value and label (or id and name)." />
      </div>
    );
  }

  if (source.type === 'file') {
    const f = c.file_config || {};
    const formats = capabilities?.fileFormats ?? ['csv', 'json'];
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-2 text-sm font-medium"><FileSpreadsheet className="h-4 w-4" aria-hidden="true" /> Uploaded file</div>
        <div className="space-y-2">
          <Label htmlFor="ds-file">File</Label>
          <input
            ref={fileInput}
            id="ds-file"
            type="file"
            accept={[...formats.map((x) => `.${x}`), '.xlsx'].join(',')}
            className="sr-only"
            onChange={(e) => {
              onPendingFile(e.target.files?.[0] ?? null);
              e.target.value = '';
            }}
          />
          <div className="flex flex-wrap items-center gap-3 rounded-lg border p-3">
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => fileInput.current?.click()}>
              <Upload className="mr-2 h-4 w-4" aria-hidden="true" />
              {pendingFile || f.filename ? 'Choose another file' : 'Choose a file'}
            </Button>
            <div className="min-w-0 flex-1 text-sm">
              {pendingFile ? (
                <span>{pendingFile.name} <span className="text-muted-foreground">({Math.max(1, Math.round(pendingFile.size / 1024))} KB), uploaded when you save</span></span>
              ) : f.filename ? (
                <span>{f.filename} <span className="text-muted-foreground">· {f.rows?.toLocaleString() ?? 0} options{f.uploaded_at ? ` · ${formatDateTime(f.uploaded_at)}` : ''}</span></span>
              ) : (
                <span className="text-muted-foreground">No file yet</span>
              )}
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            CSV (comma, semicolon or tab separated, first row = column names) or JSON (an array of records or of values), up to {capabilities ? Math.round(capabilities.maxFileBytes / 1048576) : 5} MB.
            Excel workbooks (.xlsx) are accepted too: the first sheet is converted to CSV in your browser, so its first row must be the column names.
          </p>
        </div>
        <FieldMapping source={source} onConfigChange={onConfigChange} valuePlaceholder="code" hint="The columns (CSV) or keys (JSON) used for each option. Leave empty to use value and label, or id and name." />
        <div className="space-y-2">
          <Label htmlFor="ds-json-path">JSON path (optional)</Label>
          <Input id="ds-json-path" className="min-h-[44px]" value={c.data_path || ''} onChange={(e) => onConfigChange({ data_path: e.target.value })} placeholder="data.items" />
          <p className="text-xs text-muted-foreground">Only for JSON files whose records are nested.</p>
        </div>
      </div>
    );
  }

  if (source.type === 'webhook') {
    const hook = c.webhook_config;
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-2 text-sm font-medium"><Link2 className="h-4 w-4" aria-hidden="true" /> Push endpoint</div>
        {editing && hook?.endpoint ? (
          <>
            <CopyField id="ds-hook-url" label="Endpoint URL" value={webhookUrl(hook.endpoint)} />
            <div className="rounded-lg border p-3 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 font-medium"><KeyRound className="h-4 w-4" aria-hidden="true" /> Signing secret</div>
                  <p className="font-mono text-xs text-muted-foreground">{hook.secret_preview || 'not set'}</p>
                </div>
                <Button type="button" variant="outline" className="min-h-[44px]" onClick={onRotateSecret} disabled={rotating}>
                  {rotating ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />}
                  Rotate secret
                </Button>
              </div>
              <p className="mt-2 text-xs text-muted-foreground">
                {hook.delivery_count ? `${hook.delivery_count} ${hook.delivery_count === 1 ? 'push' : 'pushes'} received, last ${hook.last_delivery_at ? formatDateTime(hook.last_delivery_at) : 'never'}.` : 'Nothing has been pushed yet.'}
              </p>
            </div>
            <div className="rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground">
              <p className="mb-1 font-medium text-foreground">How to push options</p>
              <p>
                POST a JSON array (or an object with an <span className="font-mono">options</span> array) to the URL with the headers{' '}
                <span className="font-mono">X-Webhook-Timestamp</span> (unix seconds) and{' '}
                <span className="font-mono">X-Webhook-Signature: sha256=&lt;hex&gt;</span>, the HMAC-SHA256 of <span className="font-mono">timestamp.body</span> with the secret.
                Each push replaces all options.
              </p>
            </div>
          </>
        ) : (
          <Alert>
            <KeyRound className="h-4 w-4" aria-hidden="true" />
            <AlertTitle>Endpoint and secret are created when you save</AlertTitle>
            <AlertDescription>You will see the signing secret once. Other systems then push the option list to the endpoint.</AlertDescription>
          </Alert>
        )}
        <FieldMapping source={source} onConfigChange={onConfigChange} valuePlaceholder="id" hint="For pushed records (objects): the fields used as option value and label. Pushed plain values and { value, label } pairs need no mapping." />
        <div className="space-y-2">
          <Label htmlFor="ds-hook-path">Path to the records (optional)</Label>
          <Input id="ds-hook-path" className="min-h-[44px]" value={c.data_path || ''} onChange={(e) => onConfigChange({ data_path: e.target.value })} placeholder="payload.items" />
        </div>
      </div>
    );
  }

  return null;
};
