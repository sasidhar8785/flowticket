/** How the API reports what happened to an invitation / set-password e-mail. */
export interface InviteDelivery {
  status: 'sent' | 'email_not_configured' | 'send_failed' | 'link_unavailable';
  email_sent: boolean;
  /** Only present when the e-mail did not go out: the admin passes it on by hand. */
  invite_link?: string;
  set_password_link?: string;
  error?: string;
}

export const deliveryLink = (delivery?: InviteDelivery | null): string | null =>
  delivery?.invite_link || delivery?.set_password_link || null;

/** Reason line shown above the link. */
export const deliveryNotice = (delivery?: InviteDelivery | null): string => {
  switch (delivery?.status) {
    case 'email_not_configured':
      return "Email isn't set up — copy this link and send it yourself.";
    case 'send_failed':
      return "We couldn't send the email. Copy this link and send it yourself.";
    case 'link_unavailable':
      return "The server has no public URL configured (APP_URL), so a link can't be created. Ask whoever runs this server to set it.";
    default:
      return '';
  }
};
