import { useConfirm } from '@/components/common/ConfirmDialog';
import React, { useState, useEffect, useCallback } from 'react';
import { Link, useNavigate } from 'react-router';
import { Card, CardContent, CardDescription, CardHeader, CardTitle, CardFooter } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { toast } from '@/components/common/appToast';
import {
  Plus, Search, Star, Clock, Eye, Copy, Trash2,
  LayoutGrid, BarChart3, LineChart, PieChart, Activity,
  Users, Settings, Loader2,
} from 'lucide-react';
import { apiClient } from '@/lib/api-client';
import { getErrorMessage } from '@/lib/form-errors';
import { FormAlert } from '@/components/ui-patterns/FormAlert';
import { LIMITS } from '@/lib/validation';

interface Dashboard {
  id: string;
  name: string;
  description?: string;
  panels: any[];
  time_range: string;
  auto_refresh: boolean;
  is_favorite: boolean;
  is_public: boolean;
  view_count: number;
  favorite_count: number;
  created_by_name: string;
  created_at: string;
  updated_at: string;
  tags?: string[];
}

interface DashboardTemplate {
  id: string;
  name: string;
  description?: string;
  category: string;
  panels: any[];
  tags?: string[];
  usage_count: number;
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

const getPanelTypeIcon = (type: string) => {
  switch (type) {
    case 'stat': return <Activity className="h-3 w-3" aria-hidden="true" />;
    case 'bar': return <BarChart3 className="h-3 w-3" aria-hidden="true" />;
    case 'line': return <LineChart className="h-3 w-3" aria-hidden="true" />;
    case 'pie': return <PieChart className="h-3 w-3" aria-hidden="true" />;
    default: return <LayoutGrid className="h-3 w-3" aria-hidden="true" />;
  }
};

const getCategoryIcon = (category: string) => {
  switch (category) {
    case 'Operations': return <Settings className="h-5 w-5" aria-hidden="true" />;
    case 'Performance': return <Activity className="h-5 w-5" aria-hidden="true" />;
    case 'Team': return <Users className="h-5 w-5" aria-hidden="true" />;
    default: return <LayoutGrid className="h-5 w-5" aria-hidden="true" />;
  }
};

export default function Dashboards() {
  const { confirm: confirmAction, confirmDialog } = useConfirm();
  const navigate = useNavigate();

  const [dashboards, setDashboards] = useState<Dashboard[]>([]);
  const [templates, setTemplates] = useState<DashboardTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeTab, setActiveTab] = useState('all');
  const [showNewDialog, setShowNewDialog] = useState(false);
  const [newDashboardName, setNewDashboardName] = useState('');
  const [nameError, setNameError] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [selectedTemplate, setSelectedTemplate] = useState<DashboardTemplate | null>(null);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [dashboardsResponse, templatesResponse] = await Promise.all([
        apiClient.fetchRaw('/api/dashboards'),
        apiClient.fetchRaw('/api/dashboards/templates/list'),
      ]);
      if (!dashboardsResponse.ok) throw new Error(`Dashboards request failed (${dashboardsResponse.status})`);
      setDashboards((await dashboardsResponse.json()).data || []);
      if (templatesResponse.ok) setTemplates((await templatesResponse.json()).data || []);
    } catch (error) {
      console.error('Error loading dashboards:', error);
      setLoadError(getErrorMessage(error, "Couldn't load dashboards."));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const closeDialog = () => {
    setShowNewDialog(false);
    setSelectedTemplate(null);
    setNewDashboardName('');
    setNameError('');
    setCreateError(null);
  };

  const createDashboard = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!newDashboardName.trim()) {
      setNameError('Enter a dashboard name.');
      return;
    }
    setNameError('');
    setCreateError(null);
    setCreating(true);
    try {
      const url = selectedTemplate ? `/api/dashboards/from-template/${selectedTemplate.id}` : '/api/dashboards';
      const response = await apiClient.fetchRaw(url, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ name: newDashboardName.trim() }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw Object.assign(new Error(body?.error?.message || body?.error || body?.message || `HTTP ${response.status}`), { status: response.status, body });
      }
      const result = await response.json();
      toast.success('Dashboard created');
      navigate(`/dashboards/${result.data.id}?edit=true`);
    } catch (error) {
      console.error('Error creating dashboard:', error);
      setCreateError(getErrorMessage(error, 'We could not create the dashboard. The name is still here. Try again in a moment.'));
    } finally {
      setCreating(false);
    }
  };

  const toggleFavorite = async (dashboard: Dashboard) => {
    setBusyId(dashboard.id);
    try {
      const response = await apiClient.fetchRaw(`/api/dashboards/${dashboard.id}/favorite`, { method: 'POST' });
      if (!response.ok) throw new Error(`Request failed (${response.status})`);
      const result = await response.json();
      setDashboards((prev) => prev.map((d) => (d.id === dashboard.id ? { ...d, is_favorite: result.is_favorite } : d)));
    } catch (error) {
      console.error('Error toggling favorite:', error);
      toast.error("Couldn't update the favorite", 'Try again in a moment.');
    } finally {
      setBusyId(null);
    }
  };

  const cloneDashboard = async (dashboard: Dashboard) => {
    setBusyId(dashboard.id);
    try {
      const response = await apiClient.fetchRaw(`/api/dashboards/${dashboard.id}/clone`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ name: `${dashboard.name} (copy)` }),
      });
      if (!response.ok) throw new Error(`Request failed (${response.status})`);
      toast.success('Dashboard duplicated');
      await load();
    } catch (error) {
      console.error('Error cloning dashboard:', error);
      toast.error("Couldn't duplicate the dashboard", 'Try again in a moment.');
    } finally {
      setBusyId(null);
    }
  };

  const deleteDashboard = async (dashboard: Dashboard) => {
    const ok = await confirmAction({
      title: `Delete "${dashboard.name}"?`,
      description: "Its panels are deleted too. This can't be undone.",
      confirmLabel: 'Delete dashboard',
      destructive: true,
    });
    if (!ok) return;

    setBusyId(dashboard.id);
    try {
      const response = await apiClient.fetchRaw(`/api/dashboards/${dashboard.id}`, { method: 'DELETE' });
      if (!response.ok) throw new Error(`Request failed (${response.status})`);
      toast.success('Dashboard deleted');
      setDashboards((prev) => prev.filter((d) => d.id !== dashboard.id));
    } catch (error) {
      console.error('Error deleting dashboard:', error);
      toast.error("Couldn't delete the dashboard", 'Try again in a moment.');
    } finally {
      setBusyId(null);
    }
  };

  const query = searchQuery.trim().toLowerCase();
  const filteredDashboards = dashboards.filter((d) => {
    const matchesSearch = !query || d.name.toLowerCase().includes(query) || d.description?.toLowerCase().includes(query);
    const matchesTab = activeTab === 'favorites' ? d.is_favorite : activeTab === 'shared' ? d.is_public : true;
    return matchesSearch && matchesTab;
  });

  if (loading) {
    return (
      <div role="status" aria-label="Loading dashboards" className="flex h-[40vh] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-primary" aria-hidden="true" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Dashboards</h1>
          <p className="text-muted-foreground">Build dashboards from panels that query your ticket data.</p>
        </div>
        <Button className="min-h-[44px]" onClick={() => setShowNewDialog(true)}>
          <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
          New dashboard
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-4">
        <div className="relative max-w-md flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input
            aria-label="Search dashboards"
            placeholder="Search dashboards"
            className="min-h-[44px] pl-10"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
        </div>
        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList>
            <TabsTrigger value="all" className="min-h-[44px]">All</TabsTrigger>
            <TabsTrigger value="favorites" className="min-h-[44px]">Favorites</TabsTrigger>
            <TabsTrigger value="shared" className="min-h-[44px]">Shared</TabsTrigger>
            <TabsTrigger value="templates" className="min-h-[44px]">Templates</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      {loadError ? (
        <div className="py-12 text-center">
          <p className="mb-4 text-sm text-destructive">{loadError}</p>
          <Button variant="outline" className="min-h-[44px]" onClick={load}>Try again</Button>
        </div>
      ) : activeTab === 'templates' ? (
        templates.length === 0 ? (
          <p className="py-12 text-center text-sm text-muted-foreground">No templates are available.</p>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {templates.map((template) => (
              <Card key={template.id} className="flex flex-col transition-colors hover:border-primary">
                <CardHeader>
                  <div className="flex items-center justify-between">
                    <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10">
                      {getCategoryIcon(template.category)}
                    </div>
                    <Badge variant="outline">{template.category}</Badge>
                  </div>
                  <CardTitle className="mt-2">{template.name}</CardTitle>
                  <CardDescription>{template.description}</CardDescription>
                </CardHeader>
                <CardContent className="flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    {(template.panels || []).slice(0, 5).map((panel: any, i: number) => (
                      <Badge key={i} variant="secondary" className="gap-1">
                        {getPanelTypeIcon(panel.type)}
                        {panel.type}
                      </Badge>
                    ))}
                    {(template.panels || []).length > 5 && (
                      <Badge variant="secondary">+{template.panels.length - 5} more</Badge>
                    )}
                  </div>
                </CardContent>
                <CardFooter className="flex items-center justify-between gap-2">
                  <span className="text-sm text-muted-foreground">Used {template.usage_count} times</span>
                  <Button
                    variant="outline"
                    className="min-h-[44px]"
                    onClick={() => {
                      setSelectedTemplate(template);
                      setNewDashboardName(template.name);
                      setShowNewDialog(true);
                    }}
                  >
                    Use template
                  </Button>
                </CardFooter>
              </Card>
            ))}
          </div>
        )
      ) : filteredDashboards.length === 0 ? (
        <div className="py-12 text-center">
          <LayoutGrid className="mx-auto mb-4 h-12 w-12 text-muted-foreground" aria-hidden="true" />
          {dashboards.length === 0 ? (
            <>
              <h2 className="mb-2 text-lg font-medium">No dashboards yet</h2>
              <p className="mb-4 text-muted-foreground">Create a dashboard or start from a template.</p>
              <Button className="min-h-[44px]" onClick={() => setShowNewDialog(true)}>
                <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
                New dashboard
              </Button>
            </>
          ) : (
            <>
              <h2 className="mb-2 text-lg font-medium">No matching dashboards</h2>
              <p className="text-muted-foreground">Try a different search or tab.</p>
            </>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {filteredDashboards.map((dashboard) => (
            <Card
              key={dashboard.id}
              className="cursor-pointer transition-colors hover:border-primary"
              onClick={() => navigate(`/dashboards/${dashboard.id}`)}
            >
              <CardHeader className="pb-2">
                <div className="flex items-start justify-between gap-2">
                  <CardTitle className="text-lg">
                    <Link
                      to={`/dashboards/${dashboard.id}`}
                      className="rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {dashboard.name}
                    </Link>
                  </CardTitle>
                  <div className="-mr-2 -mt-2 flex items-center" onClick={(e) => e.stopPropagation()}>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-11 w-11"
                      disabled={busyId === dashboard.id}
                      aria-label={dashboard.is_favorite ? `Remove ${dashboard.name} from favorites` : `Add ${dashboard.name} to favorites`}
                      aria-pressed={dashboard.is_favorite}
                      onClick={() => toggleFavorite(dashboard)}
                    >
                      <Star className={`h-4 w-4 ${dashboard.is_favorite ? 'fill-amber-500 text-amber-500' : ''}`} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-11 w-11"
                      disabled={busyId === dashboard.id}
                      aria-label={`Duplicate ${dashboard.name}`}
                      onClick={() => cloneDashboard(dashboard)}
                    >
                      <Copy className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-11 w-11 text-destructive hover:text-destructive"
                      disabled={busyId === dashboard.id}
                      aria-label={`Delete ${dashboard.name}`}
                      onClick={() => deleteDashboard(dashboard)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
                {dashboard.description && (
                  <CardDescription className="line-clamp-2">{dashboard.description}</CardDescription>
                )}
              </CardHeader>
              <CardContent className="pb-2">
                <div className="flex flex-wrap items-center gap-2">
                  {(dashboard.panels || []).slice(0, 4).map((panel: any, i: number) => (
                    <Badge key={i} variant="secondary" className="gap-1">
                      {getPanelTypeIcon(panel.type)}
                      {panel.title}
                    </Badge>
                  ))}
                  {(dashboard.panels || []).length > 4 && (
                    <Badge variant="secondary">+{dashboard.panels.length - 4}</Badge>
                  )}
                  {(dashboard.panels || []).length === 0 && (
                    <span className="text-sm text-muted-foreground">No panels yet</span>
                  )}
                </div>
              </CardContent>
              <CardFooter className="flex items-center justify-between text-xs text-muted-foreground">
                <div className="flex items-center gap-3">
                  <span className="flex items-center gap-1">
                    <Eye className="h-3 w-3" aria-hidden="true" />
                    {dashboard.view_count} views
                  </span>
                  <span className="flex items-center gap-1">
                    <Star className="h-3 w-3" aria-hidden="true" />
                    {dashboard.favorite_count}
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <Clock className="h-3 w-3" aria-hidden="true" />
                  {new Date(dashboard.updated_at).toLocaleDateString()}
                </div>
              </CardFooter>
            </Card>
          ))}
        </div>
      )}

      <Dialog open={showNewDialog} onOpenChange={(open) => { if (open) setShowNewDialog(true); else closeDialog(); }}>
        <DialogContent>
          <form onSubmit={createDashboard} noValidate>
            <DialogHeader>
              <DialogTitle>
                {selectedTemplate ? `Create from "${selectedTemplate.name}"` : 'New dashboard'}
              </DialogTitle>
              <DialogDescription>
                {selectedTemplate
                  ? 'The dashboard starts with the template\'s panels. You can change them afterwards.'
                  : 'Start with a blank dashboard and add your own panels.'}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-4">
              <div className="space-y-2">
                <Label htmlFor="dashboard-name">Name<span aria-hidden="true" className="ml-0.5 text-destructive">*</span></Label>
                <Input
                  id="dashboard-name"
                  className="min-h-[44px]"
                  placeholder="Ticket overview"
                  maxLength={LIMITS.short}
                  autoComplete="off"
                  aria-required="true"
                  value={newDashboardName}
                  aria-invalid={!!nameError}
                  aria-describedby={nameError ? 'dashboard-name-error' : undefined}
                  onChange={(e) => { setNewDashboardName(e.target.value); setNameError(''); setCreateError(null); }}
                />
                {nameError && <p id="dashboard-name-error" className="text-sm text-destructive">{nameError}</p>}
              </div>
              <FormAlert message={createError} />
              {selectedTemplate && (
                <div className="rounded-lg bg-muted p-3">
                  <p className="mb-2 text-sm font-medium">Includes</p>
                  <div className="flex flex-wrap items-center gap-2">
                    {(selectedTemplate.panels || []).map((panel: any, i: number) => (
                      <Badge key={i} variant="secondary" className="gap-1">
                        {getPanelTypeIcon(panel.type)}
                        {panel.title}
                      </Badge>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" className="min-h-[44px]" onClick={closeDialog}>
                Cancel
              </Button>
              <Button type="submit" className="min-h-[44px]" disabled={creating}>
                {creating ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" /> : <Plus className="mr-2 h-4 w-4" aria-hidden="true" />}
                {creating ? 'Creating…' : 'Create dashboard'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      {confirmDialog}
    </div>
  );
}
