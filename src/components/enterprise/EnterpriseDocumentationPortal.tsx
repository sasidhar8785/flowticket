import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { BookOpen, Clock, FileText, Search, RefreshCw, AlertCircle, X, Sparkles } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { DocumentationViewer, audienceLabel } from '@/components/help/DocumentationViewer';
import { docsService, type DocLibrary, type DocSearchResult, type DocSummary } from '@/services/docsService';

const START_HERE = 'guides/ENTERPRISE_USER_GUIDE';

const DocCard: React.FC<{ doc: DocSummary | DocSearchResult; active?: boolean }> = ({ doc, active }) => (
  <Link
    to={`/help/${doc.category}/${doc.slug}`}
    aria-current={active ? 'page' : undefined}
    className={`block min-h-[44px] rounded-lg border p-3 transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
      active ? 'border-primary bg-accent' : 'bg-card'
    }`}
  >
    <div className="flex items-start gap-3">
      <FileText className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="min-w-0">
        <p className="text-sm font-medium leading-snug">{doc.title}</p>
        {'snippet' in doc && doc.snippet ? (
          <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{doc.snippet}</p>
        ) : doc.summary ? (
          <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{doc.summary}</p>
        ) : null}
        <p className="mt-1.5 flex items-center gap-2 text-xs text-muted-foreground">
          <Clock className="h-3 w-3" aria-hidden="true" />{doc.readingMinutes} min
          <span aria-hidden="true">·</span>
          {audienceLabel(doc.audience)}
        </p>
      </div>
    </div>
  </Link>
);

