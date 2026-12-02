/**
 * Copy-paste connection snippets for the FlowTicket MCP server. Pure functions (no React) so they can be tested:
 * the URL and key go in exactly as given, never altered, and a missing key becomes an obvious placeholder.
 */

export const KEY_PLACEHOLDER = 'ft_your_key_here';

export interface Snippet {
  id: 'claude-code' | 'claude-desktop' | 'cursor' | 'vscode';
  label: string;
  /** Where the text goes (a file path or "Terminal"). */
  where: string;
  /** What to do with it, one sentence each. */
  steps: string[];
  code: string;
}

const json = (value: unknown) => JSON.stringify(value, null, 2);

export function buildSnippets(url: string, key?: string | null): Snippet[] {
  const k = key && key.trim() ? key.trim() : KEY_PLACEHOLDER;
  return [
    {
      id: 'claude-code',
      label: 'Claude Code',
      where: 'Terminal',
      steps: ['Run this once. Claude Code stores the connection for the project, or for you with --scope user.', 'Start Claude Code and type /mcp to check that flowticket is connected.'],
      code: `claude mcp add --transport http flowticket ${url} --header "Authorization: Bearer ${k}"`,
    },
    {
      id: 'claude-desktop',
      label: 'Claude Desktop',
      where: 'claude_desktop_config.json',
      steps: [
        'Open Claude Desktop, then Settings, Developer, Edit config. Add this entry under "mcpServers" and restart the app.',
        'It uses the mcp-remote bridge, which needs Node.js on your computer. The key stays in your local config file.',
      ],
      code: json({
        mcpServers: {
          flowticket: {
            command: 'npx',
            args: ['-y', 'mcp-remote', url, '--header', 'Authorization:${FLOWTICKET_AUTH}'],
            env: { FLOWTICKET_AUTH: `Bearer ${k}` },
          },
        },
      }),
    },
    {
      id: 'cursor',
      label: 'Cursor',
      where: '.cursor/mcp.json (project) or ~/.cursor/mcp.json (all projects)',
      steps: ['Create or edit the file and paste this. Cursor reloads MCP servers when the file changes.', 'Check Settings, MCP: flowticket should show a green dot and its tools.'],
      code: json({ mcpServers: { flowticket: { url, headers: { Authorization: `Bearer ${k}` } } } }),
    },
    {
      id: 'vscode',
      label: 'VS Code',
      where: '.vscode/mcp.json',
      steps: [
        'Create the file in your workspace and paste this. VS Code asks for the key the first time and keeps it out of the file.',
        'Open Copilot Chat in Agent mode, then Tools: flowticket appears in the list.',
      ],
      code: json({
        servers: { flowticket: { type: 'http', url, headers: { Authorization: 'Bearer ${input:flowticket-key}' } } },
        inputs: [{ type: 'promptString', id: 'flowticket-key', description: 'FlowTicket API key (starts with ft_)', password: true }],
      }),
    },
  ];
}
