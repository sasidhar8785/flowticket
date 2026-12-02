import React, { useEffect, useState } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { apiClient } from '@/lib/api-client';
import CustomFieldsImpactAnalyzer from '../CustomFieldsImpactAnalyzer';
import CustomFieldsImpactManager from '../CustomFieldsImpactManager';
import FunctionalConditionBuilder from '../FunctionalConditionBuilder';
import { WorkflowFieldUsage } from '../WorkflowFieldUsage';
import CustomFieldsWorkflowTutorial from '../custom-fields/CustomFieldsWorkflowTutorial';
import EnhancedWorkflowControls from '../custom-fields/EnhancedWorkflowControls';
import CustomFieldConditionBuilder from '../custom-fields/CustomFieldConditionBuilder';

interface Props { onStartBuilding?: () => void }

/** Everything about workflows that use custom fields, in one place. */
export const CustomFieldsPanel: React.FC<Props> = ({ onStartBuilding }) => {
  const [section, setSection] = useState('tutorial');
  const [category, setCategory] = useState('Support');
  const [conditions, setConditions] = useState<any[]>([]);
  const [fields, setFields] = useState<any[]>([]);
  const [typed, setTyped] = useState<any>({});

  useEffect(() => {
    if (section !== 'typed') return;
    let cancelled = false;
    apiClient.request('/api/custom-fields-workflows/custom-fields')
      .then((r: any) => { if (!cancelled) setFields((Array.isArray(r) ? r : r?.fields || r?.custom_fields || []).map((f: any) => ({ ...f, name: f.name || f.field_name, label: f.label || f.display_name || f.name, type: f.type || f.field_type }))); })
      .catch(() => { if (!cancelled) setFields([]); });
    return () => { cancelled = true; };
  }, [section]);

  return (
    <Tabs value={section} onValueChange={setSection} className="space-y-4">
      <TabsList className="flex h-auto flex-wrap justify-start gap-1">
        <TabsTrigger value="tutorial" className="min-h-[44px]">Tutorial</TabsTrigger>
        <TabsTrigger value="system" className="min-h-[44px]">Enhanced system</TabsTrigger>
        <TabsTrigger value="usage" className="min-h-[44px]">Field usage</TabsTrigger>
        <TabsTrigger value="analyzer" className="min-h-[44px]">Impact analyzer</TabsTrigger>
        <TabsTrigger value="manager" className="min-h-[44px]">Impact manager</TabsTrigger>
        <TabsTrigger value="conditions" className="min-h-[44px]">Condition builder</TabsTrigger>
        <TabsTrigger value="typed" className="min-h-[44px]">Typed conditions</TabsTrigger>
      </TabsList>
      <TabsContent value="tutorial"><CustomFieldsWorkflowTutorial onComplete={onStartBuilding} /></TabsContent>
      <TabsContent value="system"><EnhancedWorkflowControls /></TabsContent>
      <TabsContent value="usage"><WorkflowFieldUsage /></TabsContent>
      <TabsContent value="analyzer"><CustomFieldsImpactAnalyzer /></TabsContent>
      <TabsContent value="manager"><CustomFieldsImpactManager /></TabsContent>
      <TabsContent value="conditions">
        <Card>
          <CardHeader>
            <CardTitle className="text-lg">Condition builder</CardTitle>
            <CardDescription>Build conditions on ticket fields and the custom fields of a category, then copy them into a workflow.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="max-w-xs space-y-1.5">
              <Label htmlFor="cfb-category">Category</Label>
              <Select value={category} onValueChange={setCategory}>
                <SelectTrigger id="cfb-category" className="h-11"><SelectValue /></SelectTrigger>
                <SelectContent>{['Support', 'Technical', 'Sales', 'General'].map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <FunctionalConditionBuilder ticketCategory={category} existingConditions={conditions} onConditionChange={setConditions} />
          </CardContent>
        </Card>
      </TabsContent>
      <TabsContent value="typed">
        <Card>
          <CardHeader><CardTitle className="text-lg">Typed custom field condition</CardTitle><CardDescription>Operators and inputs follow the type of the field you choose.</CardDescription></CardHeader>
          <CardContent><CustomFieldConditionBuilder customFields={fields} value={typed} onChange={setTyped} /></CardContent>
        </Card>
      </TabsContent>
    </Tabs>
  );
};
