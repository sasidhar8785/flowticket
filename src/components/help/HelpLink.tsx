import React from 'react';
import { Link } from 'react-router';
import { HelpCircle } from 'lucide-react';

interface HelpLinkProps {
  /** Document in the help library, e.g. "guides/SLA_MANAGEMENT_GUIDE"; omit to open the library. */
  doc?: string;
  children?: React.ReactNode;
  className?: string;
}

/** Contextual "Learn more" link to a page of the in-app documentation. */
export const HelpLink: React.FC<HelpLinkProps> = ({ doc, children = 'Learn more', className = '' }) => (
  <Link
    to={doc ? `/help/${doc}` : '/help'}
    className={`inline-flex min-h-[44px] items-center gap-1.5 text-sm text-primary underline-offset-4 hover:underline ${className}`}
  >
    <HelpCircle className="h-4 w-4" aria-hidden="true" />
    {children}
  </Link>
);

export default HelpLink;
