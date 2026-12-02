import { useConfirm } from '@/components/common/ConfirmDialog';
import React, { useState, useEffect, useMemo } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ImportExportButtons } from '@/components/data-import/ImportExportButtons';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { knowledgeBaseService, KBArticle, KBCategory, KBSearchParams } from "@/services/KnowledgeBaseService";
import { 
  BookOpen, 
  Search, 
  Plus,
  Eye,
  Edit,
  Trash2,
  Filter,
  RefreshCw,
  FileText,
  Calendar,
  User,
  TrendingUp,
  BarChart3,
  Clock,
  ThumbsUp,
  ThumbsDown,
  Star,
  Bookmark,
  Share2,
  Download,
  Tag,
  Folder,
  Archive
} from 'lucide-react';
import { useAuth } from "@/contexts/AuthContext";
import { can } from "@/lib/permissions";
import { ListToolbar, FilterSelect, ListPagination, ListEmptyState, SortableHead, type FilterChip } from "@/components/list";
import { useUrlListState } from "@/hooks/useUrlListState";
import type { ListStateOptions } from "@/lib/list-state";
import { Link, useNavigate } from 'react-router';

const STATUS_OPTIONS = [
  { value: 'published', label: 'Published' },
  { value: 'draft', label: 'Draft' },
  { value: 'review', label: 'In review' },
  { value: 'archived', label: 'Archived' },
  { value: 'all', label: 'All statuses' },
];
const SORT_OPTIONS = [
  { value: 'updated_at:desc', label: 'Recently updated' },
  { value: 'created_at:desc', label: 'Newest' },
  { value: 'title:asc', label: 'Title A to Z' },
  { value: 'view_count:desc', label: 'Most viewed' },
  { value: 'helpful_count:desc', label: 'Most helpful' },
];
// Staff see published articles by default (the first menu entry); "all" shows every status
const LIST_OPTIONS: ListStateOptions = {
  filters: { category: {}, status: { default: 'published', allowed: ['published', 'draft', 'review', 'archived', 'all'] } },
  sorts: ['updated_at', 'created_at', 'title', 'view_count', 'helpful_count'],
  defaultSort: 'updated_at',
  defaultDir: 'desc',
  defaultSize: 20,
  sizes: [10, 20, 50, 100],
};

