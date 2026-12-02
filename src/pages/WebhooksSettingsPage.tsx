import React, { useEffect } from 'react';
import { OutboundWebhooksSettings } from '@/components/settings/OutboundWebhooksSettings';
import { HelpLink } from '@/components/help/HelpLink';

const WebhooksSettingsPage = () => {
  useEffect(() => {
    document.title = 'Webhooks | FlowTicket';
  }, []);

  return (
    <div className="page-wide space-y-6 py-2">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">Webhooks</h1>
        <p className="text-muted-foreground">Get notified in your own systems when tickets change.</p>
        <HelpLink doc="api/WEBHOOKS" className="-ml-1">Read the guide</HelpLink>
      </div>
      <OutboundWebhooksSettings />
    </div>
  );
};

export default WebhooksSettingsPage;