/** Help & docs: the repository's guides and API docs, served live by the docs-engine service. */
const EnterpriseDocumentationPortal: React.FC = () => {
  const { category, slug } = useParams<{ category?: string; slug?: string }>();
  const navigate = useNavigate();
  const [library, setLibrary] = useState<DocLibrary | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<DocSearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [filter, setFilter] = useState<string>('all');

  const loadLibrary = useCallback(async () => {
    setLoadState('loading');
    try {
      setLibrary(await docsService.getLibrary());
      setLoadState('ready');
    } catch {
      setLoadState('error');
    }
  }, []);

  useEffect(() => { void loadLibrary(); }, [loadLibrary]);

  useEffect(() => {
    if (!slug) document.title = 'Help & docs | FlowTicket';
  }, [slug]);

  // Debounced server-side search across every document the caller may read.
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) { setResults(null); setSearching(false); return undefined; }
    setSearching(true);
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const found = await docsService.search(q);
        if (!cancelled) setResults(found);
      } catch {
        if (!cancelled) setResults([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 250);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [query]);

  // Guides for everyone first, then agents, then admins; alphabetical inside each group.
  const documents = useMemo(() => {
    const rank = { any: 0, staff: 1, admin: 2 } as const;
    return [...(library?.documents ?? [])].sort((a, b) => rank[a.audience] - rank[b.audience] || a.title.localeCompare(b.title));
  }, [library]);
  const visible = useMemo(
    () => documents.filter((d) => filter === 'all' || d.category === filter),
    [documents, filter],
  );
  const startDoc = documents.find((d) => d.id === START_HERE);
  const hasDoc = Boolean(category && slug);

  const list = (
    <div className="space-y-4">
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
        <Input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search guides and API docs"
          aria-label="Search documentation"
          className="h-11 pl-9 pr-10 [&::-webkit-search-cancel-button]:hidden"
        />
        {query && (
          <button
            type="button"
            onClick={() => setQuery('')}
            aria-label="Clear search"
            className="absolute right-1 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>

      {query.trim().length >= 2 ? (
        <section aria-live="polite" aria-label="Search results" className="space-y-2">
          {searching && !results ? (
            <><Skeleton className="h-20 w-full" /><Skeleton className="h-20 w-full" /></>
          ) : results && results.length > 0 ? (
            <>
              <p className="text-xs text-muted-foreground">{results.length} result{results.length === 1 ? '' : 's'}</p>
              {results.map((r) => <DocCard key={r.id} doc={r} active={r.category === category && r.slug === slug} />)}
            </>
          ) : (
            <div className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
              No documents match “{query.trim()}”. Try a different word.
            </div>
          )}
        </section>
      ) : (
        <>
          {library && library.categories.length > 1 && (
            <div className="flex flex-wrap gap-2" role="tablist" aria-label="Document categories">
              {[{ id: 'all', label: 'All' }, ...library.categories].map((c) => (
                <button
                  key={c.id}
                  type="button"
                  role="tab"
                  aria-selected={filter === c.id}
                  onClick={() => setFilter(c.id)}
                  className={`min-h-[44px] rounded-full border px-4 text-sm transition-colors ${
                    filter === c.id ? 'border-primary bg-primary text-primary-foreground' : 'bg-card hover:bg-accent'
                  }`}
                >
                  {c.label}
                </button>
              ))}
            </div>
          )}
          <div className="space-y-2">
            {visible.map((d) => <DocCard key={d.id} doc={d} active={d.category === category && d.slug === slug} />)}
            {visible.length === 0 && (
              <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">No documents in this category.</p>
            )}
          </div>
        </>
      )}
    </div>
  );

  if (loadState === 'loading') {
    return (
      <div className="page-wide space-y-4 py-2" role="status" aria-live="polite" aria-label="Loading documentation">
        <Skeleton className="h-9 w-48" />
        <Skeleton className="h-11 w-full max-w-md" />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-24 w-full" />)}
        </div>
      </div>
    );
  }

  if (loadState === 'error') {
    return (
      <div className="mx-auto max-w-xl py-16" role="alert">
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-10 text-center">
          <AlertCircle className="h-8 w-8 text-muted-foreground" aria-hidden="true" />
          <h1 className="text-lg font-semibold">Help & docs are unavailable</h1>
          <p className="max-w-sm text-sm text-muted-foreground">The documentation service did not respond. Check that it is running, then try again.</p>
          <Button variant="outline" className="min-h-[44px]" onClick={() => void loadLibrary()}>
            <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" /> Try again
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="page-wide space-y-6 py-2">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">Help & docs</h1>
        <p className="text-muted-foreground">Guides for using and configuring FlowTicket{documents.some((d) => d.category === 'api') ? ', plus API documentation' : ''}.</p>
      </div>

      {!hasDoc ? (
        <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <div className="space-y-4">
            {startDoc && (
              <button
                type="button"
                onClick={() => navigate(`/help/${startDoc.category}/${startDoc.slug}`)}
                className="flex min-h-[44px] w-full items-start gap-3 rounded-xl border bg-card p-4 text-left transition-colors hover:bg-accent"
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"><Sparkles className="h-5 w-5" aria-hidden="true" /></span>
                <span>
                  <span className="block text-sm font-medium">Start here</span>
                  <span className="block text-sm text-muted-foreground">{startDoc.title}</span>
                  <Badge variant="secondary" className="mt-2 font-normal">{startDoc.readingMinutes} min read</Badge>
                </span>
              </button>
            )}
            {documents.length === 0 && (
              <div className="rounded-xl border border-dashed p-10 text-center text-sm text-muted-foreground">
                <BookOpen className="mx-auto mb-2 h-8 w-8" aria-hidden="true" />
                No documents are available for your role yet.
              </div>
            )}
          </div>
          {documents.length > 0 && list}
        </div>
      ) : (
        <div className="grid gap-8 lg:grid-cols-[20rem_minmax(0,1fr)]">
          <aside aria-label="Document library" className="hidden max-h-[calc(100vh-10rem)] overflow-y-auto pr-1 lg:sticky lg:top-24 lg:block">{list}</aside>
          <DocumentationViewer category={category!} slug={slug!} documents={documents} backTo="/help" />
        </div>
      )}
    </div>
  );
};

export default EnterpriseDocumentationPortal;
