/**
 * Copy-paste examples shown on "Connect your systems". Plain strings built from the real base URL of this helpdesk, with
 * obvious placeholders (YOUR_API_KEY, ...) where a secret belongs: no example ever contains a real key or secret.
 */
import type { MethodId } from '@/services/inboundChannelsService';

export interface Example {
  label: string;
  code: string;
}

export const LANGUAGES = ['curl', 'Node.js', 'Python', 'PowerShell', 'PHP'] as const;

const joinLines = (lines: string[]) => lines.join('\n');

/** REST API: create a ticket with an API key (idempotent through the Idempotency-Key header). */
export function apiCreateExamples(base: string): Example[] {
  const url = `${base}/api/tickets`;
  return [
    {
      label: 'curl',
      code: joinLines([
        `curl -X POST "${url}" \\`,
        `  -H "X-API-Key: YOUR_API_KEY" \\`,
        `  -H "Content-Type: application/json" \\`,
        `  -H "Idempotency-Key: order-1042-printer" \\`,
        `  -d '{"title":"Printer on fire","description":"Third floor, room 3.14","category":"General","priority":"high"}'`,
      ]),
    },
    {
      label: 'Node.js',
      code: joinLines([
        `const response = await fetch('${url}', {`,
        `  method: 'POST',`,
        `  headers: {`,
        `    'X-API-Key': process.env.FLOWTICKET_API_KEY,`,
        `    'Content-Type': 'application/json',`,
        `    'Idempotency-Key': 'order-1042-printer', // a retry returns the same ticket`,
        `  },`,
        `  body: JSON.stringify({`,
        `    title: 'Printer on fire',`,
        `    description: 'Third floor, room 3.14',`,
        `    category: 'General',`,
        `    priority: 'high',`,
        `  }),`,
        `});`,
        `const { data } = await response.json();`,
        `console.log(data.id); // TICK-123`,
      ]),
    },
    {
      label: 'Python',
      code: joinLines([
        `import os, requests`,
        ``,
        `response = requests.post(`,
        `    "${url}",`,
        `    headers={"X-API-Key": os.environ["FLOWTICKET_API_KEY"], "Idempotency-Key": "order-1042-printer"},`,
        `    json={"title": "Printer on fire", "description": "Third floor, room 3.14", "category": "General", "priority": "high"},`,
        `    timeout=15,`,
        `)`,
        `response.raise_for_status()`,
        `print(response.json()["data"]["id"])  # TICK-123`,
      ]),
    },
    {
      label: 'PowerShell',
      code: joinLines([
        `$body = @{ title = 'Printer on fire'; description = 'Third floor, room 3.14'; category = 'General'; priority = 'high' } | ConvertTo-Json`,
        `$headers = @{ 'X-API-Key' = $env:FLOWTICKET_API_KEY; 'Idempotency-Key' = 'order-1042-printer' }`,
        `$ticket = Invoke-RestMethod -Method Post -Uri '${url}' -Headers $headers -ContentType 'application/json' -Body $body`,
        `$ticket.data.id   # TICK-123`,
      ]),
    },
    {
      label: 'PHP',
      code: joinLines([
        `<?php`,
        `$ch = curl_init('${url}');`,
        `curl_setopt_array($ch, [`,
        `  CURLOPT_POST => true,`,
        `  CURLOPT_RETURNTRANSFER => true,`,
        `  CURLOPT_HTTPHEADER => [`,
        `    'X-API-Key: ' . getenv('FLOWTICKET_API_KEY'),`,
        `    'Content-Type: application/json',`,
        `    'Idempotency-Key: order-1042-printer',`,
        `  ],`,
        `  CURLOPT_POSTFIELDS => json_encode([`,
        `    'title' => 'Printer on fire', 'description' => 'Third floor, room 3.14',`,
        `    'category' => 'General', 'priority' => 'high',`,
        `  ]),`,
        `]);`,
        `$ticket = json_decode(curl_exec($ch), true)['data']['id']; // TICK-123`,
      ]),
    },
  ];
}

