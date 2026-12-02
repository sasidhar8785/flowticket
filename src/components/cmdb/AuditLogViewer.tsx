import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { cmdbService, AuditLogEntry } from "@/services/CMDBService";
import { 
  History, 
  Search, 
  Eye,
  RefreshCw,
  User,
  FileText
} from 'lucide-react';

export const AuditLogViewer: React.FC = () => {
  const { toast } = useToast();
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  
    // Monitor state changes
  useEffect(() => {
    // Silent monitoring for production
  }, [auditLogs]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [actionFilter, setActionFilter] = useState('all');
  const [entityTypeFilter, setEntityTypeFilter] = useState('all');
  const [pagination, setPagination] = useState({
    page: 1,
    limit: 20,
    total: 0,
    pages: 0
  });
  const [dateRange, setDateRange] = useState({
    start_date: '',
    end_date: ''
  });

  useEffect(() => {
    loadAuditLogs();
  }, []);

  // Also load on filter changes
  useEffect(() => {
    if (searchTerm || actionFilter !== 'all' || entityTypeFilter !== 'all') {
      loadAuditLogs();
    }
  }, [searchTerm, actionFilter, entityTypeFilter]);

  const loadAuditLogs = async () => {
    try {
      setLoading(true);
      
      const params: any = {
        page: pagination.page,
        limit: pagination.limit
      };
      
      // Apply filters if they're not 'all'
      if (actionFilter !== 'all') params.action = actionFilter;
      if (entityTypeFilter !== 'all') params.entity_type = entityTypeFilter;
      if (searchTerm) params.search = searchTerm;
      if (dateRange.start_date) params.start_date = dateRange.start_date;
      if (dateRange.end_date) params.end_date = dateRange.end_date;
      
      const response = await cmdbService.getAuditLogs(params);
      
      // Your API returns: { success: true, data: { audit_logs: [...] } }
      if (response && response.data && response.data.audit_logs) {
        setAuditLogs(response.data.audit_logs);
        setPagination(prev => ({
          ...prev,
          total: response.data.pagination?.total || response.data.audit_logs.length,
          pages: response.data.pagination?.pages || 1
        }));
        setLoading(false); // Success - stop loading
      } else {
        // Invalid response structure
        console.warn('Unexpected API response structure:', response);
        setAuditLogs([]);
        setLoading(false);
      }
      
    } catch (error) {
      console.error('Failed to load audit logs:', error);
      toast({
        title: "Error", 
        description: "Failed to load audit logs",
        variant: "destructive",
      });
      // Set empty array on error so UI doesn't stay in loading state
      setAuditLogs([]);
    } finally {
      setLoading(false);
    }
  };

  const handleSearch = () => {
    setPagination(prev => ({ ...prev, page: 1 }));
    loadAuditLogs();
  };

  const getActionBadgeVariant = (action: string): "default" | "secondary" | "destructive" | "outline" => {
    switch (action) {
      case 'create': return 'default';
      case 'update': return 'secondary'; 
      case 'delete': return 'destructive';
      default: return 'outline';
    }
  };

  const formatTimestamp = (timestamp: string) => {
    return new Date(timestamp).toLocaleString();
  };

  const formatChanges = (changes: Record<string, { old: any; new: any }> | undefined) => {
    if (!changes) return 'No details available';
    
    return Object.entries(changes).map(([key, value]: [string, { old: any; new: any }]) => (
      <div key={key} className="mb-2">
        <span className="font-medium">{key}:</span>
        <div className="ml-4 text-sm text-muted-foreground">
          <div className="flex space-x-4">
            <div>
              <span className="text-red-500">Old:</span> {value.old ? JSON.stringify(value.old) : 'null'}
            </div>
            <div>
              <span className="text-green-500">New:</span> {value.new ? JSON.stringify(value.new) : 'null'}
            </div>
          </div>
        </div>
      </div>
    ));
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center space-x-2">
              <History className="h-5 w-5" />
              <span>Audit Log</span>
            </CardTitle>
            <CardDescription>Loading audit trail...</CardDescription>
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
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center space-x-2">
            <History className="h-5 w-5" />
            <span>Audit Log</span>
          </CardTitle>
          <CardDescription>
            Track all changes and activities in your CMDB system
          </CardDescription>
        </CardHeader>
        
        <CardContent className="space-y-6">
          <div className="flex flex-wrap gap-2">
            <Button 
              variant="outline" 
              size="sm"
              onClick={() => {
                loadAuditLogs();
              }}
            >
              <RefreshCw className="h-4 w-4 mr-2" />
              Refresh
            </Button>
          </div>
          
          {/* Filters */}
          <div className="flex flex-col md:flex-row gap-4">
            <div className="flex-1">
              <Label htmlFor="search">Search</Label>
              <div className="flex space-x-2 mt-1">
                <Input
                  id="search"
                  placeholder="Search by entity name, user, or action..."
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                />
                <Button onClick={handleSearch} size="sm">
                  <Search className="h-4 w-4" />
                </Button>
              </div>
            </div>
            
            <div className="flex flex-wrap gap-4">
              <div>
                <Label>Action</Label>
                <Select value={actionFilter} onValueChange={setActionFilter}>
                  <SelectTrigger className="w-32">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Actions</SelectItem>
                    <SelectItem value="create">Create</SelectItem>
                    <SelectItem value="update">Update</SelectItem>
                    <SelectItem value="delete">Delete</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              
              <div>
                <Label>Entity Type</Label>
                <Select value={entityTypeFilter} onValueChange={setEntityTypeFilter}>
                  <SelectTrigger className="w-32">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All Types</SelectItem>
                    <SelectItem value="asset">Assets</SelectItem>
                    <SelectItem value="relationship">Relationships</SelectItem>
                    <SelectItem value="settings">Settings</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>

          {/* Date Range */}
          <div className="flex flex-wrap gap-4">
            <div>
              <Label htmlFor="start-date">Start Date</Label>
              <Input
                id="start-date"
                type="date"
                value={dateRange.start_date}
                onChange={(e) => setDateRange(prev => ({ ...prev, start_date: e.target.value }))}
              />
            </div>
            <div>
              <Label htmlFor="end-date">End Date</Label>
              <Input
                id="end-date"
                type="date"
                value={dateRange.end_date}
                onChange={(e) => setDateRange(prev => ({ ...prev, end_date: e.target.value }))}
              />
            </div>
          </div>

          {/* Audit Log Table */}
          <div className="border rounded-lg">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Timestamp</TableHead>
                  <TableHead>Action</TableHead>
                  <TableHead>Entity</TableHead>
                  <TableHead>User</TableHead>
                  <TableHead>Details</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {auditLogs.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center py-8">
                      <FileText className="h-8 w-8 mx-auto text-muted-foreground mb-2" />
                      <p className="text-muted-foreground">No audit logs found</p>
                    </TableCell>
                  </TableRow>
                ) : (
                  auditLogs.map((log, index) => (
                    <TableRow key={log.id || index}>
                      <TableCell className="font-mono text-sm">
                        {formatTimestamp(log.timestamp)}
                      </TableCell>
                      <TableCell>
                        <Badge variant={getActionBadgeVariant(log.action)}>
                          {log.action}
                        </Badge>
                      </TableCell>
                      <TableCell>
                        <div>
                          <div className="font-medium">{log.entity_name || 'Unknown'}</div>
                          <div className="text-sm text-muted-foreground">{log.entity_type}</div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <div className="flex items-center space-x-2">
                          <User className="h-4 w-4 text-muted-foreground" />
                          <span className="text-sm">{log.user_name || 'System'}</span>
                        </div>
                      </TableCell>
                      <TableCell>
                        <Dialog>
                          <DialogTrigger asChild>
                            <Button variant="outline" size="sm">
                              <Eye className="h-4 w-4" />
                            </Button>
                          </DialogTrigger>
                          <DialogContent className="max-w-2xl">
                            <DialogHeader>
                              <DialogTitle>Audit Log Details</DialogTitle>
                              <DialogDescription>
                                {log.action} on {log.entity_type} at {formatTimestamp(log.timestamp)}
                              </DialogDescription>
                            </DialogHeader>
                            <div className="space-y-4">
                              <div>
                                <h4 className="font-medium mb-2">Entity Information</h4>
                                <div className="bg-muted/50 p-3 rounded">
                                  <p><strong>Name:</strong> {log.entity_name}</p>
                                  <p><strong>Type:</strong> {log.entity_type}</p>
                                  <p><strong>ID:</strong> {log.entity_id}</p>
                                </div>
                              </div>
                              <div>
                                <h4 className="font-medium mb-2">User Information</h4>
                                <div className="bg-muted/50 p-3 rounded">
                                  <p><strong>User:</strong> {log.user_name || 'System'}</p>
                                  <p><strong>IP Address:</strong> {log.ip_address || 'N/A'}</p>
                                  <p><strong>User Agent:</strong> {log.user_agent || 'N/A'}</p>
                                </div>
                              </div>
                              {log.changes && (
                                <div>
                                  <h4 className="font-medium mb-2">Changes</h4>
                                  <div className="bg-muted/50 p-3 rounded max-h-64 overflow-y-auto">
                                    {formatChanges(log.changes)}
                                  </div>
                                </div>
                              )}
                            </div>
                          </DialogContent>
                        </Dialog>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>

          {/* Pagination */}
          {pagination.pages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="text-sm text-muted-foreground">
                Showing {(pagination.page - 1) * pagination.limit + 1} to {Math.min(pagination.page * pagination.limit, pagination.total)} of {pagination.total} entries
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pagination.page === 1}
                  onClick={() => setPagination(prev => ({ ...prev, page: prev.page - 1 }))}
                >
                  Previous
                </Button>
                <Button
                  variant="outline" 
                  size="sm"
                  disabled={pagination.page === pagination.pages}
                  onClick={() => setPagination(prev => ({ ...prev, page: prev.page + 1 }))}
                >
                  Next
                </Button>
              </div>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
};

export default AuditLogViewer;