export const KnowledgeBase: React.FC = () => {
  const { confirm: confirmAction, confirmDialog } = useConfirm();
  const { toast } = useToast();
  const { user } = useAuth();
  // Everybody reads published articles; writing is for staff (customers never see drafts: the server filters them)
  const mayWrite = can(user, 'kb.write');
  const navigate = useNavigate();

  // State management
  const [articles, setArticles] = useState<KBArticle[]>([]);
  const [categories, setCategories] = useState<KBCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const list = useUrlListState(LIST_OPTIONS);
  const { state } = list;
  // Customers only ever get published articles from the server, so the status menu is for staff
  const statusFilter = mayWrite ? state.filters.status : 'published';
  const [totalArticles, setTotalArticles] = useState(0);
  const [tenantStats, setTenantStats] = useState<{ total: number; published: number; views: number; helpful: number } | null>(null);
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('list');

  // Load data
  const loadArticles = async () => {
    try {
      setLoading(true);
      const params: KBSearchParams = {
        query: state.q || undefined,
        category_id: state.filters.category || undefined,
        status: statusFilter,
        page: state.page,
        limit: state.size,
        sort_by: state.sort as KBSearchParams['sort_by'],
        sort_order: state.dir,
      };

      const response = await knowledgeBaseService.getArticles(params);
      setArticles(response.articles);
      setTotalArticles(response.total);
    } catch (error) {
      console.error('Failed to load articles:', error);
      toast({
        title: "Error",
        description: "Failed to load knowledge base articles",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  const loadCategories = async () => {
    try {
      const response = await knowledgeBaseService.getCategories();
      setCategories(response);
    } catch (error) {
      console.error('Failed to load categories:', error);
      toast({ title: "Couldn't load categories", description: 'The category filter is unavailable right now.', variant: 'destructive' });
    }
  };

  useEffect(() => {
    loadArticles();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.q, state.filters.category, statusFilter, state.sort, state.dir, state.page, state.size]);

  useEffect(() => {
    loadCategories();
  }, []);

  // Tenant-wide numbers for the tiles (staff only; the list itself is paged and filtered)
  useEffect(() => {
    if (!mayWrite) return;
    knowledgeBaseService.getAnalytics().then((a: any) => setTenantStats({
      total: Number(a.total_articles) || 0,
      published: Number(a.published_articles) || 0,
      views: Number(a.total_views) || 0,
      helpful: Number(a.total_helpful) || 0,
    })).catch(() => setTenantStats(null));
  }, [mayWrite]);

  const chips = useMemo<FilterChip[]>(() => {
    const out: FilterChip[] = [];
    if (state.q) out.push({ key: 'q', label: `Search: “${state.q}”`, onRemove: () => list.setQuery('') });
    const category = categories.find((c) => c.id === state.filters.category);
    if (state.filters.category) out.push({ key: 'category', label: `Category: ${category?.name ?? 'Selected category'}`, onRemove: () => list.setFilter('category', '') });
    if (mayWrite && statusFilter !== 'published') out.push({ key: 'status', label: `Status: ${STATUS_OPTIONS.find((o) => o.value === statusFilter)?.label ?? statusFilter}`, onRemove: () => list.setFilter('status', 'published') });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.q, state.filters.category, statusFilter, categories, mayWrite]);

  // Format functions
  const formatDate = (dateString: string) => {
    return new Date(dateString).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  const getStatusBadgeVariant = (status: string) => {
    switch (status) {
      case 'published': return 'default';
      case 'draft': return 'secondary';
      case 'review': return 'outline';
      case 'archived': return 'destructive';
      default: return 'secondary';
    }
  };

  const getCategoryColor = (categoryId: string) => {
    const category = categories.find(c => c.id === categoryId);
    return category?.color || '#3b82f6';
  };

  // Article actions
  const handleDeleteArticle = async (id: string) => {
    if (!(await confirmAction({ title: 'Delete this article?', description: 'It will be removed from the knowledge base. This can\'t be undone.', confirmLabel: 'Delete article', destructive: true }))) return;
    
    try {
      await knowledgeBaseService.deleteArticle(id);
      toast({
        title: "Success",
        description: "Article deleted successfully",
      });
      loadArticles();
    } catch (error) {
      toast({
        title: "Error",
        description: "Failed to delete article",
        variant: "destructive",
      });
    }
  };

  // Statistics: tenant-wide for staff; customers only see how many articles match
  const stats = {
    published: tenantStats?.published ?? 0,
    totalViews: tenantStats?.views ?? 0,
    totalHelpful: tenantStats?.helpful ?? 0,
  };

  if (loading && articles.length === 0) {
    return (
      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center space-x-2">
              <BookOpen className="h-5 w-5" />
              <span>Knowledge Base</span>
            </CardTitle>
            <CardDescription>Loading knowledge base...</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="flex justify-center py-8">
              <RefreshCw className="h-8 w-8 animate-spin text-muted-foreground" />
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap justify-between items-start gap-3">
        <div className="min-w-0">
          <h1 className="text-3xl font-semibold tracking-tight">Knowledge base</h1>
          <p className="text-muted-foreground mt-2">
            Articles and guides for your team and customers.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ImportExportButtons entityId="kb_articles" onImported={() => loadArticles()} />
          <Button variant="outline" className="h-11" onClick={() => loadArticles()}>
            <RefreshCw className="h-4 w-4 mr-2" aria-hidden="true" />
            Refresh
          </Button>
          {mayWrite && (
            <Button className="h-11" onClick={() => navigate('/knowledge-base/editor')}>
              <Plus className="h-4 w-4 mr-2" aria-hidden="true" />
              New article
            </Button>
          )}
        </div>
      </div>

      {/* Statistics Cards */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <Card>
          <CardContent className="p-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-muted-foreground">{mayWrite ? 'Total articles' : 'Articles'}</p>
                <p className="text-2xl font-semibold">{mayWrite ? (tenantStats?.total ?? '—') : totalArticles}</p>
              </div>
              <FileText className="h-8 w-8 text-blue-600" />
            </div>
          </CardContent>
        </Card>
        {mayWrite && (
          <>
        <Card>
          <CardContent className="p-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-muted-foreground">Published</p>
                <p className="text-2xl font-semibold text-green-600">{stats.published}</p>
              </div>
              <Star className="h-8 w-8 text-green-600" />
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-muted-foreground">Total views</p>
                <p className="text-2xl font-semibold">{stats.totalViews}</p>
              </div>
              <TrendingUp className="h-8 w-8 text-purple-600" />
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm font-medium text-muted-foreground">Helpful votes</p>
                <p className="text-2xl font-semibold text-orange-600">{stats.totalHelpful}</p>
              </div>
              <ThumbsUp className="h-8 w-8 text-orange-600" />
            </div>
          </CardContent>
        </Card>
          </>
        )}
      </div>

      {/* Search and Filters */}
      <Card>
        <CardContent className="p-6">
          <ListToolbar
            query={state.q}
            onQueryChange={list.setQuery}
            searchLabel="Search articles"
            searchPlaceholder="Search by title, content, or tags"
            chips={chips}
            onClearAll={() => list.update({ q: '', filters: { category: '', status: 'published' } })}
            actions={
              <Select value={`${state.sort}:${state.dir}`} onValueChange={(v) => { const [field, dir] = v.split(':'); list.setSort(field, dir as 'asc' | 'desc'); }}>
                <SelectTrigger className="h-11 w-full sm:w-[13rem]" aria-label="Sort articles">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SORT_OPTIONS.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
                  {!SORT_OPTIONS.some((o) => o.value === `${state.sort}:${state.dir}`) && (
                    <SelectItem value={`${state.sort}:${state.dir}`}>{state.sort.replace('_', ' ')} ({state.dir === 'asc' ? 'ascending' : 'descending'})</SelectItem>
                  )}
                </SelectContent>
              </Select>
            }
          >
            <FilterSelect
              label="Category"
              anyLabel="All categories"
              value={state.filters.category}
              onChange={(v) => list.setFilter('category', v)}
              options={categories.map((c) => ({ value: c.id, label: c.name }))}
            />
            {mayWrite && (
              <FilterSelect
                label="Status"
                anyLabel="Published"
                value={statusFilter === 'published' ? '' : statusFilter}
                onChange={(v) => list.setFilter('status', v || 'published')}
                options={STATUS_OPTIONS.filter((o) => o.value !== 'published')}
              />
            )}
          </ListToolbar>
        </CardContent>
      </Card>

      {/* Articles Table */}
      <Card>
        <CardHeader>
          <div className="flex flex-wrap justify-between items-center gap-2">
            <CardTitle>Articles ({totalArticles})</CardTitle>
            <div className="flex gap-2">
              <Button
                variant={viewMode === 'list' ? 'default' : 'outline'}
                size="sm"
                onClick={() => setViewMode('list')}
              >
                List
              </Button>
              <Button
                variant={viewMode === 'grid' ? 'default' : 'outline'}
                size="sm"
                onClick={() => setViewMode('grid')}
              >
                Grid
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {articles.length === 0 ? (
            <ListEmptyState
              filtered={chips.length > 0}
              onClear={() => list.update({ q: '', filters: { category: '', status: 'published' } })}
              icon={<FileText className="h-12 w-12" aria-hidden="true" />}
              title="No articles yet"
              hint={mayWrite ? 'Get started by creating your first article.' : 'There are no published articles yet. Check back soon.'}
              noun="articles"
              action={mayWrite ? (
                <Button onClick={() => navigate('/knowledge-base/editor')}>
                  <Plus className="h-4 w-4 mr-2" />
                  Create article
                </Button>
              ) : undefined}
            />
          ) : (
            <div className="space-y-4">
              <Table>
                <TableHeader>
                  <TableRow>
                    <SortableHead label="Title" field="title" sort={state.sort} dir={state.dir} onSort={(f) => list.setSort(f, state.sort === f && state.dir === 'asc' ? 'desc' : 'asc')} />
                    <TableHead>Category</TableHead>
                    <TableHead>Author</TableHead>
                    <TableHead>Status</TableHead>
                    <SortableHead label="Views" field="view_count" sort={state.sort} dir={state.dir} onSort={(f) => list.setSort(f, state.sort === f && state.dir === 'desc' ? 'asc' : 'desc')} />
                    <SortableHead label="Helpful" field="helpful_count" sort={state.sort} dir={state.dir} onSort={(f) => list.setSort(f, state.sort === f && state.dir === 'desc' ? 'asc' : 'desc')} />
                    <SortableHead label="Updated" field="updated_at" sort={state.sort} dir={state.dir} onSort={(f) => list.setSort(f, state.sort === f && state.dir === 'desc' ? 'asc' : 'desc')} />
                    <TableHead>Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {articles.map((article) => (
                    <TableRow key={article.id}>
                      <TableCell>
                        <div>
                          <Link 
                            to={`/knowledge-base/article/${article.id}`}
                            className="font-medium text-blue-600 hover:text-blue-800"
                          >
                            {article.title}
                          </Link>
                          <p className="text-sm text-muted-foreground mt-1">{article.summary}</p>
                          {article.tags.length > 0 && (
                            <div className="flex gap-1 mt-2">
                              {article.tags.slice(0, 3).map((tag) => (
                                <Badge key={tag} variant="secondary" className="text-xs">
                                  {tag}
                                </Badge>
                              ))}
                              {article.tags.length > 3 && (
                                <Badge variant="secondary" className="text-xs">
                                  +{article.tags.length - 3}
                                </Badge>
                              )}
                            </div>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <div 
                            className="w-3 h-3 rounded-full" 
                            style={{ backgroundColor: getCategoryColor(article.category_id) }}
                          />
                          {article.category_name}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <User className="h-4 w-4 text-muted-foreground" />
                          {article.author_name}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant={getStatusBadgeVariant(article.status)}>
                          {article.status}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <Eye className="h-4 w-4 text-muted-foreground" />
                          {article.view_count}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <ThumbsUp className="h-4 w-4 text-green-600" />
                          {article.helpful_count}
                          <ThumbsDown className="h-4 w-4 text-red-600 ml-2" />
                          {article.not_helpful_count}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <Clock className="h-4 w-4 text-muted-foreground" />
                          <span className="text-sm">{formatDate(article.updated_at)}</span>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => navigate(`/knowledge-base/article/${article.id}`)}
                            aria-label={`View ${article.title}`}
                            className="h-11 w-11"
                          >
                            <Eye className="h-4 w-4" />
                          </Button>
                          {mayWrite && (
                            <>
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => navigate(`/knowledge-base/editor/${article.id}`)}
                                aria-label={`Edit ${article.title}`}
                                className="h-11 w-11"
                              >
                                <Edit className="h-4 w-4" />
                              </Button>
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => handleDeleteArticle(article.id)}
                                aria-label={`Delete ${article.title}`}
                                className="h-11 w-11 text-destructive hover:text-destructive"
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>

              <ListPagination page={state.page} size={state.size} total={totalArticles} onPageChange={list.setPage} onSizeChange={list.setSize} sizes={[10, 20, 50, 100]} noun="articles" />
            </div>
          )}
        </CardContent>
      </Card>
      {confirmDialog}
    </div>
  );
};