import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, Loader2 } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAuth } from '@/contexts/AuthContext';
import { ImportWizard } from '@/components/data-import/ImportWizard';
import { ExportPanel } from '@/components/data-import/ExportPanel';
import { dataImportService, type EntityDefinition } from '@/services/dataImportService';
import { getErrorMessage } from '@/lib/form-errors';

const ADMIN_ROLES = ['admin', 'tenant_admin', 'global_admin'];

const DataImportPage = () => {
  const { user } = useAuth();
  const isAdmin = ADMIN_ROLES.includes(user?.role || '');
  const [entities, setEntities] = useState<EntityDefinition[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    document.title = 'Data import | FlowTicket';
  }, []);

  const load = useCallback(async () => {
    setError(null);
    try {
      setEntities(await dataImportService.getEntities());
    } catch (e) {
      setError(getErrorMessage(e, 'Data import could not be loaded'));
    }
  }, []);

  useEffect(() => {
    if (isAdmin) void load();
  }, [isAdmin, load]);

  return (
    <div className="page-wide space-y-6 py-2">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">Data import and export</h1>
        <p className="text-muted-foreground">Move tickets, people, assets and articles in from another system or a spreadsheet, and take them out again.</p>
      </div>

      {!isAdmin ? (
        <p className="text-sm text-muted-foreground">Only administrators can import or export data.</p>
      ) : error ? (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" aria-hidden="true" />
          <AlertTitle>Data import is not available</AlertTitle>
          <AlertDescription className="space-y-3">
            <p>{error}</p>
            <Button variant="outline" className="min-h-11" onClick={load}>Try again</Button>
          </AlertDescription>
        </Alert>
      ) : !entities ? (
        <div className="flex items-center gap-2 text-muted-foreground" aria-busy="true"><Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Loading</div>
      ) : (
        <Tabs defaultValue="import" className="space-y-6">
          <TabsList>
            <TabsTrigger value="import" className="min-h-11">Import</TabsTrigger>
            <TabsTrigger value="export" className="min-h-11">Export</TabsTrigger>
          </TabsList>
          <TabsContent value="import"><ImportWizard entities={entities} /></TabsContent>
          <TabsContent value="export"><ExportPanel entities={entities} /></TabsContent>
        </Tabs>
      )}
    </div>
  );
};

export default DataImportPage;
