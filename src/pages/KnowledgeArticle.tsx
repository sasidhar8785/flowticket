import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ArrowLeft, Clock, Edit, Eye, ThumbsDown, ThumbsUp, User } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/contexts/AuthContext';
import { can } from '@/lib/permissions';
import { formatDate } from '@/lib/datetime';
import { renderRichContent } from '@/lib/safe-content';
import { knowledgeBaseService, KBArticle } from '@/services/KnowledgeBaseService';

const VOTE_KEY = 'kb-article-votes';

function readVotes(): Record<string, 'up' | 'down'> {
  try {
    return JSON.parse(localStorage.getItem(VOTE_KEY) || '{}');
  } catch {
    return {};
  }
}

function writeVote(id: string, vote: 'up' | 'down') {
  try {
    localStorage.setItem(VOTE_KEY, JSON.stringify({ ...readVotes(), [id]: vote }));
  } catch {
    /* storage unavailable: the vote is still recorded server-side */
  }
}

export function KnowledgeArticle() {
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { user } = useAuth();
  const mayWrite = can(user, 'kb.write');

  const [article, setArticle] = useState<KBArticle | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [vote, setVote] = useState<'up' | 'down' | undefined>(() => readVotes()[id]);
  const [voting, setVoting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setNotFound(false);
    setError(null);
    knowledgeBaseService
      .getArticle(id)
      .then((data) => {
        if (!cancelled) setArticle(data);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        if (/404|not found/i.test(message)) setNotFound(true);
        else setError('We couldn’t load this article. Check your connection and try again.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  const html = useMemo(() => renderRichContent(article?.content), [article?.content]);

  const handleVote = async (helpful: boolean) => {
    if (!article || vote || voting) return;
    setVoting(true);
    try {
      const counts = await knowledgeBaseService.submitFeedback(article.id, helpful);
      const value = helpful ? 'up' : 'down';
      setVote(value);
      writeVote(article.id, value);
      setArticle({ ...article, ...counts });
      toast({ title: 'Thanks for your feedback' });
    } catch {
      toast({ title: 'Couldn’t send feedback', description: 'Please try again.', variant: 'destructive' });
    } finally {
      setVoting(false);
    }
  };

  const backButton = (
    <Button variant="ghost" className="h-11 -ml-3" onClick={() => navigate('/knowledge-base')}>
      <ArrowLeft className="h-4 w-4 mr-2" aria-hidden="true" />
      Knowledge base
    </Button>
  );

  if (loading) {
    return (
      <div className="page-reading space-y-6" aria-busy="true">
        {backButton}
        <Skeleton className="h-10 w-3/4" />
        <Skeleton className="h-5 w-1/2" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (notFound || error || !article) {
    return (
      <div className="page-reading space-y-6">
        {backButton}
        <Card>
          <CardContent className="py-16 text-center space-y-3">
            <h1 className="text-xl font-semibold">{notFound ? 'Article not found' : 'Something went wrong'}</h1>
            <p className="text-muted-foreground">
              {notFound
                ? 'It may have been deleted, unpublished, or moved to another workspace.'
                : error}
            </p>
            <Button className="h-11" onClick={() => navigate('/knowledge-base')}>
              Browse articles
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const updated = article.updated_at || article.published_at || article.created_at;

  return (
    <article className="page-reading space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {backButton}
        {mayWrite && (
          <Button variant="outline" className="h-11" onClick={() => navigate(`/knowledge-base/editor/${article.id}`)}>
            <Edit className="h-4 w-4 mr-2" aria-hidden="true" />
            Edit
          </Button>
        )}
      </div>

      <header className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          {article.category_name && <Badge variant="secondary">{article.category_name}</Badge>}
          {article.status !== 'published' && (
            <Badge variant="outline" className="capitalize">{article.status}</Badge>
          )}
        </div>
        <h1 className="text-3xl font-semibold tracking-tight break-words">{article.title}</h1>
        {article.summary && <p className="text-lg text-muted-foreground">{article.summary}</p>}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm text-muted-foreground">
          {article.author_name && (
            <span className="inline-flex items-center gap-1.5">
              <User className="h-4 w-4" aria-hidden="true" />
              {article.author_name}
            </span>
          )}
          <span className="inline-flex items-center gap-1.5">
            <Clock className="h-4 w-4" aria-hidden="true" />
            Updated {formatDate(updated)}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <Eye className="h-4 w-4" aria-hidden="true" />
            {article.view_count ?? 0} views
          </span>
        </div>
      </header>

      <Card>
        <CardContent className="p-6 sm:p-8">
          {html ? (
            <div
              className="prose prose-neutral dark:prose-invert max-w-none break-words prose-a:text-primary prose-pre:overflow-x-auto"
              dangerouslySetInnerHTML={{ __html: html }}
            />
          ) : (
            <p className="text-muted-foreground">This article has no content yet.</p>
          )}
        </CardContent>
      </Card>

      {Array.isArray(article.tags) && article.tags.length > 0 && (
        <div className="flex flex-wrap gap-2" aria-label="Tags">
          {article.tags.map((tag) => (
            <Badge key={tag} variant="outline">{tag}</Badge>
          ))}
        </div>
      )}

      <Card>
        <CardContent className="p-6 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <p className="font-medium">{vote ? 'Thanks for your feedback' : 'Was this article helpful?'}</p>
            <p className="text-sm text-muted-foreground">
              {article.helpful_count ?? 0} found this helpful
            </p>
          </div>
          <div className="flex gap-2">
            <Button
              variant={vote === 'up' ? 'default' : 'outline'}
              className="h-11"
              disabled={!!vote || voting}
              onClick={() => handleVote(true)}
            >
              <ThumbsUp className="h-4 w-4 mr-2" aria-hidden="true" />
              Yes
            </Button>
            <Button
              variant={vote === 'down' ? 'default' : 'outline'}
              className="h-11"
              disabled={!!vote || voting}
              onClick={() => handleVote(false)}
            >
              <ThumbsDown className="h-4 w-4 mr-2" aria-hidden="true" />
              No
            </Button>
          </div>
        </CardContent>
      </Card>

      <p className="text-sm text-muted-foreground">
        Still stuck? <Link to="/tickets/new" className="text-primary underline-offset-4 hover:underline">Create a ticket</Link> and we’ll help.
      </p>
    </article>
  );
}

export default KnowledgeArticle;
