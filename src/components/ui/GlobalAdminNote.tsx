import React from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Info } from 'lucide-react';

export const GlobalAdminNote: React.FC = () => {
  return (
    <Alert className="mb-6">
      <Info className="h-4 w-4" />
      <AlertDescription>
        You are logged in as a Global Administrator. Use the tenant switcher in the header to select and manage specific organizations, or access global management features.
      </AlertDescription>
    </Alert>
  );
};