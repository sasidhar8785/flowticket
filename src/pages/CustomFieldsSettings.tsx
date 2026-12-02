import React, { useEffect } from 'react';
import CustomFieldsManager from '@/components/customFields/CustomFieldsManager';
import EnhancedCustomFieldsManager from '@/components/customFields/EnhancedCustomFieldsManager';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { HelpLink } from '@/components/help/HelpLink';

const CustomFieldsSettings = () => {
  useEffect(() => {
    document.title = 'Custom fields | Flow Ticket Verse';
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">Custom fields</h1>
        <p className="text-muted-foreground">
          Add fields to tickets to capture extra information. Choose which ticket categories ask for each field, whether it is required and whether customers see it.
        </p>
        <HelpLink doc="guides/CUSTOM_FIELD_TEMPLATES_GUIDE" className="-ml-1">Read the guide</HelpLink>
      </div>

      <Tabs defaultValue="enhanced" className="space-y-6">
        <TabsList>
          <TabsTrigger value="enhanced" className="min-h-[44px]">All fields</TabsTrigger>
          <TabsTrigger value="basic" className="min-h-[44px]">Quick editor</TabsTrigger>
        </TabsList>

        <TabsContent value="enhanced">
          <EnhancedCustomFieldsManager tenantId={localStorage.getItem('currentTenantId') || ''} />
        </TabsContent>

        <TabsContent value="basic">
          <CustomFieldsManager />
        </TabsContent>
      </Tabs>
    </div>
  );
};

export default CustomFieldsSettings;
