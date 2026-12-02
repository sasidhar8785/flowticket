import React, { useState } from 'react';
import { Download, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/hooks/use-toast';
import type { ExportFormat } from '@/lib/tabular';
import { dataImportService, downloadTemplate, type EntityDefinition } from '@/services/dataImportService';
import { getErrorMessage } from '@/lib/form-errors';

/**
 * Exports use the same column names as the importer, so a downloaded file can be edited and imported again.
 */
export const ExportPanel: React.FC<{ entities: EntityDefinition[] }> = ({ entities }) => {
  const [format, setFormat] = useState<ExportFormat>('xlsx');
  const [busy, setBusy] = useState<string | null>(null);
  const [count, setCount] = useState(0);

  const run = async (entity: EntityDefinition) => {
    setBusy(entity.id);
    setCount(0);
    try {
      const total = await dataImportService.exportAll(entity, format, setCount);
      toast({ title: `${entity.label} exported`, description: `${total.toLocaleString()} rows downloaded.` });
    } catch (error) {
      toast({ title: `Could not export ${entity.label.toLowerCase()}`, description: getErrorMessage(error, 'Please try again.'), variant: 'destructive' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-4">
        <div className="space-y-2">
          <label htmlFor="export-format" className="text-sm font-medium">File format</label>
          <Select value={format} onValueChange={(v) => setFormat(v as ExportFormat)}>
            <SelectTrigger id="export-format" className="h-11 w-56"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="xlsx">Excel (.xlsx)</SelectItem>
              <SelectItem value="csv">CSV (.csv)</SelectItem>
              <SelectItem value="json">JSON (.json)</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <p className="max-w-xl text-sm text-muted-foreground">Exports contain everything in your organization for that data type and use the same columns as the importer.</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {entities.filter((e) => e.exportable).map((e) => (
          <Card key={e.id}>
            <CardContent className="flex h-full flex-col gap-3 p-4">
              <div>
                <div className="font-medium">{e.label}</div>
                <p className="text-sm text-muted-foreground">{e.description}</p>
              </div>
              <div className="mt-auto flex flex-wrap gap-2">
                <Button className="min-h-11" disabled={busy !== null} onClick={() => run(e)}>
                  {busy === e.id ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Download className="mr-2 h-4 w-4" aria-hidden="true" />}
                  {busy === e.id ? `${count.toLocaleString()} rows` : 'Export'}
                </Button>
                <Button variant="ghost" className="min-h-11" onClick={() => downloadTemplate(e, format)}>Template</Button>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
};

export default ExportPanel;
