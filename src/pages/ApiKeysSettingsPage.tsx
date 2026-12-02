import React, { useEffect } from 'react';
import { ApiKeysSettings } from '@/components/settings/ApiKeysSettings';
import { OAuthAppsSettings } from '@/components/settings/OAuthAppsSettings';
import { HelpLink } from '@/components/help/HelpLink';

const ApiKeysSettingsPage = () => {
  useEffect(() => {
    document.title = 'API access | FlowTicket';
  }, []);

  return (
    <div className="page-wide space-y-6 py-2">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">API access</h1>
        <p className="text-muted-foreground">API keys for scripts and OAuth applications for integrations that sign people in.</p>
        <HelpLink doc="api/API_KEYS" className="-ml-1">Read the guide</HelpLink>
      </div>
      <ApiKeysSettings />
      <OAuthAppsSettings />
    </div>
  );
};

export default ApiKeysSettingsPage;
