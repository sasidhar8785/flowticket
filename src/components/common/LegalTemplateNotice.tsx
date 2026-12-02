import React from 'react';
import { AlertTriangle } from 'lucide-react';

/** Organization details for the legal templates. Configure via VITE_ORG_NAME / VITE_LEGAL_EMAIL. */
export const legalOrgName: string = import.meta.env.VITE_ORG_NAME || '[Your organization]';
export const legalContactEmail: string = import.meta.env.VITE_LEGAL_EMAIL || import.meta.env.VITE_SUPPORT_EMAIL || 'support@growvityhub.com';
export const legalLastUpdated = '[date]';

/**
 * Banner shown on every legal page. These pages are generic templates that ship with
 * the open-source project; whoever hosts the app must review and replace them.
 */
export const LegalTemplateNotice: React.FC = () => (
  <div
    role="note"
    className="mb-8 flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100"
  >
    <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
    <p>
      <strong className="font-semibold">Template only.</strong> This page is a generic starting point and is not legal
      advice. It does not describe any real organization. Review it with a lawyer and replace it with your own text
      before you use this app with real users. Set <code>VITE_ORG_NAME</code> and <code>VITE_LEGAL_EMAIL</code> to fill
      in your details.
    </p>
  </div>
);
