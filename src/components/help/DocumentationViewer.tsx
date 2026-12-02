import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, ArrowLeft, Clock, Lock, RefreshCw } from 'lucide-react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { MarkdownView, slugifyHeading } from '@/components/help/MarkdownView';
import { docsService, type DocContent, type DocSummary } from '@/services/docsService';
import { getErrorMessage } from '@/lib/form-errors';

export const audienceLabel = (audience: DocSummary['audience']): string =>
  audience === 'admin' ? 'Admins' : audience === 'staff' ? 'Agents and admins' : 'Everyone';

/** Resolves a relative markdown link ("../api/API_KEYS.md", "ROLES.md") to an in-app help path. */
export function makeDocLinkResolver(documents: DocSummary[], currentCategory: string) {
  return (href: string): string | null => {
    const clean = href.split('#')[0];
    if (!/\.md$/i.test(clean)) return null;
    const segments = clean.split('/').filter((s) => s && s !== '.' && s !== '..');
    const slug = segments[segments.length - 1].replace(/\.md$/i, '');
    const hinted = segments.length > 1 ? segments[segments.length - 2] : currentCategory;
    const doc = documents.find((d) => d.slug === slug && d.category === hinted)
      || documents.find((d) => d.slug === slug && d.category === currentCategory)
      || documents.find((d) => d.slug === slug);
    return doc ? `/help/${doc.category}/${doc.slug}` : null;
  };
}

interface DocumentationViewerProps {
  category: string;
  slug: string;
  documents: DocSummary[];
  /** Shown above the document on small screens to return to the list. */
  backTo?: string;
}

/** Reads one document from the docs service: title, meta, outline and rendered body. */
export const DocumentationViewer: React.FC<DocumentationViewerProps> = ({ category, slug, documents, backTo }) => {
  const [doc, setDoc] = useState<DocContent | null>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'error' | 'missing' | 'forbidden'>('loading');

  const load = useCallback(async () => {
    setState('loading');
    try {
      const d = await docsService.getDocument(category, slug);
      setDoc(d);
      setState('ready');
    } catch (err) {
      const message = getErrorMessage(err, '');
      if (/not found|404/i.test(message)) setState('missing');
      else if (/access|403|forbidden|permission/i.test(message)) setState('forbidden');
      else setState('error');
    }
  }, [category, slug]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (state === 'ready' && doc) document.title = `${doc.title} | Help & docs | FlowTicket`;
  }, [state, doc]);

  const resolver = useMemo(() => makeDocLinkResolver(documents, category), [documents, category]);
  const outline = useMemo(() => (doc?.headings ?? []).filter((h) => h.level === 2), [doc]);

  if (state === 'loading') {
    return (
      <div className="space-y-4" role="status" aria-live="polite" aria-label="Loading document">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-11/12" />
        <Skeleton className="h-40 w-full" />
      </div>
    );
  }

  if (state !== 'ready' || !doc) {
    const copy = {
      missing: { icon: AlertCircle, title: 'Document not found', body: 'This document may have been renamed or removed.' },
      forbidden: { icon: Lock, title: 'You do not have access to this document', body: 'Ask an administrator if you need it.' },
      error: { icon: AlertCircle, title: 'Could not load the document', body: 'The documentation service did not respond. Try again in a moment.' },
    }[state];
    const Icon = copy.icon;
    return (
      <div role="alert" className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-10 text-center">
        <Icon className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
        <h2 className="text-lg font-semibold">{copy.title}</h2>
        <p className="max-w-sm text-sm text-muted-foreground">{copy.body}</p>
        <div className="flex gap-2">
          {state === 'error' && (
            <Button variant="outline" className="min-h-[44px]" onClick={() => void load()}>
              <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" /> Try again
            </Button>
          )}
          <Button asChild variant="ghost" className="min-h-[44px]"><Link to="/help">Back to all docs</Link></Button>
        </div>
      </div>
    );
  }

  return (
    <article className="min-w-0">
      {backTo && (
        <Button asChild variant="ghost" size="sm" className="-ml-2 mb-2 min-h-[44px] lg:hidden">
          <Link to={backTo}><ArrowLeft className="mr-1 h-4 w-4" aria-hidden="true" /> All docs</Link>
        </Button>
      )}
      <header className="mb-6 space-y-2 border-b pb-4">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Badge variant="secondary" className="font-normal capitalize">{doc.category === 'reference' ? 'Platform reference' : doc.category}</Badge>
          <span className="inline-flex items-center gap-1"><Clock className="h-3.5 w-3.5" aria-hidden="true" />{doc.readingMinutes} min read</span>
          <span>For {audienceLabel(doc.audience).toLowerCase()}</span>
          <span>Updated {new Date(doc.updatedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })}</span>
        </div>
      </header>
      <div className="flex gap-8">
        <div className="min-w-0 flex-1">
          <MarkdownView source={doc.content} resolveDocLink={resolver} />
        </div>
        {outline.length > 2 && (
          <nav aria-label="On this page" className="sticky top-24 hidden h-fit w-56 shrink-0 xl:block">
            <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">On this page</p>
            <ul className="space-y-1 border-l">
              {outline.map((h) => (
                <li key={h.text}>
                  <a href={`#${slugifyHeading(h.text)}`} className="block py-1 pl-3 text-sm text-muted-foreground hover:text-foreground">{h.text}</a>
                </li>
              ))}
            </ul>
          </nav>
        )}
      </div>
    </article>
  );
};

export default DocumentationViewer;
