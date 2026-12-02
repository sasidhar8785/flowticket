// Anything in the app (sidebar, ticket page) can open the AI assistant panel:
//   window.dispatchEvent(new Event(OPEN_ASSISTANT_EVENT))
export const OPEN_ASSISTANT_EVENT = 'flowticket:open-assistant';

// The ticket page drafts a reply with the assistant; the reply box listens for this event and fills itself in.
export const AI_REPLY_DRAFT_EVENT = 'flowticket:ai-reply-draft';
export interface AiReplyDraftDetail {
  ticketId: string;
  text: string;
}
