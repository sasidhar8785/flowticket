import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { cmdbService } from "@/services/CMDBService";
import { 
  Database, 
  Server, 
  Cloud, 
  Network, 
  RefreshCw,
  AlertTriangle,
  CheckCircle,
  Clock,
  Plus
} from 'lucide-react';

interface DashboardStats {
  totalCIs: number;
  cisByType: { [key: string]: number };
  cisByEnvironment: { [key: string]: number };
  lastSync: string;
  syncHealth: number;
}

export const CMDBDashboard: React.FC = () => {
  const { toast } = useToast();
  const { user } = useAuth();
  const [dashboardStats, setDashboardStats] = useState<DashboardStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cloud, setCloud] = useState<{ connections: number; lastRun: string | null; running: boolean } | null>(null);

  useEffect(() => {
    // Only load stats if user is available
    if (user) {
      loadDashboardStats();
      loadCloudStatus();
    }
  }, [user]);

  const loadCloudStatus = async () => {
    try {
      const [providerRes, status] = await Promise.all([cmdbService.getCloudProviders(), cmdbService.getDiscoveryStatus()]);
      const providers = providerRes?.providers || providerRes?.data?.providers || [];
      setCloud({
        connections: providers.filter((p: { configured?: boolean }) => p.configured).length,
        lastRun: status?.lastRun || null,
        running: !!status?.isRunning,
      });
    } catch {
      setCloud(null); // the card is hidden when the status cannot be read
    }
  };

  const loadDashboardStats = async () => {
    try {
      setError(null);
      setLoading(true);
      
      if (!user) {
        setError("Authentication required - please log in");
        setLoading(false);
        return;
      }

      // Use the CMDBService which automatically handles authentication via apiClient
      const stats = await cmdbService.getStatistics();
      
      // Check if stats is undefined or null
      if (!stats) {
        throw new Error('API response is null or undefined');
      }
      
      // Transform API response to match our interface
      // Parse total_cis array to get the count
      const totalCIs = stats.total_cis && stats.total_cis.length > 0 
        ? parseInt(stats.total_cis[0].count) || 0 
        : 0;
      
      // Transform by_type array to object
      const cisByType: Record<string, number> = {};
      if (stats.by_type && Array.isArray(stats.by_type)) {
        stats.by_type.forEach((item: any) => {
          if (item.type && item.count) {
            cisByType[item.type] = parseInt(item.count) || 0;
          }
        });
      }
      
      // Transform by_environment array to object
      const cisByEnvironment: Record<string, number> = {};
      if (stats.by_environment && Array.isArray(stats.by_environment)) {
        stats.by_environment.forEach((item: any) => {
          if (item.environment && item.count) {
            cisByEnvironment[item.environment] = parseInt(item.count) || 0;
          }
        });
      }
      
      setDashboardStats({
        totalCIs,
        cisByType,
        cisByEnvironment,
        lastSync: '',
        syncHealth: 0
      });
      
    } catch (error) {
      console.error('Error loading dashboard stats:', error);
      setError("Failed to load CMDB statistics");
      toast({
        title: "Couldn't load CMDB statistics",
        description: "Something went wrong. Try again.",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="space-y-6">
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
          {[1, 2, 3, 4].map((i) => (
            <Card key={i}>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                <div className="h-4 w-24 bg-gray-200 rounded animate-pulse" />
                <div className="h-4 w-4 bg-gray-200 rounded animate-pulse" />
              </CardHeader>
              <CardContent>
                <div className="h-8 w-16 bg-gray-200 rounded animate-pulse" />
              </CardContent>
            </Card>
          ))}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center space-x-2">
              <AlertTriangle className="h-5 w-5 text-red-500" />
              <span>Could not load the overview</span>
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-muted-foreground mb-4">{error}</p>
            <Button onClick={loadDashboardStats} className="flex items-center space-x-2">
              <RefreshCw className="h-4 w-4" />
              <span>Retry</span>
            </Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  if (!dashboardStats) {
    return (
      <div className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle>No data yet</CardTitle>
          </CardHeader>
          <CardContent>
            <p>No CMDB data found. Start by adding configuration items.</p>
          </CardContent>
        </Card>
      </div>
    );
  }

  // Enterprise-grade empty state handling
  const hasData = dashboardStats.totalCIs > 0;
  const displayStats = dashboardStats;

  return (
    <div className="space-y-6">
      {cloud && (
        <Card>
          <CardContent className="flex flex-wrap items-center justify-between gap-4 py-4">
            <div className="flex items-center gap-3">
              <div className="rounded-full bg-muted p-2"><Cloud className="h-5 w-5 text-muted-foreground" aria-hidden="true" /></div>
              <div>
                <p className="text-sm font-medium">
                  {cloud.connections === 0 ? 'Import assets from the cloud' : cloud.running ? 'Cloud sync is running' : `${cloud.connections} cloud ${cloud.connections === 1 ? 'account' : 'accounts'} connected`}
                </p>
                <p className="text-sm text-muted-foreground">
                  {cloud.connections === 0
                    ? 'Connect Azure, AWS or Google Cloud to discover virtual machines, databases and storage automatically.'
                    : `Last sync attempt: ${cloud.lastRun ? new Date(cloud.lastRun).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'never'}`}
                </p>
              </div>
            </div>
            <Button variant={cloud.connections === 0 ? 'default' : 'outline'} className="min-h-[44px]" onClick={() => window.location.assign('/cmdb?tab=cloud-sync')}>
              {cloud.connections === 0 ? 'Connect a cloud account' : 'Open cloud sync'}
            </Button>
          </CardContent>
        </Card>
      )}
      {!hasData ? (
        // Enterprise Empty State
        <div className="flex flex-col items-center justify-center py-24 text-center">
          <div className="rounded-full bg-muted/50 p-6 mb-6">
            <Database className="h-12 w-12 text-muted-foreground" />
          </div>
          <h3 className="text-lg font-semibold text-foreground mb-2">
            No configuration items yet
          </h3>
          <p className="text-sm text-muted-foreground mb-6 max-w-md">
            Add your first configuration item to start building your inventory.
          </p>
          <div className="flex gap-4">
            <Button 
              onClick={() => window.location.assign('/cmdb?tab=configuration-items')}
              className="flex items-center gap-2 h-11"
            >
              <Plus className="h-4 w-4" />
              Add configuration item
            </Button>
          </div>
        </div>
      ) : (
        <>
          {/* Overview Cards */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Configuration items</CardTitle>
            <Database className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold">{displayStats.totalCIs.toLocaleString()}</div>
            <p className="text-xs text-muted-foreground">Across all environments</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Types</CardTitle>
            <Server className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold">{Object.keys(displayStats.cisByType).length}</div>
            <p className="text-xs text-muted-foreground">Kinds of configuration items</p>
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-sm font-medium">Environments</CardTitle>
            <Network className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-2xl font-semibold">{Object.keys(displayStats.cisByEnvironment).length}</div>
            <p className="text-xs text-muted-foreground">Production, staging and more</p>
          </CardContent>
        </Card>
      </div>

      {/* CI Types Distribution */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Configuration items by type</CardTitle>
            <CardDescription>
              Distribution of CIs across different types
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              {Object.entries(displayStats.cisByType).map(([type, count]) => (
                <div key={type} className="flex items-center justify-between">
                  <div className="flex items-center space-x-2">
                    <Server className="h-4 w-4 text-muted-foreground" />
                    <span className="capitalize">{type.replace('_', ' ')}</span>
                  </div>
                  <div className="flex items-center space-x-2">
                    <span className="font-medium">{count}</span>
                    <Progress 
                      value={(count / displayStats.totalCIs) * 100} 
                      className="w-16"
                    />
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Environment distribution</CardTitle>
            <CardDescription>
              CIs distributed across environments
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              {Object.entries(displayStats.cisByEnvironment).map(([env, count]) => (
                <div key={env} className="flex items-center justify-between">
                  <div className="flex items-center space-x-2">
                    <Network className="h-4 w-4 text-muted-foreground" />
                    <span className="capitalize">{env}</span>
                  </div>
                  <div className="flex items-center space-x-2">
                    <span className="font-medium">{count}</span>
                    <Progress 
                      value={(count / displayStats.totalCIs) * 100} 
                      className="w-16"
                    />
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      </div>
        </>
      )}
    </div>
  );
};
