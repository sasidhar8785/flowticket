import React from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { McpConnections } from './McpConnections';

/** Profile > Security: the assistants (Claude, ChatGPT ...) the signed-in person connected, each with Disconnect. */
export const McpMyConnections = () => (
  <Card>
    <CardHeader>
      <CardTitle>Connected assistants</CardTitle>
      <CardDescription>AI assistants you signed in to FlowTicket with. They act as you and can never do more than you can. Disconnecting one takes effect on its next request.</CardDescription>
    </CardHeader>
    <CardContent>
      <McpConnections mode="mine" />
    </CardContent>
  </Card>
);

export default McpMyConnections;
