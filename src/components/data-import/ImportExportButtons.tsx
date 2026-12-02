import React, { useCallback, useRef, useState } from 'react';
import { ChevronDown, Download, Loader2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { toast } from '@/hooks/use-toast';
import { useAuth } from '@/contexts/AuthContext';
import type { ExportFormat } from '@/lib/tabular';
import { dataImportService, type EntityDefinition, type EntityId, type Summary } from '@/services/dataImportService';
import { ImportWizard } from './ImportWizard';
import { getErrorMessage } from '@/lib/form-errors';

const ADMIN_ROLES = ['admin', 'tenant_admin', 'global_admin'];

/**
 * "Import" and "Export" buttons for a list page (CMDB, users, knowledge base ...). Import opens the same wizard as
 * Settings > Data import, locked to one data type. Rendered for administrators only.
 */
export const ImportExportButtons: React.FC<{ entityId: EntityId; onImported?: (summary: Summary) => void; className?: string; showExport?: boolean; exportLabel?: string }> = ({ entityId, onImported, className, showExport = true, exportLabel = 'Export' }) => {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [entities, setEntities] = useState<EntityDefinition[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const finishedRef = useRef<Summary | null>(null);

  const ensureEntities = useCallback(async () => {
    if (entities) return entities;
    try {
      const list = await dataImportService.getEntities();
      setEntities(list);
      return list;
    } catch (error) {
      setLoadError(getErrorMessage(error, 'Data import is not available'));
      return null;
    }
  }, [entities]);

  if (!ADMIN_ROLES.includes(user?.role || '')) return null;

  // The list behind the dialog is refreshed when the dialog closes: refreshing earlier can unmount a page that shows a
  // loading state while it reloads, and the dialog (with the import result) would disappear with it.
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next && finishedRef.current) {
      const summary = finishedRef.current;
      finishedRef.current = null;
      onImported?.(summary);
    }
  };

  const openImport = async () => {
    setLoadError(null);
    setOpen(true);
    await ensureEntities();
  };

  const runExport = async (format: ExportFormat) => {
    setExporting(true);
    try {
      const list = await ensureEntities();
      const entity = list?.find((e) => e.id === entityId);
      if (!entity) throw new Error('Export is not available');
      const total = await dataImportService.exportAll(entity, format);
      toast({ title: `${entity.label} exported`, description: `${total.toLocaleString()} rows downloaded.` });
    } catch (error) {
      toast({ title: 'Export failed', description: getErrorMessage(error, 'Please try again.'), variant: 'destructive' });
    } finally {
      setExporting(false);
    }
  };

  return (
    <>
      <div className={className ?? 'flex flex-wrap gap-2'}>
        <Button variant="outline" className="min-h-11" onClick={openImport}>
          <Upload className="mr-2 h-4 w-4" aria-hidden="true" /> Import
        </Button>
        {showExport && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" className="min-h-11" disabled={exporting}>
              {exporting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Download className="mr-2 h-4 w-4" aria-hidden="true" />}
              {exportLabel} <ChevronDown className="ml-1 h-4 w-4" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem className="min-h-11" onSelect={() => runExport('xlsx')}>Excel (.xlsx)</DropdownMenuItem>
            <DropdownMenuItem className="min-h-11" onSelect={() => runExport('csv')}>CSV (.csv)</DropdownMenuItem>
            <DropdownMenuItem className="min-h-11" onSelect={() => runExport('json')}>JSON (.json)</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        )}
      </div>

      <Dialog open={open} onOpenChange={handleOpenChange}>
        <DialogContent className="max-h-[90vh] max-w-4xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Import {entities?.find((e) => e.id === entityId)?.label || 'data'}</DialogTitle>
            <DialogDescription>CSV, Excel or JSON. You will see what happens to every row before anything is saved.</DialogDescription>
          </DialogHeader>
          {loadError ? (
            <Alert variant="destructive"><AlertDescription>{loadError}</AlertDescription></Alert>
          ) : !entities ? (
            <div className="flex items-center gap-2 py-8 text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading</div>
          ) : (
            <ImportWizard entities={entities} entityId={entityId} onFinished={(summary) => { finishedRef.current = summary; }} onCancel={() => handleOpenChange(false)} />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
};

export default ImportExportButtons;
