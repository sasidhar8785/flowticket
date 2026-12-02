import React, { useState, useEffect, useCallback, useRef, Component, ErrorInfo } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import ReportGenerator from '@/components/analytics/ReportGenerator';
import { 
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, 
  PieChart, Pie, Cell, LineChart, Line, AreaChart, Area 
} from 'recharts';
import { 
  Loader2, Download, Filter, Calendar, TrendingUp, Users, Ticket, Clock, 
  Building2, FileText, Plus, Search, Settings, RefreshCw, Eye, ChevronDown,
  BarChart3, PieChart as PieChartIcon, TrendingDown, AlertCircle,
  Edit, Trash2, Share2, Copy, ArrowLeft, Lock, Globe, MoreVertical
} from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useAuth } from '@/contexts/AuthContext';
import { useEffectiveTenant } from '@/hooks/useTenant';
import { getCurrentTenantId } from '@/lib/api-client';
import { useToast } from '@/hooks/use-toast';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { 
  reportsService, 
  type DashboardReport, 
  type AnalyticsReport, 
  type SavedReport,
  type CustomReportFilter,
  type CustomReportDefinition
} from '@/services/ReportsService';
import { CustomReportBuilder } from '@/components/reports/CustomReportBuilder';
import { CsatSummaryCard } from '@/components/reports/CsatSummaryCard';
import { 
  type CustomReportDefinition as NewCustomReportDefinition,
  type SavedCustomReport,
  customReportBuilderService
} from '@/services/customReportBuilderService';

import { formatHours } from '@/lib/format-metrics';

const COLORS = ['#3b82f6', '#14b8a6', '#f59e0b', '#f97316', '#8b5cf6', '#22c55e'];
const formatDuration = formatHours;

/** Bucket start (UTC) from the analytics endpoint -> short axis label. */
const formatPeriod = (iso: string, groupBy: 'day' | 'week' | 'month') => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  if (groupBy === 'month') return d.toLocaleDateString(undefined, { month: 'short', year: 'numeric', timeZone: 'UTC' });
  if (groupBy === 'week') return `Week of ${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })}`;
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
};

const TOOLTIP_STYLE = {
  backgroundColor: 'hsl(var(--card))',
  border: '1px solid hsl(var(--border))',
  borderRadius: 8,
  color: 'hsl(var(--card-foreground))',
};

const csvCell = (value: unknown) => {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

// Error Boundary Component
class ReportsErrorBoundary extends Component<
  { children: React.ReactNode }, 
  { hasError: boolean; error?: Error }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Reports Error Boundary caught an error:', error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex items-center justify-center min-h-[400px]">
          <Card className="w-full max-w-md">
            <CardContent className="pt-6">
              <div className="text-center">
                <AlertCircle className="h-10 w-10 text-destructive mx-auto mb-4" aria-hidden="true" />
                <h3 className="text-lg font-semibold mb-2">Reports couldn't be shown</h3>
                <p className="text-muted-foreground mb-4">
                  Something went wrong while drawing this page. Reload to try again.
                </p>
                <Button
                  className="min-h-[44px]"
                  onClick={() => {
                    this.setState({ hasError: false, error: undefined });
                    window.location.reload();
                  }}
                >
                  <RefreshCw className="h-4 w-4 mr-2" aria-hidden="true" />
                  Reload page
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      );
    }

    return this.props.children;
  }
}