/** Signed webhook (FlowTicket's own scheme: timestamp + HMAC-SHA256 of the raw body). */
export function signedWebhookExamples(url: string): Example[] {
  return [
    {
      label: 'curl',
      code: joinLines([
        `BODY='{"title":"Disk almost full on db-1","priority":"high","external_id":"alert-1042"}'`,
        `TS=$(date +%s)`,
        `SIG=$(printf '%s.%s' "$TS" "$BODY" | openssl dgst -sha256 -hmac "$WEBHOOK_SECRET" -hex | sed 's/^.* //')`,
        `curl -X POST "${url}" -H "Content-Type: application/json" \\`,
        `  -H "X-Webhook-Timestamp: $TS" -H "X-Webhook-Signature: sha256=$SIG" -d "$BODY"`,
      ]),
    },
    {
      label: 'Node.js',
      code: joinLines([
        `import crypto from 'node:crypto';`,
        ``,
        `const body = JSON.stringify({ title: 'Disk almost full on db-1', priority: 'high', external_id: 'alert-1042' });`,
        `const ts = Math.floor(Date.now() / 1000);`,
        `const sig = crypto.createHmac('sha256', process.env.WEBHOOK_SECRET).update(\`\${ts}.\${body}\`).digest('hex');`,
        `await fetch('${url}', {`,
        `  method: 'POST',`,
        `  headers: { 'Content-Type': 'application/json', 'X-Webhook-Timestamp': String(ts), 'X-Webhook-Signature': \`sha256=\${sig}\` },`,
        `  body, // sign the exact bytes you send`,
        `});`,
      ]),
    },
    {
      label: 'Python',
      code: joinLines([
        `import hashlib, hmac, json, os, time, requests`,
        ``,
        `body = json.dumps({"title": "Disk almost full on db-1", "priority": "high", "external_id": "alert-1042"})`,
        `ts = str(int(time.time()))`,
        `sig = hmac.new(os.environ["WEBHOOK_SECRET"].encode(), f"{ts}.{body}".encode(), hashlib.sha256).hexdigest()`,
        `requests.post("${url}", data=body, timeout=15, headers={`,
        `    "Content-Type": "application/json", "X-Webhook-Timestamp": ts, "X-Webhook-Signature": f"sha256={sig}"})`,
      ]),
    },
    {
      label: 'PowerShell',
      code: joinLines([
        `$body = '{"title":"Disk almost full on db-1","priority":"high","external_id":"alert-1042"}'`,
        `$ts = [string][int][double]::Parse((Get-Date -UFormat %s))`,
        `$hmac = New-Object System.Security.Cryptography.HMACSHA256 (,[Text.Encoding]::UTF8.GetBytes($env:WEBHOOK_SECRET))`,
        `$sig = ($hmac.ComputeHash([Text.Encoding]::UTF8.GetBytes("$ts.$body")) | ForEach-Object { $_.ToString('x2') }) -join ''`,
        `Invoke-RestMethod -Method Post -Uri '${url}' -ContentType 'application/json' -Body $body \``,
        `  -Headers @{ 'X-Webhook-Timestamp' = $ts; 'X-Webhook-Signature' = "sha256=$sig" }`,
      ]),
    },
    {
      label: 'PHP',
      code: joinLines([
        `<?php`,
        `$body = json_encode(['title' => 'Disk almost full on db-1', 'priority' => 'high', 'external_id' => 'alert-1042']);`,
        `$ts = time();`,
        `$sig = hash_hmac('sha256', "$ts.$body", getenv('WEBHOOK_SECRET'));`,
        `$ch = curl_init('${url}');`,
        `curl_setopt_array($ch, [CURLOPT_POST => true, CURLOPT_POSTFIELDS => $body, CURLOPT_RETURNTRANSFER => true, CURLOPT_HTTPHEADER => [`,
        `  'Content-Type: application/json', "X-Webhook-Timestamp: $ts", "X-Webhook-Signature: sha256=$sig"]]);`,
        `curl_exec($ch);`,
      ]),
    },
  ];
}

/** A form's own address, for people who build their own page: load the form (gets a session), then post it. */
export function formApiExamples(url: string): Example[] {
  return [
    {
      label: 'curl',
      code: joinLines([
        `# 1. load the form: the answer holds a one-time "session"`,
        `SESSION=$(curl -s "${url}" | jq -r .session)`,
        `sleep 2   # a session is accepted two seconds after it was issued`,
        `# 2. send the visitor's answers`,
        `curl -X POST "${url}" -H "Content-Type: application/json" -d "{`,
        `  \\"session\\": \\"$SESSION\\", \\"name\\": \\"Ann Visitor\\", \\"email\\": \\"ann@example.com\\",`,
        `  \\"subject\\": \\"Laptop will not boot\\", \\"description\\": \\"Black screen after the logo.\\"}"`,
        `# -> {"success":true,"reference":"TICK-123"}`,
      ]),
    },
    {
      label: 'JavaScript (browser)',
      code: joinLines([
        `const url = '${url}';`,
        `const { session } = await (await fetch(url)).json();`,
        `await new Promise((r) => setTimeout(r, 2100));`,
        `const res = await fetch(url, {`,
        `  method: 'POST',`,
        `  headers: { 'Content-Type': 'application/json' },`,
        `  body: JSON.stringify({ session, name: 'Ann Visitor', email: 'ann@example.com', subject: 'Laptop will not boot', description: 'Black screen after the logo.' }),`,
        `});`,
        `const { reference } = await res.json(); // TICK-123`,
        `// Your website must be listed under "Websites allowed to embed it" for the browser to allow this.`,
      ]),
    },
  ];
}

