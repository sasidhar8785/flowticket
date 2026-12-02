import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Cloud, HardDrive, Loader2, XCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { SettingsError, SettingsLayout, SettingsLoading } from '@/components/settings/SettingsLayout';
import { messageOf, storageApi, type StorageConfig, type StorageTestResult } from '@/services/organizationSettingsService';

const PROVIDERS: Record<string, { label: string; description: string }> = {
  local: { label: 'Server disk', description: 'Attachments are stored on the server running FlowTicket.' },
  aws: { label: 'Amazon S3', description: 'Attachments are stored in an Amazon S3 bucket.' },
  azure: { label: 'Azure Blob Storage', description: 'Attachments are stored in an Azure Blob Storage container.' },
};

const TYPE_LABELS: Record<string, string> = {
  'image/jpeg': 'JPEG images',
  'image/png': 'PNG images',
  'image/gif': 'GIF images',
  'image/webp': 'WebP images',
  'application/pdf': 'PDF documents',
  'text/plain': 'Plain text',
  'text/csv': 'CSV files',
  'application/msword': 'Word documents (.doc)',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'Word documents (.docx)',
  'application/zip': 'ZIP archives',
  'application/json': 'JSON files',
};

const formatBytes = (bytes: number) => (bytes >= 1024 * 1024 ? `${Math.round(bytes / (1024 * 1024))} MB` : `${Math.round(bytes / 1024)} KB`);

const Row: React.FC<{ label: string; value: React.ReactNode }> = ({ label, value }) => (
  <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 py-3">
    <dt className="text-sm text-muted-foreground">{label}</dt>
    <dd className="min-w-0 break-all text-right text-sm font-medium">{value}</dd>
  </div>
);

/**
 * Settings > File storage (administrators): where ticket attachments are kept, the size limit and the allowed file
 * types, read from the files service, with a test that writes and removes a file on the active storage.
 * Storage is chosen through the server's environment (STORAGE_PROVIDER ...) so it can't be changed from here.
 */
const FileStorageSettings: React.FC = () => {
  const [config, setConfig] = useState<StorageConfig | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<StorageTestResult | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setConfig(await storageApi.get());
    } catch (e) {
      setError(messageOf(e, "The storage settings couldn't be loaded."));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const test = async () => {
    setTesting(true);
    setResult(null);
    try {
      setResult(await storageApi.test());
    } catch (e) {
      setResult({ success: false, error: messageOf(e, "The storage test couldn't run.") });
    } finally {
      setTesting(false);
    }
  };

  const provider = config ? PROVIDERS[config.provider] ?? { label: config.provider, description: '' } : null;
  const Icon = config?.provider === 'local' ? HardDrive : Cloud;

  return (
    <SettingsLayout title="File storage" description="Where ticket attachments are kept and what people may upload.">
      {error ? (
        <SettingsError message={error} onRetry={load} />
      ) : !config || !provider ? (
        <SettingsLoading label="Loading storage settings…" />
      ) : (
        <>
          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-3">
                  <Icon className="h-6 w-6 text-primary" aria-hidden={true} />
                  <div>
                    <CardTitle className="text-lg">{provider.label}</CardTitle>
                    <CardDescription>{provider.description}</CardDescription>
                  </div>
                </div>
                <Badge variant={config.initialized === false ? 'secondary' : 'default'}>{config.initialized === false ? 'Not ready' : 'Active'}</Badge>
              </div>
            </CardHeader>
            <CardContent>
              <dl className="divide-y border-t">
                <Row label="Maximum file size" value={formatBytes(config.maxFileSize)} />
                {config.config.uploadDir && <Row label="Folder" value={config.config.uploadDir} />}
                {config.config.bucket && <Row label="Bucket" value={config.config.bucket} />}
                {config.config.region && <Row label="Region" value={config.config.region} />}
                {config.config.endpoint && <Row label="Endpoint" value={config.config.endpoint} />}
                {config.config.containerName && <Row label="Container" value={config.config.containerName} />}
              </dl>
              <p className="mt-4 text-sm text-muted-foreground">
                Storage is set by whoever runs your server (the STORAGE_PROVIDER settings), so it can’t be changed from here.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Test the connection</CardTitle>
              <CardDescription>Writes a small test file to the active storage and removes it again.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <Button type="button" variant="outline" className="min-h-[44px]" disabled={testing} onClick={test}>
                {testing && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden={true} />}
                Run storage test
              </Button>
              {result && (
                <p role={result.success ? 'status' : 'alert'} className={`flex items-start gap-2 text-sm ${result.success ? 'text-green-700 dark:text-green-400' : 'text-destructive'}`}>
                  {result.success ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" aria-hidden={true} /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden={true} />}
                  {result.success ? result.message || 'Storage works.' : result.error || result.message || 'The storage test failed.'}
                </p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-lg">Allowed file types</CardTitle>
              <CardDescription>Uploads of any other type are rejected.</CardDescription>
            </CardHeader>
            <CardContent>
              {config.allowedTypes.length === 0 ? (
                <p className="text-sm text-muted-foreground">No file types are allowed right now.</p>
              ) : (
                <ul className="flex flex-wrap gap-2">
                  {config.allowedTypes.map((type) => (
                    <li key={type}>
                      <Badge variant="secondary" title={type} className="min-h-[28px] px-3">{TYPE_LABELS[type] ?? type}</Badge>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </SettingsLayout>
  );
};

export default FileStorageSettings;