function ReportsContent() {
  const { user } = useAuth();
  const { tenantId: contextTenantId, tenantName } = useEffectiveTenant();
  const { toast } = useToast();
  const { confirm: confirmAction, confirmDialog } = useConfirm();
  const [createDialogOpen, setCreateDialogOpen] = useState(false);

  // Use context tenant ID or fallback to API client's tenant ID
  const tenantId = contextTenantId || getCurrentTenantId();
  
  
  // State management
  const [loading, setLoading] = useState(true);
  const [dashboardData, setDashboardData] = useState<DashboardReport | null>(null);
  const [analyticsData, setAnalyticsData] = useState<AnalyticsReport | null>(null);
  const [savedReports, setSavedReports] = useState<SavedReport[]>([]);
  const [selectedDateRange, setSelectedDateRange] = useState('30');
  const [customStartDate, setCustomStartDate] = useState('');
  const [customEndDate, setCustomEndDate] = useState('');
  const [activeTab, setActiveTab] = useState('dashboard');
  
  // Custom report state
  const [customReportData, setCustomReportData] = useState<any>(null);
  const [customReportLoading, setCustomReportLoading] = useState(false);
  
  // Analytics options state
  const [analyticsGroupBy, setAnalyticsGroupBy] = useState<'day' | 'week' | 'month'>('day');
  const [refreshing, setRefreshing] = useState(false);

  // Enterprise report management state
  const [searchQuery, setSearchQuery] = useState('');
  const [reportTypeFilter, setReportTypeFilter] = useState<string>('all');
  const [sortBy, setSortBy] = useState<string>('updated_at');
  const [editingReport, setEditingReport] = useState<SavedReport | null>(null);
  const [editDialogOpen, setEditDialogOpen] = useState(false);
  const [editName, setEditName] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [executedReportData, setExecutedReportData] = useState<any>(null);
  const [viewingSavedReport, setViewingSavedReport] = useState(false);

  // Enterprise sharing state
  const [shareDialogOpen, setShareDialogOpen] = useState(false);
  const [sharingReport, setSharingReport] = useState<SavedReport | null>(null);
  const [shareType, setShareType] = useState<'link' | 'user'>('link');
  const [shareableUsers, setShareableUsers] = useState<any[]>([]);
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [shareExpiry, setShareExpiry] = useState<string>('30');
  const [sharePermission, setSharePermission] = useState<'view' | 'edit'>('view');
  const [existingShares, setExistingShares] = useState<any[]>([]);
  const [shareLoading, setShareLoading] = useState(false);
  const [generatedShareUrl, setGeneratedShareUrl] = useState<string | null>(null);

  // Calculate date range
  const getDateRange = useCallback(() => {
    const endDate = new Date();
    const startDate = new Date();
    
    if (selectedDateRange === 'custom') {
      return {
        start: customStartDate,
        end: customEndDate
      };
    }
    
    const days = parseInt(selectedDateRange);
    startDate.setDate(endDate.getDate() - days);
    
    return {
      start: startDate.toISOString(),
      end: endDate.toISOString()
    };
  }, [selectedDateRange, customStartDate, customEndDate]);

  // Load dashboard data
  const loadDashboardData = useCallback(async () => {
    try {
      const { start, end } = getDateRange();
      const data = await reportsService.getDashboardReport(tenantId, start, end);
      setDashboardData(data || null);
    } catch (error) {
      console.error('Error loading dashboard data:', error);
      setDashboardData(null); // Ensure it's null on error
      toast({
        title: "Error",
        description: "Failed to load dashboard data",
        variant: "destructive"
      });
    }
  }, [tenantId, getDateRange, toast]);

  // Load analytics data
  const loadAnalyticsData = useCallback(async () => {
    try {
      const { start, end } = getDateRange();
      const data = await reportsService.getAnalyticsReport(tenantId, {
        startDate: start,
        endDate: end,
        groupBy: analyticsGroupBy
      });
      setAnalyticsData(data || null);
    } catch (error) {
      console.error('Error loading analytics data:', error);
      setAnalyticsData(null); // Ensure it's null on error
      toast({
        title: "Error",
        description: "Failed to load analytics data",
        variant: "destructive"
      });
    }
  }, [tenantId, getDateRange, analyticsGroupBy, toast]);

  // Load saved reports
  const loadSavedReports = useCallback(async () => {
    try {
      const reports = await customReportBuilderService.getSavedReports();
      setSavedReports(reports || []);
    } catch (error) {
      console.error('Error loading saved reports:', error);
      setSavedReports([]); // Ensure it's always an array on error
      toast({
        title: "Error",
        description: "Failed to load saved reports",
        variant: "destructive"
      });
    }
  }, [tenantId, toast]);

  // Load all data
  const loadAllData = useCallback(async () => {
    setLoading(true);
    try {
      await Promise.all([
        loadDashboardData(),
        loadAnalyticsData(),
        loadSavedReports()
      ]);
    } catch (error) {
      console.error('Error loading reports data:', error);
    } finally {
      setLoading(false);
    }
  }, [loadDashboardData, loadAnalyticsData, loadSavedReports]);

  // Refresh data
  const refreshData = async () => {
    setRefreshing(true);
    try {
      await loadAllData();
      toast({
        title: "Success",
        description: "Reports data refreshed successfully"
      });
    } catch (error) {
      toast({
        title: "Error", 
        description: "Failed to refresh data",
        variant: "destructive"
      });
    } finally {
      setRefreshing(false);
    }
  };

  // Export dashboard data
  const exportDashboardData = () => {
    if (!dashboardData) {
      toast({
        title: "Error",
        description: "No dashboard data available to export",
        variant: "destructive"
      });
      return;
    }
    
    try {
      const csvData = [
        ['Metric', 'Value'],
        ['Total Tickets', dashboardData.dashboard.total_tickets],
        ['Open Tickets', dashboardData.dashboard.open_tickets],
        ['Closed Tickets', dashboardData.dashboard.closed_tickets],
        ['Cancelled Tickets', dashboardData.dashboard.cancelled_tickets ?? 0],
        ['Average Resolution Time (hours)', dashboardData.dashboard.avg_resolution_hours.toFixed(2)],
        ['Average First Response (hours)', dashboardData.dashboard.avg_first_response_hours == null ? 'n/a' : dashboardData.dashboard.avg_first_response_hours.toFixed(2)],
        ['SLA Compliance (%)', dashboardData.dashboard.sla_compliance_rate == null ? 'n/a' : dashboardData.dashboard.sla_compliance_rate.toFixed(1)],
        [''],
        ['Status Distribution', ''],
        ...(dashboardData.status_distribution || []).map(item => [item.status, item.count]),
        [''],
        ['Priority Distribution', ''],
        ...(dashboardData.priority_distribution || []).map(item => [item.priority, item.count]),
      ];

      const csvContent = csvData.map(row => row.join(',')).join('\n');
      const blob = new Blob([csvContent], { type: 'text/csv' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `dashboard-report-${new Date().toISOString().split('T')[0]}.csv`;
      a.click();
      window.URL.revokeObjectURL(url);
      
      toast({
        title: "Success",
        description: "Dashboard data exported successfully"
      });
    } catch (error) {
      console.error('Export error:', error);
      toast({
        title: "Error",
        description: "Failed to export dashboard data",
        variant: "destructive"
      });
    }
  };

  // Convert new custom report definition to legacy format
  const convertToLegacyFormat = (newDefinition: NewCustomReportDefinition): CustomReportDefinition => {
    return {
      reportName: newDefinition.name,
      description: newDefinition.description || '',
      columns: newDefinition.configuration.columns,
      filters: newDefinition.configuration.filters,
      groupBy: newDefinition.configuration.groupBy,
      sortBy: newDefinition.configuration.sortBy,
      limit: newDefinition.configuration.limit
    };
  };

  // Generate custom report
  const generateCustomReport = async (reportDefinition: NewCustomReportDefinition) => {
    setCustomReportLoading(true);
    try {
      // Convert to legacy format for the old reports service
      const legacyDefinition = convertToLegacyFormat(reportDefinition);
      const data = await reportsService.generateCustomReport(tenantId, legacyDefinition);
      setCustomReportData(data);
      
      toast({
        title: "Success",
        description: `Custom report "${reportDefinition.name}" generated successfully`
      });
    } catch (error) {
      console.error('Error generating custom report:', error);
      toast({
        title: "Error",
        description: "Failed to generate custom report",
        variant: "destructive"
      });
    } finally {
      setCustomReportLoading(false);
    }
  };

  // Execute saved report
  const executeSavedReport = async (report: SavedReport) => {
    try {
      setCustomReportLoading(true);
      
      // Convert saved report configuration to custom report format
      const reportDefinition = {
        reportName: report.name,
        description: report.description,
        ...report.configuration
      };
      
      const data = await reportsService.generateCustomReport(tenantId || '', reportDefinition);
      setCustomReportData(data);
      
      // Switch to custom reports tab to show the results
      setActiveTab('custom');
      
      toast({
        title: "Success",
        description: `Report "${report.name}" executed successfully`,
      });
    } catch (error) {
      console.error('Error executing saved report:', error);
      toast({
        title: "Error",
        description: "Failed to execute saved report",
        variant: "destructive"
      });
    } finally {
      setCustomReportLoading(false);
    }
  };

  // ===== ENTERPRISE REPORT MANAGEMENT =====

  // Execute saved report using the dedicated endpoint (shows aggregation results correctly)
  const executeAndViewReport = async (report: SavedReport) => {
    try {
      setCustomReportLoading(true);
      
      const result = await customReportBuilderService.executeSavedReport(report.id);
      
      setExecutedReportData(result);
      setViewingSavedReport(true);
      
      toast({
        title: "Success",
        description: `Report "${result.report_name}" executed successfully`,
      });
    } catch (error) {
      console.error('Error executing saved report:', error);
      toast({
        title: "Error",
        description: "Failed to execute saved report",
        variant: "destructive"
      });
    } finally {
      setCustomReportLoading(false);
    }
  };

  // Back to saved reports list
  const backToSavedReports = () => {
    setExecutedReportData(null);
    setViewingSavedReport(false);
  };

  // Search/filter reports
  const searchReports = useCallback(async () => {
    try {
      const result = await customReportBuilderService.searchCustomReports({
        search: searchQuery || undefined,
        type: reportTypeFilter !== 'all' ? reportTypeFilter : undefined,
        sortBy: sortBy,
        sortOrder: 'DESC'
      });
      setSavedReports(result.reports);
    } catch (error) {
      console.error('Error searching reports:', error);
      toast({
        title: "Couldn't search reports",
        description: 'Try again in a moment.',
        variant: 'destructive'
      });
    }
  }, [searchQuery, reportTypeFilter, sortBy, toast]);

  const requestDeleteReport = async (report: SavedReport) => {
    const ok = await confirmAction({
      title: `Delete "${report.name}"?`,
      description: "Shared links to this report stop working. This can't be undone.",
      confirmLabel: 'Delete report',
      destructive: true,
    });
    if (ok) await handleDeleteReport(report.id, report.name);
  };

  // Delete report
  const handleDeleteReport = async (reportId: string, reportName: string) => {
    try {
      await customReportBuilderService.deleteCustomReport(reportId);
      toast({
        title: "Success",
        description: `Report "${reportName}" deleted successfully`,
      });
      loadSavedReports();
    } catch (error) {
      console.error('Error deleting report:', error);
      toast({
        title: "Error",
        description: "Failed to delete report",
        variant: "destructive"
      });
    }
  };

  // Duplicate report
  const handleDuplicateReport = async (reportId: string) => {
    try {
      const newReport = await customReportBuilderService.duplicateCustomReport(reportId);
      toast({
        title: "Success",
        description: `Report duplicated as "${newReport.name}"`,
      });
      loadSavedReports();
    } catch (error) {
      console.error('Error duplicating report:', error);
      toast({
        title: "Error",
        description: "Failed to duplicate report",
        variant: "destructive"
      });
    }
  };

  // Share/unshare report - Enterprise Version
  const openShareDialog = async (report: SavedReport) => {
    setSharingReport(report);
    setShareDialogOpen(true);
    setShareLoading(true);
    setGeneratedShareUrl(null);
    setSelectedUserIds([]);
    
    try {
      // Load shareable users and existing shares in parallel
      const [usersResult, sharesResult] = await Promise.all([
        customReportBuilderService.getShareableUsers(),
        customReportBuilderService.getReportShares(report.id)
      ]);
      
      // usersResult is an array directly from the service
      setShareableUsers(usersResult || []);
      setExistingShares(sharesResult.shares || []);
      
      // Check if there's an existing link share
      const linkShare = (sharesResult.shares || []).find((s: any) => s.share_type === 'link');
      if (linkShare?.share_url) {
        setGeneratedShareUrl(linkShare.share_url);
      }
    } catch (error) {
      console.error('Error loading share data:', error);
      toast({
        title: "Error",
        description: "Failed to load sharing information",
        variant: "destructive"
      });
    } finally {
      setShareLoading(false);
    }
  };

  const handleCreateShare = async () => {
    if (!sharingReport) return;
    
    setShareLoading(true);
    try {
      const options: any = {
        share_type: shareType,
        permissions: shareType === 'link' ? 'view' : sharePermission,
        expires_in_days: shareExpiry === 'never' ? undefined : parseInt(shareExpiry)
      };
      
      if (shareType === 'user' && selectedUserIds.length > 0) {
        options.user_ids = selectedUserIds;
      }
      
      const result = await customReportBuilderService.shareReport(sharingReport.id, options);
      
      const shareUrl = result.shares?.find((s) => s.share_url)?.share_url;
      if (shareUrl) {
        setGeneratedShareUrl(shareUrl);
      }
      
      // Reload shares
      const sharesResult = await customReportBuilderService.getReportShares(sharingReport.id);
      setExistingShares(sharesResult.shares || []);
      
      toast({
        title: "Success",
        description: shareType === 'link' 
          ? "Shareable link generated successfully" 
          : `Report shared with ${selectedUserIds.length} user(s)`,
      });
      
      loadSavedReports();
    } catch (error) {
      console.error('Error sharing report:', error);
      toast({
        title: "Error",
        description: "Failed to share report",
        variant: "destructive"
      });
    } finally {
      setShareLoading(false);
    }
  };

  const handleRemoveShare = async (shareId: string) => {
    if (!sharingReport) return;
    
    try {
      await customReportBuilderService.removeShare(sharingReport.id, shareId);
      setExistingShares(existingShares.filter(s => s.id !== shareId));
      
      // Check if the removed share was the link share
      const removedShare = existingShares.find(s => s.id === shareId);
      if (removedShare?.share_type === 'link') {
        setGeneratedShareUrl(null);
      }
      
      toast({
        title: "Success",
        description: "Share removed successfully",
      });
      loadSavedReports();
    } catch (error) {
      console.error('Error removing share:', error);
      toast({
        title: "Error",
        description: "Failed to remove share",
        variant: "destructive"
      });
    }
  };

  const handleMakePrivate = async () => {
    if (!sharingReport) return;
    
    try {
      await customReportBuilderService.unshareReport(sharingReport.id);
      setExistingShares([]);
      setGeneratedShareUrl(null);
      setShareDialogOpen(false);
      
      toast({
        title: "Success",
        description: "Report is now private",
      });
      loadSavedReports();
    } catch (error) {
      console.error('Error making report private:', error);
      toast({
        title: "Error",
        description: "Failed to update sharing status",
        variant: "destructive"
      });
    }
  };

  const copyShareUrl = () => {
    if (generatedShareUrl) {
      navigator.clipboard.writeText(generatedShareUrl);
      toast({
        title: "Copied!",
        description: "Share URL copied to clipboard",
      });
    }
  };

  // Legacy share handler for quick toggle
  const handleShareReport = async (reportId: string, currentlyPublic: boolean) => {
    // Find the report and open the enterprise share dialog
    const report = savedReports.find(r => r.id === reportId);
    if (report) {
      openShareDialog(report);
    }
  };

  // Open edit dialog
  const openEditDialog = (report: SavedReport) => {
    setEditingReport(report);
    setEditName(report.name);
    setEditDescription(report.description || '');
    setEditDialogOpen(true);
  };

  // Save edited report
  const handleSaveEdit = async () => {
    if (!editingReport) return;
    
    try {
      await customReportBuilderService.updateCustomReport(editingReport.id, {
        name: editName,
        description: editDescription
      });
      toast({
        title: "Success",
        description: "Report updated successfully",
      });
      setEditDialogOpen(false);
      setEditingReport(null);
      loadSavedReports();
    } catch (error) {
      console.error('Error updating report:', error);
      toast({
        title: "Error",
        description: "Failed to update report",
        variant: "destructive"
      });
    }
  };

  // Export report to CSV
  const handleExportReport = async (report: SavedReport) => {
    try {
      const result = await customReportBuilderService.executeSavedReport(report.id);
      
      if (!result.results || result.results.length === 0) {
        toast({
          title: "Warning",
          description: "No data to export",
          variant: "destructive"
        });
        return;
      }
      
      // Generate CSV
      const headers = Object.keys(result.results[0]);
      const csvRows = [
        headers.join(','),
        ...result.results.map((row: any) => 
          headers.map(h => {
            const value = row[h];
            if (value === null || value === undefined) return '';
            if (typeof value === 'string' && (value.includes(',') || value.includes('"'))) {
              return `"${value.replace(/"/g, '""')}"`;
            }
            return value;
          }).join(',')
        )
      ];
      
      const csvContent = csvRows.join('\n');
      const blob = new Blob([csvContent], { type: 'text/csv' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${report.name.replace(/\s+/g, '_')}_${new Date().toISOString().split('T')[0]}.csv`;
      a.click();
      window.URL.revokeObjectURL(url);
      
      toast({
        title: "Success",
        description: "Report exported successfully"
      });
    } catch (error) {
      console.error('Error exporting report:', error);
      toast({
        title: "Error",
        description: "Failed to export report",
        variant: "destructive"
      });
    }
  };

  // Debounced search effect
  const searchMounted = useRef(false);
  useEffect(() => {
    if (!searchMounted.current) {
      searchMounted.current = true;
      return;
    }
    const timer = setTimeout(() => {
      searchReports();
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery, reportTypeFilter, sortBy, searchReports]);

  // Initial load
  useEffect(() => {
    if (tenantId) {
      loadAllData();
    }
  }, [tenantId, loadAllData]);

  // Reload when date range or grouping changes
  useEffect(() => {
    if (selectedDateRange === 'custom' && (!customStartDate || !customEndDate)) return;
    if (tenantId && !loading) {
      loadDashboardData();
      loadAnalyticsData();
    }
  }, [selectedDateRange, customStartDate, customEndDate, analyticsGroupBy, tenantId, loadDashboardData, loadAnalyticsData, loading]);

  // Names the period on every card; the same wording as Dashboard, Analytics, Operations center and SLA management.
  const periodText = selectedDateRange === 'custom'
    ? (customStartDate && customEndDate ? `${customStartDate.slice(0, 10)} to ${customEndDate.slice(0, 10)}` : 'Custom range')
    : selectedDateRange === '365' ? 'Last 12 months' : `Last ${selectedDateRange} days`;

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 className="h-8 w-8 animate-spin text-primary" aria-hidden="true" />
        <span role="status" className="ml-2 text-sm text-muted-foreground">Loading reports…</span>
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Building2 className="h-5 w-5 text-muted-foreground" />
            <span className="text-sm text-muted-foreground">{tenantName}</span>
          </div>
          <h1 className="text-3xl font-semibold tracking-tight">Reports</h1>
          <p className="text-muted-foreground">Ticket metrics, trends and saved reports for your organization.</p>
        </div>
        
        <div className="flex flex-wrap gap-2">
          <Select value={selectedDateRange} onValueChange={setSelectedDateRange}>
            <SelectTrigger aria-label="Date range" className="min-h-[44px] w-44">
              <Calendar className="h-4 w-4 mr-2" aria-hidden="true" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="7">Last 7 days</SelectItem>
              <SelectItem value="30">Last 30 days</SelectItem>
              <SelectItem value="90">Last 90 days</SelectItem>
              <SelectItem value="365">Last 12 months</SelectItem>
              <SelectItem value="custom">Custom range</SelectItem>
            </SelectContent>
          </Select>
          
          <Button variant="outline" className="min-h-[44px]" onClick={refreshData} disabled={refreshing}>
            <RefreshCw className={`h-4 w-4 mr-2 ${refreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </Button>
          
          <Button variant="outline" className="min-h-[44px]" onClick={exportDashboardData}>
            <Download className="h-4 w-4 mr-2" aria-hidden="true" />
            Export summary
          </Button>
          
          <Button className="min-h-[44px]" onClick={() => setCreateDialogOpen(true)}>
                <Plus className="h-4 w-4 mr-2" />
                Custom Report
              </Button>
        </div>
      </div>

      {/* Custom Date Range */}
      {selectedDateRange === 'custom' && (
        <Card>
          <CardContent className="pt-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <Label htmlFor="start-date">Start date</Label>
                <Input
                  id="start-date"
                  className="min-h-[44px]"
                  type="date"
                  value={customStartDate}
                  onChange={(e) => setCustomStartDate(e.target.value)}
                />
              </div>
              <div>
                <Label htmlFor="end-date">End date</Label>
                <Input
                  id="end-date"
                  className="min-h-[44px]"
                  type="date"
                  value={customEndDate}
                  onChange={(e) => setCustomEndDate(e.target.value)}
                />
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Main Content */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-6">
        <TabsList className="h-auto flex-wrap">
          <TabsTrigger value="dashboard" className="min-h-[44px]">Summary</TabsTrigger>
          <TabsTrigger value="analytics" className="min-h-[44px]">Trends</TabsTrigger>
          <TabsTrigger value="custom" className="min-h-[44px]">Last run</TabsTrigger>
          <TabsTrigger value="saved" className="min-h-[44px]">Saved reports</TabsTrigger>
          <TabsTrigger value="generate" className="min-h-[44px]">Quick reports</TabsTrigger>
        </TabsList>

        {/* Dashboard Tab */}
        <TabsContent value="dashboard" className="space-y-6">
          {loading ? (
            <div className="flex items-center justify-center h-64">
              <Loader2 className="h-8 w-8 animate-spin" />
            </div>
          ) : dashboardData ? (
            <>
              {/* Key Metrics */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
                <Card>
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                    <CardTitle className="text-sm font-medium">Total tickets</CardTitle>
                    <Ticket className="h-4 w-4 text-muted-foreground" />
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-semibold">{dashboardData.dashboard.total_tickets}</div>
                    <p className="text-xs text-muted-foreground">Created · {periodText}</p>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                    <CardTitle className="text-sm font-medium">Open tickets</CardTitle>
                    <TrendingUp className="h-4 w-4 text-muted-foreground" />
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-semibold">{dashboardData.dashboard.open_tickets}</div>
                    <p className="text-xs text-muted-foreground">Still open from this range · {dashboardData.dashboard.open_now ?? dashboardData.dashboard.open_tickets} open now in total</p>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                    <CardTitle className="text-sm font-medium">Resolved tickets</CardTitle>
                    <Users className="h-4 w-4 text-muted-foreground" />
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-semibold">{dashboardData.dashboard.closed_tickets}</div>
                    <p className="text-xs text-muted-foreground">
                      {dashboardData.dashboard.resolution_rate != null ? `${Math.round(dashboardData.dashboard.resolution_rate)}% of those created · ` : ''}{periodText}
                    </p>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                    <CardTitle className="text-sm font-medium">Average resolution time</CardTitle>
                    <Clock className="h-4 w-4 text-muted-foreground" />
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-semibold">{dashboardData.dashboard.closed_tickets > 0 ? formatHours(dashboardData.dashboard.avg_resolution_hours) : 'None yet'}</div>
                    <p className="text-xs text-muted-foreground">
                      {dashboardData.dashboard.median_resolution_hours != null ? `Median ${formatHours(dashboardData.dashboard.median_resolution_hours)} · ` : ''}{periodText}
                    </p>
                  </CardContent>
                </Card>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
                <Card>
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                    <CardTitle className="text-sm font-medium">Average first response</CardTitle>
                    <Clock className="h-4 w-4 text-muted-foreground" />
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-semibold">
                      {dashboardData.dashboard.avg_first_response_hours == null
                        ? 'Not available'
                        : formatDuration(dashboardData.dashboard.avg_first_response_hours)}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {dashboardData.dashboard.avg_first_response_hours == null
                        ? 'No ticket in this range has had a response yet'
                        : `Time to the first staff reply · ${periodText} · ${dashboardData.dashboard.tickets_with_first_response ?? 0} tickets`}
                    </p>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                    <CardTitle className="text-sm font-medium">SLA compliance</CardTitle>
                    <TrendingUp className="h-4 w-4 text-muted-foreground" />
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-semibold">
                      {dashboardData.dashboard.sla_compliance_rate == null ? 'Not available' : `${dashboardData.dashboard.sla_compliance_rate.toFixed(1)}%`}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {dashboardData.dashboard.sla_compliance_rate == null
                        ? 'No ticket in this range is covered by an SLA policy'
                        : `Resolution targets met · ${periodText} · ${dashboardData.dashboard.sla_tracked_tickets ?? 0} tickets with an SLA policy`}
                    </p>
                  </CardContent>
                </Card>

                <CsatSummaryCard days={selectedDateRange === 'custom' ? 30 : parseInt(selectedDateRange, 10) || 30} />
              </div>

              {/* Charts */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <Card>
                  <CardHeader>
                    <CardTitle>Tickets by status</CardTitle>
                    <CardDescription>How tickets are spread across statuses</CardDescription>
                  </CardHeader>
                  <CardContent>
                    <ResponsiveContainer width="100%" height={300}>
                      <BarChart data={dashboardData.status_distribution || []}>
                        <CartesianGrid strokeDasharray="3 3" />
                        <XAxis dataKey="status" />
                        <YAxis />
                        <Tooltip contentStyle={TOOLTIP_STYLE} />
                        <Bar dataKey="count" fill="hsl(var(--primary))" />
                      </BarChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle>Tickets by priority</CardTitle>
                    <CardDescription>How tickets are spread across priorities</CardDescription>
                  </CardHeader>
                  <CardContent>
                    <ResponsiveContainer width="100%" height={300}>
                      <PieChart>
                        <Pie
                          data={dashboardData.priority_distribution || []}
                          cx="50%"
                          cy="50%"
                          labelLine={false}
                          label={({ priority, count }) => `${priority}: ${count}`}
                          outerRadius={80}
                          fill="#8884d8"
                          dataKey="count"
                        >
                          {(dashboardData.priority_distribution || []).map((entry, index) => (
                            <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                          ))}
                        </Pie>
                        <Tooltip contentStyle={TOOLTIP_STYLE} />
                      </PieChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>
              </div>

              {/* Recent Tickets */}
              <Card>
                <CardHeader>
                  <CardTitle>Recent tickets</CardTitle>
                  <CardDescription>The latest tickets and their status</CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="space-y-4">
                    {(dashboardData.recent_tickets || []).length > 0 ? (
                      (dashboardData.recent_tickets || []).slice(0, 10).map((ticket) => (
                        <div key={ticket.id} className="flex items-center justify-between p-4 border rounded-lg">
                          <div className="flex-1">
                            <h4 className="font-medium">{ticket.title}</h4>
                            <p className="text-sm text-muted-foreground">
                              Created {new Date(ticket.created_at).toLocaleDateString()}
                            </p>
                          </div>
                          <div className="flex items-center space-x-4">
                            <Badge variant="outline">
                              {ticket.priority}
                            </Badge>
                            <Badge variant={ticket.status === 'open' ? 'destructive' : 'default'}>
                              {ticket.status}
                            </Badge>
                          </div>
                        </div>
                      ))
                    ) : (
                      <div className="text-center py-8 text-muted-foreground">
                        No tickets yet in this range
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>
            </>
          ) : (
            <Card>
              <CardContent className="pt-6">
                <div className="text-center py-8">
                  <AlertCircle className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
                  <h3 className="text-lg font-medium mb-2">Summary isn't available</h3>
                  <p className="text-muted-foreground">We couldn't load the summary for this date range.</p>
                  <Button
                    variant="outline"
                    onClick={loadDashboardData}
                    className="mt-4 min-h-[44px]"
                  >
                    <RefreshCw className="h-4 w-4 mr-2" aria-hidden="true" />
                    Try again
                  </Button>
                </div>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* Analytics Tab */}
        <TabsContent value="analytics" className="space-y-6">
          <div className="flex justify-between items-center">
            <h2 className="text-lg font-semibold">Trends</h2>
            <Select value={analyticsGroupBy} onValueChange={(value: any) => setAnalyticsGroupBy(value)}>
              <SelectTrigger aria-label="Group by" className="min-h-[44px] w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="day">Daily</SelectItem>
                <SelectItem value="week">Weekly</SelectItem>
                <SelectItem value="month">Monthly</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {loading ? (
            <div className="flex items-center justify-center h-64">
              <Loader2 className="h-8 w-8 animate-spin" />
            </div>
          ) : analyticsData ? (
            <div className="space-y-6">
              {/* Time Series Chart */}
              <Card>
                <CardHeader>
                  <CardTitle>Tickets over time</CardTitle>
                  <CardDescription>Tickets created and resolved over the selected period</CardDescription>
                </CardHeader>
                <CardContent>
                  <ResponsiveContainer width="100%" height={400}>
                    <LineChart data={analyticsData.time_series || []}>
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis dataKey="period" tickFormatter={(v: string) => formatPeriod(v, analyticsGroupBy)} />
                      <YAxis allowDecimals={false} />
                      <Tooltip contentStyle={TOOLTIP_STYLE} labelFormatter={(v: string) => formatPeriod(v, analyticsGroupBy)} />
                      <Legend />
                      <Line type="monotone" dataKey="tickets_created" stroke="#3b82f6" name="Created" />
                      <Line type="monotone" dataKey="tickets_resolved" stroke="#10b981" name="Resolved" />
                    </LineChart>
                  </ResponsiveContainer>
                </CardContent>
              </Card>

              {/* Agent Performance */}
              <Card>
                <CardHeader>
                  <CardTitle>Agents</CardTitle>
                  <CardDescription>Top agents by resolution rate</CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="space-y-4">
                    {(analyticsData.agent_performance || []).slice(0, 5).map((agent, index) => (
                      <div key={agent.agent_id} className="flex items-center justify-between p-4 border rounded-lg">
                        <div>
                          <h4 className="font-medium">{agent.agent_name || agent.agent_email}</h4>
                          <p className="text-sm text-muted-foreground">
                            {agent.resolved_count} resolved of {agent.total_assigned} assigned
                          </p>
                        </div>
                        <div className="text-right">
                          <div className="text-lg font-bold">{agent.resolution_rate.toFixed(1)}%</div>
                          <div className="text-sm text-muted-foreground">
                            Average {agent.avg_resolution_hours.toFixed(1)}h
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>

              {/* SLA Performance */}
              <Card>
                <CardHeader>
                  <CardTitle>SLA compliance</CardTitle>
                  <CardDescription>Share of tickets within SLA, by priority</CardDescription>
                </CardHeader>
                <CardContent>
                  {(analyticsData.sla_performance || []).length === 0 ? (
                    <p className="py-10 text-center text-sm text-muted-foreground">
                      No ticket in this range is covered by an SLA policy. Create a policy under SLA management to see compliance here.
                    </p>
                  ) : (
                  <ResponsiveContainer width="100%" height={300}>
                    <BarChart data={analyticsData.sla_performance}>
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis dataKey="priority" />
                      <YAxis />
                      <Tooltip contentStyle={TOOLTIP_STYLE} formatter={(value: any, name: string) => 
                        name === 'sla_compliance_rate' ? [`${value.toFixed(1)}%`, 'SLA Compliance'] : [value, name]
                      } />
                      <Bar dataKey="sla_compliance_rate" fill="#10b981" name="SLA Compliance %" />
                    </BarChart>
                  </ResponsiveContainer>
                  )}
                </CardContent>
              </Card>
            </div>
          ) : (
            <Card>
              <CardContent className="pt-6">
                <div className="text-center py-8">
                  <BarChart3 className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
                  <h3 className="text-lg font-medium mb-2">Trends aren't available</h3>
                  <p className="text-muted-foreground">We couldn't load trends for this date range.</p>
                  <Button
                    variant="outline"
                    onClick={loadAnalyticsData}
                    className="mt-4 min-h-[44px]"
                  >
                    <RefreshCw className="h-4 w-4 mr-2" aria-hidden="true" />
                    Try again
                  </Button>
                </div>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* Custom Reports Tab */}
        <TabsContent value="custom" className="space-y-6">
          <div className="flex justify-between items-center">
            <h2 className="text-lg font-semibold">Last run</h2>
            <Button className="min-h-[44px]" onClick={() => setCreateDialogOpen(true)}>
                  <Plus className="h-4 w-4 mr-2" />
                  New report
                </Button>
          </div>

          {customReportData ? (
            <Card>
              <CardHeader>
                <CardTitle>{customReportData.report_name}</CardTitle>
                <CardDescription>{customReportData.description}</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="mb-4">
                  <p className="text-sm text-muted-foreground">
                    {customReportData.total_records} records
                  </p>
                </div>
                <div className="relative overflow-x-auto">
                  <table className="w-full border-collapse border border-border">
                    <thead>
                      <tr className="bg-muted/50">
                        {(customReportData.results || []).length > 0 && Object.keys(customReportData.results[0]).map((key) => (
                          <th key={key} className="border border-border px-4 py-2 text-left font-medium">
                            {key}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {(customReportData.results || []).slice(0, 50).map((row: any, index: number) => (
                        <tr key={index} className="hover:bg-muted/50">
                          {Object.values(row).map((value: any, cellIndex) => (
                            <td key={cellIndex} className="border border-border px-4 py-2">
                              {typeof value === 'string' && value.includes('T') && value.includes('Z') 
                                ? new Date(value).toLocaleString()
                                : String(value || '')
                              }
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {(customReportData.results || []).length > 50 && (
                  <p className="text-sm text-muted-foreground mt-4">
                    Showing first 50 of {customReportData.total_records} records
                  </p>
                )}
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardContent className="pt-6">
                <div className="text-center py-8">
                  <FileText className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
                  <h3 className="text-lg font-medium mb-2">No report has been run yet</h3>
                  <p className="text-muted-foreground mb-4">
                    Create a report with your own filters and columns, then run it from Saved reports.
                  </p>
                  <Button className="min-h-[44px]" onClick={() => setCreateDialogOpen(true)}>
                        <Plus className="h-4 w-4 mr-2" />
                        Create a report
                      </Button>
                </div>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        {/* Saved Reports Tab */}
        <TabsContent value="saved" className="space-y-6">
          {/* Edit Report Dialog */}
          <Dialog open={editDialogOpen} onOpenChange={setEditDialogOpen}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Edit report</DialogTitle>
                <DialogDescription>
                  Update the report name and description.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4 py-4">
                <div className="space-y-2">
                  <Label htmlFor="edit-name">Name</Label>
                  <Input
                    id="edit-name"
                    className="min-h-[44px]"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    placeholder="Weekly ticket summary"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="edit-description">Description</Label>
                  <Textarea
                    id="edit-description"
                    value={editDescription}
                    onChange={(e) => setEditDescription(e.target.value)}
                    placeholder="What this report shows"
                    rows={3}
                  />
                </div>
              </div>
              <DialogFooter>
                <Button variant="outline" className="min-h-[44px]" onClick={() => setEditDialogOpen(false)}>
                  Cancel
                </Button>
                <Button className="min-h-[44px]" onClick={handleSaveEdit} disabled={!editName.trim()}>
                  Save changes
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          {/* Enterprise Share Report Dialog */}
          <Dialog open={shareDialogOpen} onOpenChange={setShareDialogOpen}>
            <DialogContent className="max-w-2xl">
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2">
                  <Share2 className="h-5 w-5" />
                  Share "{sharingReport?.name}"
                </DialogTitle>
                <DialogDescription>
                  Share this report with specific people or create a link that anyone can open.
                </DialogDescription>
              </DialogHeader>
              
              {shareLoading ? (
                <div className="flex items-center justify-center py-8">
                  <Loader2 className="h-8 w-8 animate-spin" />
                  <span className="ml-2">Loading share options...</span>
                </div>
              ) : (
                <div className="space-y-6 py-4">
                  {/* Warning if report is already shared */}
                  {existingShares.length > 0 && (
                    <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-4">
                      <div className="flex items-start gap-3">
                        <AlertCircle className="h-5 w-5 text-amber-600 dark:text-amber-400 mt-0.5" aria-hidden="true" />
                        <div>
                          <h4 className="font-medium text-amber-800 dark:text-amber-300">This report is already shared</h4>
                          <p className="text-sm text-amber-700 dark:text-amber-400 mt-1">
                            It has {existingShares.length} active {existingShares.length === 1 ? 'share' : 'shares'}. They are listed below.
                          </p>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Generated Share URL Display */}
                  {generatedShareUrl && (
                    <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-4">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <h4 className="font-medium text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
                            <Globe className="h-4 w-4" aria-hidden="true" />
                            Shareable link
                          </h4>
                          <p className="text-sm text-emerald-700 dark:text-emerald-400 mt-1 break-all font-mono">
                            {generatedShareUrl}
                          </p>
                        </div>
                        <Button variant="outline" className="min-h-[44px] shrink-0" onClick={copyShareUrl}>
                          <Copy className="h-4 w-4 mr-1" aria-hidden="true" />
                          Copy
                        </Button>
                      </div>
                    </div>
                  )}

                  {/* Share Type Selection */}
                  <div className="space-y-2">
                    <Label>Share with</Label>
                    <div className="flex gap-4">
                      <label className="flex min-h-[44px] items-center gap-2 cursor-pointer">
                        <input
                          type="radio"
                          name="shareType"
                          value="link"
                          checked={shareType === 'link'}
                          onChange={() => setShareType('link')}
                          className="w-4 h-4"
                        />
                        <Globe className="h-4 w-4" />
                        <span>Anyone with a link</span>
                      </label>
                      <label className="flex min-h-[44px] items-center gap-2 cursor-pointer">
                        <input
                          type="radio"
                          name="shareType"
                          value="user"
                          checked={shareType === 'user'}
                          onChange={() => setShareType('user')}
                          className="w-4 h-4"
                        />
                        <Users className="h-4 w-4" />
                        <span>Specific people</span>
                      </label>
                    </div>
                  </div>

                  {/* User Selection (when sharing with specific users) */}
                  {shareType === 'user' && (
                    <div className="space-y-2">
                      <Label>People</Label>
                      <div className="border rounded-lg max-h-48 overflow-y-auto p-2 space-y-1">
                        {shareableUsers.length > 0 ? (
                          shareableUsers.map((u: any) => (
                            <label key={u.id} className="flex min-h-[44px] items-center gap-2 p-2 hover:bg-muted/50 rounded cursor-pointer">
                              <input
                                type="checkbox"
                                checked={selectedUserIds.includes(u.id)}
                                onChange={(e) => {
                                  if (e.target.checked) {
                                    setSelectedUserIds([...selectedUserIds, u.id]);
                                  } else {
                                    setSelectedUserIds(selectedUserIds.filter(id => id !== u.id));
                                  }
                                }}
                                className="w-4 h-4"
                              />
                              <div className="flex-1">
                                <span className="font-medium">{u.name || u.email}</span>
                                {u.email && u.name && (
                                  <span className="text-sm text-muted-foreground ml-2">({u.email})</span>
                                )}
                              </div>
                              <Badge variant="outline" className="text-xs">{u.role}</Badge>
                            </label>
                          ))
                        ) : (
                          <p className="text-center text-muted-foreground py-4">
                            There is nobody to share with yet
                          </p>
                        )}
                      </div>
                      {selectedUserIds.length > 0 && (
                        <p className="text-sm text-muted-foreground">
                          {selectedUserIds.length} selected
                        </p>
                      )}
                    </div>
                  )}

                  {/* Share Options */}
                  <div className="grid grid-cols-2 gap-4">
                    <div className="space-y-2">
                      <Label htmlFor="share-permission">Permission</Label>
                      <Select
                        value={shareType === 'link' ? 'view' : sharePermission}
                        onValueChange={(v: 'view' | 'edit') => setSharePermission(v)}
                        disabled={shareType === 'link'}
                      >
                        <SelectTrigger id="share-permission" className="min-h-[44px]">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="view">View only</SelectItem>
                          <SelectItem value="edit">Can edit</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="share-expiry">Expires</Label>
                      <Select value={shareExpiry} onValueChange={setShareExpiry}>
                        <SelectTrigger id="share-expiry" className="min-h-[44px]">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="7">7 days</SelectItem>
                          <SelectItem value="30">30 days</SelectItem>
                          <SelectItem value="90">90 days</SelectItem>
                          <SelectItem value="365">1 year</SelectItem>
                          <SelectItem value="never">Never</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>

                  {/* Existing Shares List */}
                  {existingShares.length > 0 && (
                    <div className="space-y-2">
                      <Label>Current shares</Label>
                      <div className="border rounded-lg divide-y">
                        {existingShares.map((share: any) => (
                          <div key={share.id} className="flex items-center justify-between p-3">
                            <div className="flex items-center gap-3">
                              {share.share_type === 'link' ? (
                                <Globe className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                              ) : (
                                <Users className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                              )}
                              <div>
                                <p className="font-medium">
                                  {share.share_type === 'link' 
                                    ? 'Link' 
                                    : share.shared_with_user?.name || share.shared_with_user?.email || 'User'
                                  }
                                </p>
                                <p className="text-xs text-muted-foreground">
                                  {share.permissions === 'edit' ? 'Can edit' : 'View only'} • 
                                  {share.expires_at 
                                    ? ` Expires ${new Date(share.expires_at).toLocaleDateString()}`
                                    : ' Never expires'
                                  }
                                </p>
                              </div>
                            </div>
                            <Button
                              variant="ghost"
                              size="icon"
                              className="h-11 w-11 text-destructive hover:text-destructive"
                              aria-label="Remove this share"
                              onClick={() => handleRemoveShare(share.id)}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
              
              <DialogFooter className="flex justify-between">
                <div>
                  {existingShares.length > 0 && (
                    <Button variant="outline" className="min-h-[44px] text-destructive hover:text-destructive" onClick={handleMakePrivate}>
                      <Lock className="h-4 w-4 mr-2" aria-hidden="true" />
                      Make private
                    </Button>
                  )}
                </div>
                <div className="flex gap-2">
                  <Button variant="outline" className="min-h-[44px]" onClick={() => setShareDialogOpen(false)}>
                    Close
                  </Button>
                  <Button
                    className="min-h-[44px]"
                    onClick={handleCreateShare}
                    disabled={shareLoading || (shareType === 'user' && selectedUserIds.length === 0)}
                  >
                    {shareLoading && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
                    {shareType === 'link' ? 'Create link' : 'Share'}
                  </Button>
                </div>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          {/* Viewing executed report results */}
          {viewingSavedReport && executedReportData ? (
            <div className="space-y-4">
              <div className="flex items-center gap-4">
                <Button variant="outline" className="min-h-[44px]" onClick={backToSavedReports}>
                  <ArrowLeft className="h-4 w-4 mr-2" aria-hidden="true" />
                  Back to saved reports
                </Button>
                <h3 className="text-lg font-semibold">{executedReportData.report_name}</h3>
                {executedReportData.is_aggregation && (
                  <Badge variant="secondary">Summary report</Badge>
                )}
              </div>
              
              <Card>
                <CardHeader>
                  <CardTitle>{executedReportData.report_name}</CardTitle>
                  <CardDescription>
                    {executedReportData.description || 'No description'}
                    <span className="ml-4 text-xs">
                      Run {new Date(executedReportData.executed_at).toLocaleString()}
                    </span>
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="mb-4 flex items-center justify-between">
                    <p className="text-sm text-muted-foreground">
                      {executedReportData.total_records} records
                    </p>
                    <Button
                      variant="outline"
                      className="min-h-[44px]"
                      onClick={() => {
                        // Export current results
                        if (!executedReportData.results?.length) return;
                        const headers = Object.keys(executedReportData.results[0]);
                        const csvRows = [
                          headers.join(','),
                          ...executedReportData.results.map((row: any) =>
                            headers.map(h => csvCell(row[h])).join(',')
                          )
                        ];
                        const blob = new Blob([csvRows.join('\n')], { type: 'text/csv' });
                        const url = window.URL.createObjectURL(blob);
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = `${executedReportData.report_name}_${new Date().toISOString().split('T')[0]}.csv`;
                        a.click();
                        window.URL.revokeObjectURL(url);
                        toast({ title: "Export ready", description: "The CSV was saved to your downloads." });
                      }}
                    >
                      <Download className="h-4 w-4 mr-2" />
                      Export CSV
                    </Button>
                  </div>
                  <div className="relative overflow-x-auto">
                    <table className="w-full border-collapse border border-border">
                      <thead>
                        <tr className="bg-muted/50">
                          {(executedReportData.results || []).length > 0 && Object.keys(executedReportData.results[0]).map((key) => (
                            <th key={key} className="border border-border px-4 py-2 text-left font-medium">
                              {key.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {(executedReportData.results || []).slice(0, 100).map((row: any, index: number) => (
                          <tr key={index} className="hover:bg-muted/50">
                            {Object.values(row).map((value: any, cellIndex) => (
                              <td key={cellIndex} className="border border-border px-4 py-2">
                                {typeof value === 'string' && value.includes('T') && value.includes('Z')
                                  ? new Date(value).toLocaleString()
                                  : typeof value === 'number' && !Number.isInteger(value)
                                  ? value.toFixed(2)
                                  : String(value ?? '')}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {(executedReportData.results || []).length > 100 && (
                    <p className="text-sm text-muted-foreground mt-4">
                      Showing first 100 of {executedReportData.total_records} records
                    </p>
                  )}
                </CardContent>
              </Card>
            </div>
          ) : (
            <>
              {/* Search, Filter, Sort Controls */}
              <div className="flex flex-col md:flex-row gap-4 items-start md:items-center justify-between">
                <div className="flex flex-wrap gap-2 items-center">
                  <div className="relative">
                    <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <Input
                      aria-label="Search reports"
                      placeholder="Search reports"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      className="min-h-[44px] pl-10 w-64"
                    />
                  </div>
                  <Select value={reportTypeFilter} onValueChange={setReportTypeFilter}>
                    <SelectTrigger aria-label="Filter by type" className="min-h-[44px] w-40">
                      <SelectValue placeholder="All types" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All types</SelectItem>
                      <SelectItem value="custom">Custom</SelectItem>
                      <SelectItem value="aggregation">Summary</SelectItem>
                    </SelectContent>
                  </Select>
                  <Select value={sortBy} onValueChange={setSortBy}>
                    <SelectTrigger aria-label="Sort by" className="min-h-[44px] w-40">
                      <SelectValue placeholder="Sort by" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="updated_at">Last updated</SelectItem>
                      <SelectItem value="created_at">Date created</SelectItem>
                      <SelectItem value="name">Name</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex gap-2">
                  <Button variant="outline" className="min-h-[44px]" onClick={loadSavedReports}>
                    <RefreshCw className="h-4 w-4 mr-2" aria-hidden="true" />
                    Refresh
                  </Button>
                  <Button className="min-h-[44px]" onClick={() => setCreateDialogOpen(true)}>
                        <Plus className="h-4 w-4 mr-2" />
                        New Report
                      </Button>
                </div>
              </div>

              {/* Reports Grid */}
              {customReportLoading ? (
                <div className="flex items-center justify-center h-64">
                  <Loader2 className="h-8 w-8 animate-spin text-primary" aria-hidden="true" />
                  <span role="status" className="ml-2 text-sm text-muted-foreground">Loading reports…</span>
                </div>
              ) : (savedReports && savedReports.length > 0) ? (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                  {savedReports.map((report) => (
                    <Card key={report.id} className="group hover:shadow-md transition-shadow">
                      <CardHeader className="pb-3">
                        <div className="flex items-start justify-between">
                          <div className="flex-1 min-w-0">
                            <CardTitle className="text-base truncate flex items-center gap-2">
                              {report.name || 'Untitled report'}
                              {report.is_public ? (
                                <Globe className="h-4 w-4 text-muted-foreground" aria-label="Shared" />
                              ) : (
                                <Lock className="h-4 w-4 text-muted-foreground" aria-label="Private" />
                              )}
                            </CardTitle>
                            <CardDescription className="line-clamp-2 mt-1">
                              {report.description || 'No description'}
                            </CardDescription>
                          </div>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="ghost" size="icon" className="h-11 w-11 shrink-0" aria-label={`Actions for ${report.name || 'report'}`}>
                                <MoreVertical className="h-4 w-4" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem onClick={() => openEditDialog(report)}>
                                <Edit className="h-4 w-4 mr-2" />
                                Edit
                              </DropdownMenuItem>
                              <DropdownMenuItem onClick={() => handleDuplicateReport(report.id)}>
                                <Copy className="h-4 w-4 mr-2" />
                                Duplicate
                              </DropdownMenuItem>
                              <DropdownMenuItem onClick={() => handleShareReport(report.id, report.is_public)}>
                                <Share2 className="h-4 w-4 mr-2" />
                                Share…
                              </DropdownMenuItem>
                              <DropdownMenuItem onClick={() => handleExportReport(report)}>
                                <Download className="h-4 w-4 mr-2" />
                                Export CSV
                              </DropdownMenuItem>
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                className="text-destructive focus:text-destructive"
                                onSelect={() => requestDeleteReport(report)}
                              >
                                <Trash2 className="h-4 w-4 mr-2" />
                                Delete
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </CardHeader>
                      <CardContent>
                        <div className="space-y-2 text-sm text-muted-foreground mb-4">
                          <div className="flex items-center justify-between">
                            <span>Created</span>
                            <span>{report.created_at ? new Date(report.created_at).toLocaleDateString() : 'Unknown'}</span>
                          </div>
                          <div className="flex items-center justify-between">
                            <span>Updated</span>
                            <span>{report.updated_at ? new Date(report.updated_at).toLocaleDateString() : 'Unknown'}</span>
                          </div>
                          <div className="flex items-center justify-between">
                            <span>Type</span>
                            <Badge variant="outline" className="text-xs">
                              {report.configuration?.aggregations?.length ? 'Summary' : 'Custom'}
                            </Badge>
                          </div>
                          {report.configuration?.columns?.length > 0 && (
                            <div className="flex items-center justify-between">
                              <span>Columns</span>
                              <span>{report.configuration.columns.length}</span>
                            </div>
                          )}
                        </div>
                        <Button
                          className="w-full min-h-[44px]"
                          onClick={() => executeAndViewReport(report)}
                          disabled={customReportLoading}
                        >
                          {customReportLoading ? (
                            <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                          ) : (
                            <Eye className="h-4 w-4 mr-2" />
                          )}
                          Run report
                        </Button>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              ) : (
                <Card>
                  <CardContent className="pt-6">
                    <div className="text-center py-8">
                      <FileText className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
                      <h3 className="text-lg font-medium mb-2">
                        {searchQuery ? 'No matching reports' : 'No saved reports yet'}
                      </h3>
                      <p className="text-muted-foreground mb-4">
                        {searchQuery 
                          ? 'Try a different search or filter.'
                          : 'Create a report to run it again whenever you need it.'}
                      </p>
                      {!searchQuery && (
                        <Button className="min-h-[44px]" onClick={() => setCreateDialogOpen(true)}>
                              <Plus className="h-4 w-4 mr-2" />
                              Create a report
                            </Button>
                      )}
                    </div>
                  </CardContent>
                </Card>
              )}
            </>
          )}
        </TabsContent>

        <TabsContent value="generate" className="space-y-6">
          <ReportGenerator />
        </TabsContent>
      </Tabs>

      <Dialog open={createDialogOpen} onOpenChange={setCreateDialogOpen}>
        <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto p-4">
          <DialogHeader>
            <DialogTitle>New report</DialogTitle>
            <DialogDescription>
              Choose the columns, filters and grouping, then save the report to run it later.
            </DialogDescription>
          </DialogHeader>
          <CustomReportBuilder
            onReportCreated={(report) => {
              setCreateDialogOpen(false);
              setActiveTab('saved');
              loadSavedReports();
              toast({
                title: 'Report created',
                description: `"${report.name}" was saved.`
              });
            }}
            onClose={() => setCreateDialogOpen(false)}
          />
        </DialogContent>
      </Dialog>
      {confirmDialog}
    </div>
  );
}

// Main Reports component wrapped with error boundary
export default function Reports() {
  return (
    <ReportsErrorBoundary>
      <ReportsContent />
    </ReportsErrorBoundary>
  );
}