/** REST API: attach files to a ticket, list them and download one (scopes tickets:write / tickets:read). */
export function apiAttachmentExamples(base: string): Example[] {
  const url = `${base}/api/tickets/TICK-123/attachments`;
  return [
    {
      label: 'curl',
      code: joinLines([
        `# attach one or more files (a key with "Create and update tickets")`,
        `curl -X POST "${url}" \\`,
        `  -H "X-API-Key: YOUR_API_KEY" \\`,
        `  -F "files=@screenshot.png" -F "files=@server.log"`,
        ``,
        `# list the files of a ticket, then download one (a key that can read tickets)`,
        `curl "${url}" -H "X-API-Key: YOUR_API_KEY"`,
        `curl -OJ "${url}/FILE_ID" -H "X-API-Key: YOUR_API_KEY"`,
      ]),
    },
    {
      label: 'Node.js',
      code: joinLines([
        `import { openAsBlob } from 'node:fs';`,
        ``,
        `const form = new FormData();`,
        `form.append('files', await openAsBlob('./screenshot.png'), 'screenshot.png');`,
        `const response = await fetch('${url}', {`,
        `  method: 'POST',`,
        `  headers: { 'X-API-Key': process.env.FLOWTICKET_API_KEY }, // no Content-Type: fetch adds the boundary`,
        `  body: form,`,
        `});`,
        `console.log(await response.json()); // { success, files: [{ id, originalName, size, mimeType, url }] }`,
      ]),
    },
  ];
}

/** Short, plain examples for each way, for the cards on "Connect your systems". */
export function methodExamples(base: string): Record<MethodId, Example[]> {
  return {
    api: apiCreateExamples(base).slice(0, 3),
    webhook: [
      ...signedWebhookExamples(`${base}/api/inbound/webhooks/YOUR_WEBHOOK_TOKEN`).slice(0, 2),
      {
        label: 'Alertmanager',
        code: joinLines([
          `receivers:`,
          `  - name: flowticket`,
          `    webhook_configs:`,
          `      - url: "${base}/api/inbound/webhooks/YOUR_WEBHOOK_TOKEN"`,
          `        send_resolved: true`,
          `        http_config:`,
          `          authorization: { type: Bearer, credentials: "YOUR_WEBHOOK_SECRET" }`,
        ]),
      },
    ],
    form: [
      { label: 'Link', code: `${window.location.origin}/submit/YOUR_FORM_TOKEN` },
      { label: 'iframe', code: `<iframe src="${window.location.origin}/submit/YOUR_FORM_TOKEN?embed=1" title="Submit a request" style="width:100%;max-width:640px;height:760px;border:0" loading="lazy"></iframe>` },
      { label: 'Script', code: `<div id="flowticket-form"></div>\n<script src="${window.location.origin}/embed/flowticket-form.js" data-form="YOUR_FORM_TOKEN" async></script>` },
    ],
    email: [{ label: 'What people do', code: `To: your support address\nSubject: Printer on the third floor is jammed\n\nEvery new message becomes a ticket.\nA reply to the ticket e-mail is added to the same ticket.` }],
    slack: [{ label: 'In Slack', code: `/ticket !high Printer on the third floor is jammed | Room 3.14, paper stuck` }],
    teams: [
      { label: 'In Teams', code: `@FlowTicket !high Printer on the third floor is jammed\nRoom 3.14, paper stuck` },
      { label: 'Callback URL', code: `${base}/api/inbound/teams/YOUR_TEAMS_TOKEN` },
    ],
    mcp: [
      { label: 'Claude Code', code: `claude mcp add --transport http flowticket ${base.replace(/\/api.*$/, '')}/mcp --header "Authorization: Bearer YOUR_API_KEY"` },
      { label: 'Then ask', code: `"Open a high priority ticket: the printer on the third floor is jammed."` },
    ],
    workflow: [
      {
        label: 'API call',
        code: joinLines([
          `curl -X POST "${base}/api/workflows/YOUR_WORKFLOW_ID/trigger" \\`,
          `  -H "X-API-Key: YOUR_API_KEY" -H "Content-Type: application/json" \\`,
          `  -d '{"payload":{"title":"Disk almost full","host":"db-1"}}'`,
        ]),
      },
    ],
  };
}

/** The three ways to put a form on a website. */
export function formEmbedSnippets({ appOrigin, apiBase, token }: { appOrigin: string; apiBase: string; token: string }): Example[] {
  const sameOrigin = apiBase.replace(/\/+$/, '') === appOrigin.replace(/\/+$/, '');
  return [
    {
      label: 'Link',
      code: `${appOrigin}/submit/${token}`,
    },
    {
      label: 'Embed (iframe)',
      code: `<iframe src="${appOrigin}/submit/${token}?embed=1"\n  title="Submit a request"\n  style="width:100%;max-width:640px;height:760px;border:0"\n  loading="lazy"></iframe>`,
    },
    {
      label: 'Embed (script)',
      code: `<div id="flowticket-form"></div>\n<script src="${appOrigin}/embed/flowticket-form.js"\n  data-form="${token}"${sameOrigin ? '' : `\n  data-api="${apiBase}"`}\n  async></script>`,
    },
  ];
}
