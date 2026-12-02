/**
 * Payload builders for chat webhooks.
 *
 * Teams: Microsoft retired Office 365 connector webhooks (legacy "MessageCard" payloads). The supported
 *        replacement is a Workflows (Power Automate) webhook that accepts an Adaptive Card message envelope.
 * Slack: incoming webhooks accept Block Kit; legacy attachment "actions" buttons are deprecated.
 */

const asArray = (value) => (Array.isArray(value) ? value : value ? [value] : []);

/** Escape the characters Slack mrkdwn treats as control sequences (links, mentions). */
export function escapeSlack(text) {
  return String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function buildTeamsAdaptiveCard({ title, message, facts = [], actions = [] }) {
  const body = [];
  if (title) body.push({ type: 'TextBlock', text: String(title), weight: 'Bolder', size: 'Medium', wrap: true });
  if (message) body.push({ type: 'TextBlock', text: String(message), wrap: true });
  const factList = asArray(facts)
    .filter((f) => f && (f.title || f.name))
    .map((f) => ({ title: String(f.title || f.name), value: String(f.value ?? '') }));
  if (factList.length > 0) body.push({ type: 'FactSet', facts: factList });
  const cardActions = asArray(actions)
    .filter((a) => a && a.url)
    .map((a) => ({ type: 'Action.OpenUrl', title: String(a.title || a.name || 'Open'), url: String(a.url) }));

  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        contentUrl: null,
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          body,
          ...(cardActions.length > 0 ? { actions: cardActions } : {})
        }
      }
    ]
  };
}

/** Block Kit message wrapped in a colored attachment, with an optional "View ticket" button. */
export function buildSlackBlocks({ title, message, fields = [], url, color = '#36a64f', buttonText = 'View ticket' }) {
  const blocks = [
    { type: 'section', text: { type: 'mrkdwn', text: `*${escapeSlack(title)}*\n${escapeSlack(message)}` } }
  ];
  const fieldBlocks = asArray(fields)
    .filter((f) => f && f.title)
    .map((f) => ({ type: 'mrkdwn', text: `*${escapeSlack(f.title)}*\n${escapeSlack(f.value)}` }));
  if (fieldBlocks.length > 0) blocks.push({ type: 'section', fields: fieldBlocks.slice(0, 10) });
  if (url) {
    blocks.push({
      type: 'actions',
      elements: [{ type: 'button', text: { type: 'plain_text', text: buttonText }, url: String(url), style: 'primary' }]
    });
  }
  return { text: escapeSlack(title), attachments: [{ color, blocks }] };
}
