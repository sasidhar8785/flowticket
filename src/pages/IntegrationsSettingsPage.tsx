import React, { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import IntegrationsSettings from "@/components/settings/IntegrationsSettings";
import InboundChannelsSettings from "@/components/settings/inbound/InboundChannelsSettings";
import ConnectYourSystems from "@/components/settings/inbound/ConnectYourSystems";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { HelpLink } from '@/components/help/HelpLink';
import McpServersSettings from "@/components/settings/integrations/mcp-client/McpServersSettings";
import McpServerSettings from "@/components/settings/integrations/mcp/McpServerSettings";

const TABS = ["connect", "connections", "inbound", "mcp", "mcp-client"];

const IntegrationsSettingsPage = () => {
  const [params] = useSearchParams();
  // /settings/integrations opens "Connect your systems", the overview of every way to raise tickets from other systems
  // /settings/integrations?tab=inbound&focus=form opens the Inbound tab scrolled to one section (email, webhook, form, slack)
  // /settings/integrations?tab=mcp-client opens the MCP servers tab (linked from the workflow form)
  // /settings/integrations?tab=mcp opens "AI assistants" (FlowTicket as an MCP server for Claude, Cursor, ...)
  const initial = params.get("tab") || "";
  const [tab, setTab] = useState(TABS.includes(initial) ? initial : "connect");
  const [focus, setFocus] = useState<string | undefined>(params.get("focus") || undefined);
  useEffect(() => {
    document.title = "Integrations | FlowTicket";
  }, []);

  const open = (next: string, section?: string) => {
    setFocus(section);
    setTab(next);
    if (!section) window.scrollTo({ top: 0 });
  };

  return (
    <div className="page-wide space-y-6 py-2">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">Integrations</h1>
        <p className="text-muted-foreground">
          Connect your other systems to FlowTicket: let them raise tickets (REST API, webhooks, e-mail, web forms, Slack, AI assistants, workflows) and send ticket updates out to Slack, Teams, Jira, ServiceNow, PagerDuty and more.
        </p>
        <HelpLink doc="guides/INTAKE_CHANNELS" className="-ml-1">Read the guide</HelpLink>
      </div>

      <Tabs value={tab} onValueChange={(v) => open(v)} className="space-y-6">
        <TabsList className="max-w-full justify-start overflow-x-auto">
          <TabsTrigger value="connect" className="min-h-11">Connect your systems</TabsTrigger>
          <TabsTrigger value="connections" className="min-h-11">Connections</TabsTrigger>
          <TabsTrigger value="inbound" className="min-h-11">Inbound</TabsTrigger>
          <TabsTrigger value="mcp" className="min-h-11">AI assistants</TabsTrigger>
          <TabsTrigger value="mcp-client" className="min-h-11">MCP servers</TabsTrigger>
        </TabsList>
        <TabsContent value="connect" className="space-y-6">
          <ConnectYourSystems nav={{ openTab: (t, section) => open(t, section) }} />
        </TabsContent>
        <TabsContent value="connections" className="space-y-6">
          <IntegrationsSettings onOpenInbound={() => open("inbound")} onOpenAssistants={() => open("mcp")} onOpenConnect={() => open("connect")} />
        </TabsContent>
        <TabsContent value="inbound">
          <InboundChannelsSettings focus={focus} />
        </TabsContent>
        <TabsContent value="mcp">
          <McpServerSettings />
        </TabsContent>
        <TabsContent value="mcp-client">
          <McpServersSettings />
        </TabsContent>
      </Tabs>
    </div>
  );
};

export default IntegrationsSettingsPage;
