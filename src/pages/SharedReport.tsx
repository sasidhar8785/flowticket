import React, { useState, useEffect } from 'react';
import { Link, useParams } from 'react-router';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { 
  Loader2, Download, AlertCircle, Clock, FileText, 
  BarChart3, Table as TableIcon, RefreshCw, Share2
} from 'lucide-react';
import { 
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, 
  PieChart, Pie, Cell 
} from 'recharts';
import { customReportBuilderService } from '@/services/customReportBuilderService';
import { toast } from '@/components/common/appToast';

const COLORS = ['#3b82f6', '#14b8a6', '#f59e0b', '#f97316', '#8b5cf6', '#22c55e'];
const TOOLTIP_STYLE = {
  backgroundColor: 'hsl(var(--card))',
  border: '1px solid hsl(var(--border))',
  borderRadius: 8,
  color: 'hsl(var(--card-foreground))',
};

export default function SharedReport() {
  const { accessToken } = useParams<{ accessToken: string }>();
  const [loading, setLoading] = useState(true);
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reportMeta, setReportMeta] = useState<any>(null);
  const [reportData, setReportData] = useState<any>(null);

  // Load report metadata
  useEffect(() => {
    const loadReport = async () => {
      if (!accessToken) {
        setError('This link is missing its access token.');
        setLoading(false);
        return;
      }

      try {
        const meta = await customReportBuilderService.getSharedReport(accessToken);
        setReportMeta(meta);
        
        // Auto-execute the report
        setExecuting(true);
        const data = await customReportBuilderService.executeSharedReport(accessToken);
        setReportData(data);
      } catch (err: any) {
        console.error('Error loading shared report:', err);
        if (err.message?.includes('404')) {
          setError('This shared report link is invalid or has been removed.');
        } else if (err.message?.includes('410')) {
          setError('This shared report link has expired.');
        } else {
          setError("We couldn't load this report. Check the link and try again.");
        }
      } finally {
        setLoading(false);
        setExecuting(false);
      }
    };

    loadReport();
  }, [accessToken]);

  // Refresh report data
  const handleRefresh = async () => {
    if (!accessToken) return;
    
    setExecuting(true);
    try {
      const data = await customReportBuilderService.executeSharedReport(accessToken);
      setReportData(data);
    } catch (err) {
      console.error('Error refreshing report:', err);
      toast.error("Couldn't refresh the report", 'Try again in a moment.');
    } finally {
      setExecuting(false);
    }
  };

  // Export to CSV
  const handleExport = () => {
    if (!reportData?.results?.length) return;
    
    const headers = Object.keys(reportData.results[0]);
    const csvRows = [
      headers.join(','),
      ...reportData.results.map((row: any) =>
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
    
    const blob = new Blob([csvRows.join('\n')], { type: 'text/csv' });
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${reportData.report_name?.replace(/\s+/g, '_') || 'report'}_${new Date().toISOString().split('T')[0]}.csv`;
    a.click();
    window.URL.revokeObjectURL(url);
    toast.success('Export ready', 'The CSV was saved to your downloads.');
  };

  // Loading state
  if (loading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center" role="status">
        <div className="text-center">
          <Loader2 className="h-10 w-10 animate-spin text-primary mx-auto mb-4" aria-hidden="true" />
          <h2 className="text-xl font-semibold">Loading report</h2>
          <p className="text-muted-foreground">This only takes a moment.</p>
        </div>
      </div>
    );
  }

  // Error state
  if (error) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center p-4">
        <Card className="w-full max-w-md">
          <CardContent className="pt-6">
            <div className="text-center">
              <AlertCircle className="h-12 w-12 text-destructive mx-auto mb-4" aria-hidden="true" />
              <h2 className="text-xl font-semibold mb-2">This report can't be opened</h2>
              <p className="text-muted-foreground mb-4">{error}</p>
              <Button asChild variant="outline" className="min-h-[44px]">
                <Link to="/">Go to home</Link>
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      {/* Header */}
      <div className="bg-card border-b">
        <div className="container mx-auto px-4 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <Share2 className="h-6 w-6 text-primary" aria-hidden="true" />
              <div>
                <h1 className="text-xl font-semibold">{reportMeta?.name || 'Shared report'}</h1>
                {reportMeta?.description && (
                  <p className="text-sm text-muted-foreground">{reportMeta.description}</p>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2">
              {reportMeta?.expires_at && (
                <Badge variant="outline" className="text-amber-700 dark:text-amber-400">
                  <Clock className="h-3 w-3 mr-1" aria-hidden="true" />
                  Expires {new Date(reportMeta.expires_at).toLocaleDateString()}
                </Badge>
              )}
              <Badge variant="secondary">View only</Badge>
            </div>
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="container mx-auto px-4 py-6">
        {/* Actions Bar */}
        <div className="flex flex-wrap justify-between items-center gap-3 mb-6">
          <div className="flex flex-wrap items-center gap-4">
            {reportData?.is_aggregation ? (
              <Badge variant="secondary">
                <BarChart3 className="h-3 w-3 mr-1" />
                Summary report
              </Badge>
            ) : (
              <Badge variant="secondary">
                <TableIcon className="h-3 w-3 mr-1" />
                Data report
              </Badge>
            )}
            <span className="text-sm text-muted-foreground">
              {(reportData?.total_records ?? reportData?.results?.length ?? 0).toLocaleString()} records
            </span>
            {reportData?.executed_at && (
              <span className="text-sm text-muted-foreground">
                Last run {new Date(reportData.executed_at).toLocaleString()}
              </span>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" className="min-h-[44px]" onClick={handleRefresh} disabled={executing}>
              <RefreshCw className={`h-4 w-4 mr-2 ${executing ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
            <Button className="min-h-[44px]" onClick={handleExport} disabled={!reportData?.results?.length}>
              <Download className="h-4 w-4 mr-2" />
              Export CSV
            </Button>
          </div>
        </div>

        {/* Report Content */}
        {executing ? (
          <Card>
            <CardContent className="py-12">
              <div className="text-center">
                <Loader2 className="h-8 w-8 animate-spin mx-auto mb-4" aria-hidden="true" />
                <p role="status">Running report…</p>
              </div>
            </CardContent>
          </Card>
        ) : reportData?.results?.length > 0 ? (
          <>
            {/* Chart for Summary reports */}
            {reportData.is_aggregation && reportData.results.length <= 20 && (
              <Card className="mb-6">
                <CardHeader>
                  <CardTitle>Chart</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                    <ResponsiveContainer width="100%" height={300}>
                      <BarChart data={reportData.results}>
                        <CartesianGrid strokeDasharray="3 3" />
                        <XAxis dataKey={Object.keys(reportData.results[0])[0]} />
                        <YAxis />
                        <Tooltip contentStyle={TOOLTIP_STYLE} />
                        <Legend />
                        <Bar 
                          dataKey={Object.keys(reportData.results[0]).find(k => k.includes('count') || k.includes('sum') || k.includes('avg')) || Object.keys(reportData.results[0])[1]} 
                          fill="hsl(var(--primary))" 
                        />
                      </BarChart>
                    </ResponsiveContainer>
                    <ResponsiveContainer width="100%" height={300}>
                      <PieChart>
                        <Pie
                          data={reportData.results}
                          cx="50%"
                          cy="50%"
                          labelLine={false}
                          label={({ name, percent }) => `${name}: ${(percent * 100).toFixed(0)}%`}
                          outerRadius={100}
                          fill="#8884d8"
                          dataKey={Object.keys(reportData.results[0]).find(k => k.includes('count') || k.includes('sum')) || Object.keys(reportData.results[0])[1]}
                          nameKey={Object.keys(reportData.results[0])[0]}
                        >
                          {reportData.results.map((entry: any, index: number) => (
                            <Cell key={`cell-${index}`} fill={COLORS[index % COLORS.length]} />
                          ))}
                        </Pie>
                        <Tooltip contentStyle={TOOLTIP_STYLE} />
                      </PieChart>
                    </ResponsiveContainer>
                  </div>
                </CardContent>
              </Card>
            )}

            {/* Data Table */}
            <Card>
              <CardHeader>
                <CardTitle>Results</CardTitle>
                <CardDescription>
                  Showing {Math.min(reportData.results.length, 100)} of {(reportData.total_records ?? reportData.results.length).toLocaleString()} records
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="relative overflow-x-auto">
                  <table className="w-full border-collapse border border-border">
                    <thead>
                      <tr className="bg-muted/50">
                        {Object.keys(reportData.results[0]).map((key) => (
                          <th key={key} className="border border-border px-4 py-3 text-left font-medium text-sm">
                            {key.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {reportData.results.slice(0, 100).map((row: any, index: number) => (
                        <tr key={index} className="hover:bg-muted/50">
                          {Object.values(row).map((value: any, cellIndex) => (
                            <td key={cellIndex} className="border border-border px-4 py-2 text-sm">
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
              </CardContent>
            </Card>
          </>
        ) : (
          <Card>
            <CardContent className="py-12">
              <div className="text-center">
                <FileText className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
                <h3 className="text-lg font-medium mb-2">No results</h3>
                <p className="text-muted-foreground">
                  This report returned no rows. Its filters may exclude everything, or the data doesn't exist yet.
                </p>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Footer */}
        <div className="mt-8 text-center text-sm text-muted-foreground">
          <p>This is a read-only shared report. Sign in to create or edit reports.</p>
        </div>
      </div>
    </div>
  );
}
