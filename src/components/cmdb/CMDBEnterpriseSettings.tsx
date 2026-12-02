import { useConfirm } from '@/components/common/ConfirmDialog';
import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Separator } from "@/components/ui/separator";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { useAuth } from "@/contexts/AuthContext";
import { cmdbService } from "@/services/CMDBService";
import { 
  Settings, 
  RefreshCw, 
  Save,
  Clock,
  Database,
  Bell,
  Shield,
  Archive,
  HardDrive,
  Network,
  AlertCircle,
  CheckCircle,
  Info,
  Server,
  Activity,
  Lock,
  Mail,
  Timer,
  Users,
  FileText,
  Download,
  Upload
} from 'lucide-react';

interface EnterpriseSettings {
  discovery_settings: {
    auto_discovery_enabled: boolean;
    discovery_interval_hours: number;
    discovery_timeout_minutes: number;
    max_concurrent_discoveries: number;
    retry_failed_discoveries: boolean;
    discovery_depth_limit: number;
    enable_incremental_discovery: boolean;
    discovery_priority_mode: 'performance' | 'accuracy' | 'balanced';
  };
  retention_settings: {
    asset_retention_days: number;
    audit_log_retention_days: number;
    auto_archive_enabled: boolean;
    archive_compression_enabled: boolean;
    deleted_asset_retention_days: number;
    relationship_history_retention_days: number;
  };
  notification_settings: {
    discovery_notifications: boolean;
    error_notifications: boolean;
    discovery_complete_email: boolean;
    asset_change_notifications: boolean;
    critical_error_sms: boolean;
    notification_batch_size: number;
    notification_throttle_minutes: number;
    webhook_notifications: boolean;
    webhook_url?: string;
  };
  backup_settings: {
    auto_backup_enabled: boolean;
    backup_frequency_hours: number;
    backup_retention_days: number;
    backup_compression: boolean;
    backup_encryption: boolean;
    remote_backup_enabled: boolean;
    backup_location: string;
    backup_verification: boolean;
  };
  performance_settings: {
    database_connection_pool_size: number;
    api_rate_limit_per_minute: number;
    cache_ttl_minutes: number;
    enable_query_optimization: boolean;
    parallel_processing_threads: number;
    memory_limit_mb: number;
    enable_performance_monitoring: boolean;
  };
  security_settings: {
    enable_audit_logging: boolean;
    require_change_approval: boolean;
    session_timeout_minutes: number;
    password_expiry_days: number;
    enable_2fa: boolean;
    ip_whitelist_enabled: boolean;
    allowed_ip_ranges: string[];
    encryption_at_rest: boolean;
    enable_data_masking: boolean;
  };
  integration_settings: {
    enable_rest_api: boolean;
    enable_graphql_api: boolean;
    api_key_expiry_days: number;
    webhook_timeout_seconds: number;
    external_auth_enabled: boolean;
    ldap_integration: boolean;
    sso_enabled: boolean;
    third_party_integrations: string[];
  };
  monitoring_settings: {
    enable_health_checks: boolean;
    health_check_interval_minutes: number;
    alert_threshold_cpu_percent: number;
    alert_threshold_memory_percent: number;
    alert_threshold_disk_percent: number;
    enable_prometheus_metrics: boolean;
    log_level: 'error' | 'warn' | 'info' | 'debug';
    metrics_retention_days: number;
  };
  updated_at?: string;
  version?: string;
}

export const CMDBEnterpriseSettings: React.FC = () => {
  const { confirm: confirmAction, confirmDialog } = useConfirm();
  const { toast } = useToast();
  const { user, tenantId } = useAuth();
  const [settings, setSettings] = useState<EnterpriseSettings>({
    discovery_settings: {
      auto_discovery_enabled: true,
      discovery_interval_hours: 6,
      discovery_timeout_minutes: 30,
      max_concurrent_discoveries: 3,
      retry_failed_discoveries: true,
      discovery_depth_limit: 5,
      enable_incremental_discovery: true,
      discovery_priority_mode: 'balanced'
    },
    retention_settings: {
      asset_retention_days: 365,
      audit_log_retention_days: 90,
      auto_archive_enabled: true,
      archive_compression_enabled: true,
      deleted_asset_retention_days: 30,
      relationship_history_retention_days: 180
    },
    notification_settings: {
      discovery_notifications: true,
      error_notifications: true,
      discovery_complete_email: false,
      asset_change_notifications: true,
      critical_error_sms: false,
      notification_batch_size: 50,
      notification_throttle_minutes: 5,
      webhook_notifications: false,
      webhook_url: ''
    },
    backup_settings: {
      auto_backup_enabled: true,
      backup_frequency_hours: 24,
      backup_retention_days: 30,
      backup_compression: true,
      backup_encryption: true,
      remote_backup_enabled: false,
      backup_location: '/var/backups/cmdb',
      backup_verification: true
    },
    performance_settings: {
      database_connection_pool_size: 20,
      api_rate_limit_per_minute: 1000,
      cache_ttl_minutes: 60,
      enable_query_optimization: true,
      parallel_processing_threads: 4,
      memory_limit_mb: 2048,
      enable_performance_monitoring: true
    },
    security_settings: {
      enable_audit_logging: true,
      require_change_approval: false,
      session_timeout_minutes: 480,
      password_expiry_days: 90,
      enable_2fa: false,
      ip_whitelist_enabled: false,
      allowed_ip_ranges: [],
      encryption_at_rest: true,
      enable_data_masking: false
    },
    integration_settings: {
      enable_rest_api: true,
      enable_graphql_api: false,
      api_key_expiry_days: 365,
      webhook_timeout_seconds: 30,
      external_auth_enabled: false,
      ldap_integration: false,
      sso_enabled: false,
      third_party_integrations: []
    },
    monitoring_settings: {
      enable_health_checks: true,
      health_check_interval_minutes: 5,
      alert_threshold_cpu_percent: 80,
      alert_threshold_memory_percent: 85,
      alert_threshold_disk_percent: 90,
      enable_prometheus_metrics: false,
      log_level: 'info',
      metrics_retention_days: 30
    }
  });
  
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [activeTab, setActiveTab] = useState('discovery');
  const [validationErrors, setValidationErrors] = useState<{[key: string]: string}>({});

  useEffect(() => {
    if (tenantId) {
      loadSettings();
    }
  }, [tenantId]);

  const loadSettings = async () => {
    try {
      setLoading(true);
      
      const response = await cmdbService.getSettings();
      
      if (response) {
        setSettings(prevSettings => ({
          ...prevSettings,
          ...response,
          version: response.version || '2.1.0-enterprise'
        }));
        
        toast({
          title: "Success",
          description: "Enterprise settings loaded successfully",
        });
      }
      
    } catch (error) {
      console.error('🏢 Failed to load enterprise CMDB settings:', error);
      toast({
        title: "Warning",
        description: "Failed to load settings, using enterprise defaults",
        variant: "destructive",
      });
    } finally {
      setLoading(false);
    }
  };

  const validateSettings = (): boolean => {
    const errors: {[key: string]: string} = {};
    
    // Validate discovery settings
    if ((settings.discovery_settings?.discovery_timeout_minutes || 30) < 5) {
      errors.discovery_timeout = "Discovery timeout must be at least 5 minutes";
    }
    if ((settings.discovery_settings?.max_concurrent_discoveries || 3) < 1) {
      errors.max_concurrent = "Must allow at least 1 concurrent discovery";
    }
    
    // Validate performance settings
    if ((settings.performance_settings?.database_connection_pool_size || 20) < 5) {
      errors.db_pool = "Database connection pool must be at least 5";
    }
    if ((settings.performance_settings?.memory_limit_mb || 2048) < 512) {
      errors.memory_limit = "Memory limit must be at least 512MB";
    }
    
    // Validate webhook URL if enabled
    if (settings.notification_settings?.webhook_notifications && !settings.notification_settings?.webhook_url) {
      errors.webhook_url = "Webhook URL is required when webhook notifications are enabled";
    }
    
    setValidationErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSaveSettings = async () => {
    if (!validateSettings()) {
      toast({
        title: "Validation Error",
        description: "Please fix the validation errors before saving",
        variant: "destructive",
      });
      return;
    }

    try {
      setSaving(true);
      
      await cmdbService.updateSettings(settings);
      
      toast({
        title: "Success",
        description: "Enterprise CMDB settings saved successfully",
      });
      
    } catch (error) {
      console.error('🏢 Failed to save enterprise CMDB settings:', error);
      toast({
        title: "Error",
        description: "Failed to save enterprise settings",
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  const updateSettings = (section: keyof EnterpriseSettings, key: string, value: any) => {
    setSettings(prev => ({
      ...prev,
      [section]: {
        ...(prev[section] as object || {}),
        [key]: value
      }
    }));
  };

  // Safe getters for settings with defaults
  const getSetting = (section: keyof EnterpriseSettings, key: string, defaultValue: any = undefined) => {
    return (settings[section] as any)?.[key] ?? defaultValue;
  };

  const exportSettings = () => {
    const dataStr = JSON.stringify(settings, null, 2);
    const dataBlob = new Blob([dataStr], {type: 'application/json'});
    const url = URL.createObjectURL(dataBlob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `cmdb-enterprise-settings-${new Date().toISOString().split('T')[0]}.json`;
    link.click();
  };

  const resetToDefaults = async () => {
    if (await confirmAction({ title: 'Reset settings to defaults?', description: 'Your unsaved changes will be lost.', confirmLabel: 'Reset' })) {
      loadSettings();
      toast({
        title: "Settings Reset",
        description: "All settings have been reset to enterprise defaults",
      });
    }
  };

  const tabs = [
    { id: 'discovery', label: 'Discovery', icon: RefreshCw },
    { id: 'retention', label: 'Retention', icon: Archive },
    { id: 'notifications', label: 'Notifications', icon: Bell },
    { id: 'backup', label: 'Backup', icon: HardDrive },
    { id: 'performance', label: 'Performance', icon: Activity },
    { id: 'security', label: 'Security', icon: Shield },
    { id: 'integrations', label: 'Integrations', icon: Network },
    { id: 'monitoring', label: 'Monitoring', icon: Activity }
  ];

  if (loading) {
    return (
      <div className="space-y-6">
        <Card>
          <CardContent className="flex items-center justify-center py-8">
            <RefreshCw className="h-6 w-6 animate-spin mr-2" />
            Loading enterprise settings...
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header with Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold flex items-center gap-2">
            <Settings className="h-6 w-6" />
            Enterprise CMDB Settings
          </h2>
          <div className="text-muted-foreground flex items-center gap-2 mt-1">
            <Badge variant="outline" className="text-xs">
              {settings.version || 'v2.1.0-enterprise'}
            </Badge>
            <span>Configure comprehensive CMDB enterprise features and integrations</span>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={exportSettings} variant="outline" size="sm">
            <Download className="h-4 w-4 mr-2" />
            Export
          </Button>
          <Button onClick={resetToDefaults} variant="outline" size="sm">
            <RefreshCw className="h-4 w-4 mr-2" />
            Reset
          </Button>
          <Button onClick={handleSaveSettings} disabled={saving}>
            {saving ? (
              <>
                <RefreshCw className="h-4 w-4 mr-2 animate-spin" />
                Saving...
              </>
            ) : (
              <>
                <Save className="h-4 w-4 mr-2" />
                Save Settings
              </>
            )}
          </Button>
        </div>
      </div>

      {/* Validation Errors */}
      {Object.keys(validationErrors).length > 0 && (
        <Card className="border-red-200 bg-red-50">
          <CardContent className="pt-6">
            <div className="flex items-center gap-2 text-red-800 mb-2">
              <AlertCircle className="h-4 w-4" />
              <span className="font-medium">Validation Errors</span>
            </div>
            <ul className="text-sm text-red-700 space-y-1">
              {Object.entries(validationErrors).map(([key, error]) => (
                <li key={key}>• {error}</li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {/* Tab Navigation */}
      <Card>
        <CardContent className="pt-6">
          <div className="flex flex-wrap gap-2">
            {tabs.map(tab => {
              const Icon = tab.icon;
              return (
                <Button
                  key={tab.id}
                  variant={activeTab === tab.id ? "default" : "outline"}
                  size="sm"
                  onClick={() => setActiveTab(tab.id)}
                  className="flex items-center gap-2"
                >
                  <Icon className="h-4 w-4" />
                  {tab.label}
                </Button>
              );
            })}
          </div>
        </CardContent>
      </Card>

      {/* Discovery Settings */}
      {activeTab === 'discovery' && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <RefreshCw className="h-5 w-5" />
              Discovery Settings
            </CardTitle>
            <CardDescription>
              Configure automatic discovery, synchronization, and performance settings
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <Label htmlFor="auto-discovery">Enable automatic discovery</Label>
                  <Switch
                    id="auto-discovery"
                    checked={settings.discovery_settings?.auto_discovery_enabled || true}
                    onCheckedChange={(checked) => 
                      updateSettings('discovery_settings', 'auto_discovery_enabled', checked)
                    }
                  />
                </div>
                
                <div className="space-y-2">
                  <Label>Discovery interval</Label>
                  <Select
                    value={(settings.discovery_settings?.discovery_interval_hours || 6).toString()}
                    onValueChange={(value) => 
                      updateSettings('discovery_settings', 'discovery_interval_hours', parseInt(value))
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="1">Every hour</SelectItem>
                      <SelectItem value="3">Every 3 hours</SelectItem>
                      <SelectItem value="6">Every 6 hours</SelectItem>
                      <SelectItem value="12">Every 12 hours</SelectItem>
                      <SelectItem value="24">Daily</SelectItem>
                      <SelectItem value="168">Weekly</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <Label>Discovery timeout (minutes)</Label>
                  <Input
                    type="number"
                    min="5"
                    max="180"
                    value={settings.discovery_settings?.discovery_timeout_minutes || 30}
                    onChange={(e) => 
                      updateSettings('discovery_settings', 'discovery_timeout_minutes', parseInt(e.target.value))
                    }
                    className={validationErrors.discovery_timeout ? 'border-red-500' : ''}
                  />
                  {validationErrors.discovery_timeout && (
                    <p className="text-sm text-red-500">{validationErrors.discovery_timeout}</p>
                  )}
                </div>

                <div className="space-y-2">
                  <Label>Max concurrent discoveries</Label>
                  <Select
                    value={(settings.discovery_settings?.max_concurrent_discoveries || 3).toString()}
                    onValueChange={(value) => 
                      updateSettings('discovery_settings', 'max_concurrent_discoveries', parseInt(value))
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="1">1</SelectItem>
                      <SelectItem value="2">2</SelectItem>
                      <SelectItem value="3">3</SelectItem>
                      <SelectItem value="5">5</SelectItem>
                      <SelectItem value="10">10</SelectItem>
                      <SelectItem value="20">20</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <Label htmlFor="retry-failed">Retry failed discoveries</Label>
                  <Switch
                    id="retry-failed"
                    checked={settings.discovery_settings?.retry_failed_discoveries || true}
                    onCheckedChange={(checked) => 
                      updateSettings('discovery_settings', 'retry_failed_discoveries', checked)
                    }
                  />
                </div>

                <div className="space-y-2">
                  <Label>Discovery depth limit</Label>
                  <Select
                    value={(settings.discovery_settings?.discovery_depth_limit || 5).toString()}
                    onValueChange={(value) => 
                      updateSettings('discovery_settings', 'discovery_depth_limit', parseInt(value))
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="3">3 levels</SelectItem>
                      <SelectItem value="5">5 levels</SelectItem>
                      <SelectItem value="7">7 levels</SelectItem>
                      <SelectItem value="10">10 levels</SelectItem>
                      <SelectItem value="0">Unlimited</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="flex items-center justify-between">
                  <Label htmlFor="incremental">Enable incremental discovery</Label>
                  <Switch
                    id="incremental"
                    checked={settings.discovery_settings?.enable_incremental_discovery || true}
                    onCheckedChange={(checked) => 
                      updateSettings('discovery_settings', 'enable_incremental_discovery', checked)
                    }
                  />
                </div>

                <div className="space-y-2">
                  <Label>Discovery priority mode</Label>
                  <Select
                    value={settings.discovery_settings?.discovery_priority_mode || 'balanced'}
                    onValueChange={(value) => 
                      updateSettings('discovery_settings', 'discovery_priority_mode', value)
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="performance">Performance</SelectItem>
                      <SelectItem value="accuracy">Accuracy</SelectItem>
                      <SelectItem value="balanced">Balanced</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Backup Settings */}
      {activeTab === 'backup' && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <HardDrive className="h-5 w-5" />
              Backup & Recovery Settings
            </CardTitle>
            <CardDescription>
              Configure automated backup, encryption, and disaster recovery options
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <Label htmlFor="auto-backup">Enable automatic backup</Label>
                  <Switch
                    id="auto-backup"
                    checked={settings.backup_settings.auto_backup_enabled}
                    onCheckedChange={(checked) => 
                      updateSettings('backup_settings', 'auto_backup_enabled', checked)
                    }
                  />
                </div>

                <div className="space-y-2">
                  <Label>Backup frequency</Label>
                  <Select
                    value={(settings.backup_settings?.backup_frequency_hours || 24).toString()}
                    onValueChange={(value) => 
                      updateSettings('backup_settings', 'backup_frequency_hours', parseInt(value))
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="6">Every 6 hours</SelectItem>
                      <SelectItem value="12">Every 12 hours</SelectItem>
                      <SelectItem value="24">Daily</SelectItem>
                      <SelectItem value="168">Weekly</SelectItem>
                      <SelectItem value="720">Monthly</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <Label>Backup retention (days)</Label>
                  <Input
                    type="number"
                    min="7"
                    max="365"
                    value={settings.backup_settings.backup_retention_days}
                    onChange={(e) => 
                      updateSettings('backup_settings', 'backup_retention_days', parseInt(e.target.value))
                    }
                  />
                </div>

                <div className="space-y-2">
                  <Label>Backup location</Label>
                  <Input
                    value={settings.backup_settings.backup_location}
                    onChange={(e) => 
                      updateSettings('backup_settings', 'backup_location', e.target.value)
                    }
                    placeholder="/var/backups/cmdb"
                  />
                </div>
              </div>

              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <Label htmlFor="backup-compression">Enable compression</Label>
                  <Switch
                    id="backup-compression"
                    checked={settings.backup_settings.backup_compression}
                    onCheckedChange={(checked) => 
                      updateSettings('backup_settings', 'backup_compression', checked)
                    }
                  />
                </div>

                <div className="flex items-center justify-between">
                  <Label htmlFor="backup-encryption">Enable encryption</Label>
                  <Switch
                    id="backup-encryption"
                    checked={settings.backup_settings.backup_encryption}
                    onCheckedChange={(checked) => 
                      updateSettings('backup_settings', 'backup_encryption', checked)
                    }
                  />
                </div>

                <div className="flex items-center justify-between">
                  <Label htmlFor="remote-backup">Remote backup</Label>
                  <Switch
                    id="remote-backup"
                    checked={settings.backup_settings.remote_backup_enabled}
                    onCheckedChange={(checked) => 
                      updateSettings('backup_settings', 'remote_backup_enabled', checked)
                    }
                  />
                </div>

                <div className="flex items-center justify-between">
                  <Label htmlFor="backup-verification">Verify backups</Label>
                  <Switch
                    id="backup-verification"
                    checked={settings.backup_settings.backup_verification}
                    onCheckedChange={(checked) => 
                      updateSettings('backup_settings', 'backup_verification', checked)
                    }
                  />
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Performance Settings */}
      {activeTab === 'performance' && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Activity className="h-5 w-5" />
              Performance & Optimization
            </CardTitle>
            <CardDescription>
              Configure system performance, caching, and resource limits
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="space-y-4">
                <div className="space-y-2">
                  <Label>Database connection pool size</Label>
                  <Input
                    type="number"
                    min="5"
                    max="100"
                    value={settings.performance_settings.database_connection_pool_size}
                    onChange={(e) => 
                      updateSettings('performance_settings', 'database_connection_pool_size', parseInt(e.target.value))
                    }
                    className={validationErrors.db_pool ? 'border-red-500' : ''}
                  />
                  {validationErrors.db_pool && (
                    <p className="text-sm text-red-500">{validationErrors.db_pool}</p>
                  )}
                </div>

                <div className="space-y-2">
                  <Label>API rate limit (per minute)</Label>
                  <Input
                    type="number"
                    min="100"
                    max="10000"
                    value={settings.performance_settings.api_rate_limit_per_minute}
                    onChange={(e) => 
                      updateSettings('performance_settings', 'api_rate_limit_per_minute', parseInt(e.target.value))
                    }
                  />
                </div>

                <div className="space-y-2">
                  <Label>Cache TTL (minutes)</Label>
                  <Select
                    value={(settings.performance_settings?.cache_ttl_minutes || 60).toString()}
                    onValueChange={(value) => 
                      updateSettings('performance_settings', 'cache_ttl_minutes', parseInt(value))
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="5">5 minutes</SelectItem>
                      <SelectItem value="15">15 minutes</SelectItem>
                      <SelectItem value="30">30 minutes</SelectItem>
                      <SelectItem value="60">1 hour</SelectItem>
                      <SelectItem value="240">4 hours</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <Label htmlFor="query-optimization">Query optimization</Label>
                  <Switch
                    id="query-optimization"
                    checked={settings.performance_settings.enable_query_optimization}
                    onCheckedChange={(checked) => 
                      updateSettings('performance_settings', 'enable_query_optimization', checked)
                    }
                  />
                </div>

                <div className="space-y-2">
                  <Label>Parallel processing threads</Label>
                  <Select
                    value={(settings.performance_settings?.parallel_processing_threads || 4).toString()}
                    onValueChange={(value) => 
                      updateSettings('performance_settings', 'parallel_processing_threads', parseInt(value))
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="2">2 threads</SelectItem>
                      <SelectItem value="4">4 threads</SelectItem>
                      <SelectItem value="8">8 threads</SelectItem>
                      <SelectItem value="16">16 threads</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <Label>Memory limit (MB)</Label>
                  <Input
                    type="number"
                    min="512"
                    max="16384"
                    step="256"
                    value={settings.performance_settings.memory_limit_mb}
                    onChange={(e) => 
                      updateSettings('performance_settings', 'memory_limit_mb', parseInt(e.target.value))
                    }
                    className={validationErrors.memory_limit ? 'border-red-500' : ''}
                  />
                  {validationErrors.memory_limit && (
                    <p className="text-sm text-red-500">{validationErrors.memory_limit}</p>
                  )}
                </div>

                <div className="flex items-center justify-between">
                  <Label htmlFor="performance-monitoring">Performance monitoring</Label>
                  <Switch
                    id="performance-monitoring"
                    checked={settings.performance_settings.enable_performance_monitoring}
                    onCheckedChange={(checked) => 
                      updateSettings('performance_settings', 'enable_performance_monitoring', checked)
                    }
                  />
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Security Settings */}
      {activeTab === 'security' && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Shield className="h-5 w-5" />
              Security & Access Control
            </CardTitle>
            <CardDescription>
              Configure security policies, authentication, and access controls
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <Label htmlFor="audit-logging">Enable audit logging</Label>
                  <Switch
                    id="audit-logging"
                    checked={settings.security_settings.enable_audit_logging}
                    onCheckedChange={(checked) => 
                      updateSettings('security_settings', 'enable_audit_logging', checked)
                    }
                  />
                </div>

                <div className="flex items-center justify-between">
                  <Label htmlFor="change-approval">Require change approval</Label>
                  <Switch
                    id="change-approval"
                    checked={settings.security_settings.require_change_approval}
                    onCheckedChange={(checked) => 
                      updateSettings('security_settings', 'require_change_approval', checked)
                    }
                  />
                </div>

                <div className="space-y-2">
                  <Label>Session timeout (minutes)</Label>
                  <Select
                    value={(settings.security_settings?.session_timeout_minutes || 480).toString()}
                    onValueChange={(value) => 
                      updateSettings('security_settings', 'session_timeout_minutes', parseInt(value))
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="30">30 minutes</SelectItem>
                      <SelectItem value="60">1 hour</SelectItem>
                      <SelectItem value="240">4 hours</SelectItem>
                      <SelectItem value="480">8 hours</SelectItem>
                      <SelectItem value="1440">24 hours</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="space-y-2">
                  <Label>Password expiry (days)</Label>
                  <Select
                    value={(settings.security_settings?.password_expiry_days || 90).toString()}
                    onValueChange={(value) => 
                      updateSettings('security_settings', 'password_expiry_days', parseInt(value))
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="30">30 days</SelectItem>
                      <SelectItem value="60">60 days</SelectItem>
                      <SelectItem value="90">90 days</SelectItem>
                      <SelectItem value="180">180 days</SelectItem>
                      <SelectItem value="365">1 year</SelectItem>
                      <SelectItem value="0">Never</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <Label htmlFor="enable-2fa">Enable 2FA</Label>
                  <Switch
                    id="enable-2fa"
                    checked={settings.security_settings.enable_2fa}
                    onCheckedChange={(checked) => 
                      updateSettings('security_settings', 'enable_2fa', checked)
                    }
                  />
                </div>

                <div className="flex items-center justify-between">
                  <Label htmlFor="ip-whitelist">IP whitelist</Label>
                  <Switch
                    id="ip-whitelist"
                    checked={settings.security_settings.ip_whitelist_enabled}
                    onCheckedChange={(checked) => 
                      updateSettings('security_settings', 'ip_whitelist_enabled', checked)
                    }
                  />
                </div>

                <div className="flex items-center justify-between">
                  <Label htmlFor="encryption-rest">Encryption at rest</Label>
                  <Switch
                    id="encryption-rest"
                    checked={settings.security_settings.encryption_at_rest}
                    onCheckedChange={(checked) => 
                      updateSettings('security_settings', 'encryption_at_rest', checked)
                    }
                  />
                </div>

                <div className="flex items-center justify-between">
                  <Label htmlFor="data-masking">Data masking</Label>
                  <Switch
                    id="data-masking"
                    checked={settings.security_settings.enable_data_masking}
                    onCheckedChange={(checked) => 
                      updateSettings('security_settings', 'enable_data_masking', checked)
                    }
                  />
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Retention Settings */}
      {activeTab === 'retention' && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Archive className="h-5 w-5" />
              Data Retention Settings
            </CardTitle>
            <CardDescription>
              Configure data retention policies and archival settings
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="space-y-4">
                <div className="space-y-2">
                  <Label>Asset retention period (days)</Label>
                  <Input
                    type="number"
                    value={settings.retention_settings?.asset_retention_days || 365}
                    onChange={(e) => 
                      updateSettings('retention_settings', 'asset_retention_days', parseInt(e.target.value))
                    }
                    min="30"
                    max="3650"
                  />
                </div>
                
                <div className="space-y-2">
                  <Label>Audit log retention (days)</Label>
                  <Input
                    type="number"
                    value={settings.retention_settings?.audit_log_retention_days || 90}
                    onChange={(e) => 
                      updateSettings('retention_settings', 'audit_log_retention_days', parseInt(e.target.value))
                    }
                    min="7"
                    max="365"
                  />
                </div>
                
                <div className="space-y-2">
                  <Label>Deleted asset retention (days)</Label>
                  <Input
                    type="number"
                    value={settings.retention_settings?.deleted_asset_retention_days || 30}
                    onChange={(e) => 
                      updateSettings('retention_settings', 'deleted_asset_retention_days', parseInt(e.target.value))
                    }
                    min="1"
                    max="365"
                  />
                </div>
              </div>
              
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <Label htmlFor="auto-archive">Enable automatic archiving</Label>
                  <Switch
                    id="auto-archive"
                    checked={settings.retention_settings?.auto_archive_enabled || false}
                    onCheckedChange={(checked) => 
                      updateSettings('retention_settings', 'auto_archive_enabled', checked)
                    }
                  />
                </div>
                
                <div className="flex items-center justify-between">
                  <Label htmlFor="archive-compression">Enable archive compression</Label>
                  <Switch
                    id="archive-compression"
                    checked={settings.retention_settings?.archive_compression_enabled || true}
                    onCheckedChange={(checked) => 
                      updateSettings('retention_settings', 'archive_compression_enabled', checked)
                    }
                  />
                </div>
                
                <div className="space-y-2">
                  <Label>Relationship history retention (days)</Label>
                  <Input
                    type="number"
                    value={settings.retention_settings?.relationship_history_retention_days || 180}
                    onChange={(e) => 
                      updateSettings('retention_settings', 'relationship_history_retention_days', parseInt(e.target.value))
                    }
                    min="30"
                    max="1095"
                  />
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Notification Settings */}
      {activeTab === 'notifications' && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Bell className="h-5 w-5" />
              Notification Settings
            </CardTitle>
            <CardDescription>
              Configure alerts, notifications, and communication preferences
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <Label htmlFor="discovery-notifications">Discovery notifications</Label>
                  <Switch
                    id="discovery-notifications"
                    checked={settings.notification_settings?.discovery_notifications || true}
                    onCheckedChange={(checked) => 
                      updateSettings('notification_settings', 'discovery_notifications', checked)
                    }
                  />
                </div>
                
                <div className="flex items-center justify-between">
                  <Label htmlFor="error-notifications">Error notifications</Label>
                  <Switch
                    id="error-notifications"
                    checked={settings.notification_settings?.error_notifications || true}
                    onCheckedChange={(checked) => 
                      updateSettings('notification_settings', 'error_notifications', checked)
                    }
                  />
                </div>
                
                <div className="flex items-center justify-between">
                  <Label htmlFor="email-notifications">Discovery completion email</Label>
                  <Switch
                    id="email-notifications"
                    checked={settings.notification_settings?.discovery_complete_email || false}
                    onCheckedChange={(checked) => 
                      updateSettings('notification_settings', 'discovery_complete_email', checked)
                    }
                  />
                </div>
                
                <div className="flex items-center justify-between">
                  <Label htmlFor="change-notifications">Asset change notifications</Label>
                  <Switch
                    id="change-notifications"
                    checked={settings.notification_settings?.asset_change_notifications || false}
                    onCheckedChange={(checked) => 
                      updateSettings('notification_settings', 'asset_change_notifications', checked)
                    }
                  />
                </div>
              </div>
              
              <div className="space-y-4">
                <div className="space-y-2">
                  <Label>Notification batch size</Label>
                  <Input
                    type="number"
                    value={settings.notification_settings?.notification_batch_size || 50}
                    onChange={(e) => 
                      updateSettings('notification_settings', 'notification_batch_size', parseInt(e.target.value))
                    }
                    min="1"
                    max="1000"
                  />
                </div>
                
                <div className="space-y-2">
                  <Label>Notification throttle (minutes)</Label>
                  <Input
                    type="number"
                    value={settings.notification_settings?.notification_throttle_minutes || 5}
                    onChange={(e) => 
                      updateSettings('notification_settings', 'notification_throttle_minutes', parseInt(e.target.value))
                    }
                    min="1"
                    max="60"
                  />
                </div>
                
                <div className="flex items-center justify-between">
                  <Label htmlFor="webhook-notifications">Enable webhook notifications</Label>
                  <Switch
                    id="webhook-notifications"
                    checked={settings.notification_settings?.webhook_notifications || false}
                    onCheckedChange={(checked) => 
                      updateSettings('notification_settings', 'webhook_notifications', checked)
                    }
                  />
                </div>
                
                {settings.notification_settings?.webhook_notifications && (
                  <div className="space-y-2">
                    <Label>Webhook URL</Label>
                    <Input
                      type="url"
                      placeholder="https://your-webhook-endpoint.com/cmdb"
                      value={settings.notification_settings?.webhook_url || ''}
                      onChange={(e) => 
                        updateSettings('notification_settings', 'webhook_url', e.target.value)
                      }
                    />
                  </div>
                )}
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Integration Settings */}
      {activeTab === 'integrations' && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Network className="h-5 w-5" />
              Integration Settings
            </CardTitle>
            <CardDescription>
              Configure external integrations and API settings
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <Label htmlFor="rest-api">Enable REST API</Label>
                  <Switch
                    id="rest-api"
                    checked={settings.integration_settings?.enable_rest_api || true}
                    onCheckedChange={(checked) => 
                      updateSettings('integration_settings', 'enable_rest_api', checked)
                    }
                  />
                </div>
                
                <div className="flex items-center justify-between">
                  <Label htmlFor="graphql-api">Enable GraphQL API</Label>
                  <Switch
                    id="graphql-api"
                    checked={settings.integration_settings?.enable_graphql_api || false}
                    onCheckedChange={(checked) => 
                      updateSettings('integration_settings', 'enable_graphql_api', checked)
                    }
                  />
                </div>
                
                <div className="flex items-center justify-between">
                  <Label htmlFor="webhook-support">Enable external auth</Label>
                  <Switch
                    id="webhook-support"
                    checked={settings.integration_settings?.external_auth_enabled || false}
                    onCheckedChange={(checked) => 
                      updateSettings('integration_settings', 'external_auth_enabled', checked)
                    }
                  />
                </div>
                
                <div className="space-y-2">
                  <Label>API key expiry (days)</Label>
                  <Input
                    type="number"
                    value={settings.integration_settings?.api_key_expiry_days || 90}
                    onChange={(e) => 
                      updateSettings('integration_settings', 'api_key_expiry_days', parseInt(e.target.value))
                    }
                    min="1"
                    max="365"
                  />
                </div>
              </div>
              
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <Label htmlFor="sso-integration">Enable SSO</Label>
                  <Switch
                    id="sso-integration"
                    checked={settings.integration_settings?.sso_enabled || false}
                    onCheckedChange={(checked) => 
                      updateSettings('integration_settings', 'sso_enabled', checked)
                    }
                  />
                </div>
                
                <div className="flex items-center justify-between">
                  <Label htmlFor="ldap-integration">Enable LDAP integration</Label>
                  <Switch
                    id="ldap-integration"
                    checked={settings.integration_settings?.ldap_integration || false}
                    onCheckedChange={(checked) => 
                      updateSettings('integration_settings', 'ldap_integration', checked)
                    }
                  />
                </div>
                
                <div className="space-y-2">
                  <Label>Webhook timeout (seconds)</Label>
                  <Input
                    type="number"
                    value={settings.integration_settings?.webhook_timeout_seconds || 30}
                    onChange={(e) => 
                      updateSettings('integration_settings', 'webhook_timeout_seconds', parseInt(e.target.value))
                    }
                    min="5"
                    max="300"
                  />
                </div>
                
                <div className="space-y-2">
                  <Label>Third-party integrations</Label>
                  <Textarea
                    placeholder="Enter comma-separated integration names"
                    value={(settings.integration_settings?.third_party_integrations || []).join(', ')}
                    onChange={(e) => 
                      updateSettings('integration_settings', 'third_party_integrations', 
                        e.target.value.split(',').map(s => s.trim()).filter(s => s))
                    }
                  />
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Monitoring Settings */}
      {activeTab === 'monitoring' && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Activity className="h-5 w-5" />
              Monitoring & Alerts
            </CardTitle>
            <CardDescription>
              Configure system monitoring, health checks, and alerting
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <Label htmlFor="health-monitoring">Enable health checks</Label>
                  <Switch
                    id="health-monitoring"
                    checked={settings.monitoring_settings?.enable_health_checks || true}
                    onCheckedChange={(checked) => 
                      updateSettings('monitoring_settings', 'enable_health_checks', checked)
                    }
                  />
                </div>
                
                <div className="flex items-center justify-between">
                  <Label htmlFor="prometheus-metrics">Enable Prometheus metrics</Label>
                  <Switch
                    id="prometheus-metrics"
                    checked={settings.monitoring_settings?.enable_prometheus_metrics || true}
                    onCheckedChange={(checked) => 
                      updateSettings('monitoring_settings', 'enable_prometheus_metrics', checked)
                    }
                  />
                </div>
                
                <div className="space-y-2">
                  <Label>Health check interval (minutes)</Label>
                  <Input
                    type="number"
                    value={settings.monitoring_settings?.health_check_interval_minutes || 5}
                    onChange={(e) => 
                      updateSettings('monitoring_settings', 'health_check_interval_minutes', parseInt(e.target.value))
                    }
                    min="1"
                    max="60"
                  />
                </div>
                
                <div className="space-y-2">
                  <Label>CPU alert threshold (%)</Label>
                  <Input
                    type="number"
                    value={settings.monitoring_settings?.alert_threshold_cpu_percent || 80}
                    onChange={(e) => 
                      updateSettings('monitoring_settings', 'alert_threshold_cpu_percent', parseInt(e.target.value))
                    }
                    min="50"
                    max="95"
                  />
                </div>
              </div>
              
              <div className="space-y-4">
                <div className="space-y-2">
                  <Label>Memory alert threshold (%)</Label>
                  <Input
                    type="number"
                    value={settings.monitoring_settings?.alert_threshold_memory_percent || 85}
                    onChange={(e) => 
                      updateSettings('monitoring_settings', 'alert_threshold_memory_percent', parseInt(e.target.value))
                    }
                    min="50"
                    max="95"
                  />
                </div>
                
                <div className="space-y-2">
                  <Label>Disk alert threshold (%)</Label>
                  <Input
                    type="number"
                    value={settings.monitoring_settings?.alert_threshold_disk_percent || 90}
                    onChange={(e) => 
                      updateSettings('monitoring_settings', 'alert_threshold_disk_percent', parseInt(e.target.value))
                    }
                    min="70"
                    max="95"
                  />
                </div>
                
                <div className="space-y-2">
                  <Label>Log level</Label>
                  <Select
                    value={settings.monitoring_settings?.log_level || 'info'}
                    onValueChange={(value) => 
                      updateSettings('monitoring_settings', 'log_level', value as 'error' | 'warn' | 'info' | 'debug')
                    }
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="error">Error</SelectItem>
                      <SelectItem value="warn">Warning</SelectItem>
                      <SelectItem value="info">Info</SelectItem>
                      <SelectItem value="debug">Debug</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                
                <div className="space-y-2">
                  <Label>Metrics retention (days)</Label>
                  <Input
                    type="number"
                    value={settings.monitoring_settings?.metrics_retention_days || 30}
                    onChange={(e) => 
                      updateSettings('monitoring_settings', 'metrics_retention_days', parseInt(e.target.value))
                    }
                    min="7"
                    max="365"
                  />
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Status Footer */}
      <Card>
        <CardContent className="pt-6">
          <div className="flex items-center justify-between text-sm text-muted-foreground">
            <div className="flex items-center gap-4">
              <span>Last updated: {settings.updated_at ? new Date(settings.updated_at).toLocaleString() : 'Never'}</span>
              <Badge variant="outline">{settings.version || 'v2.1.0-enterprise'}</Badge>
            </div>
            <div className="flex items-center gap-2">
              <CheckCircle className="h-4 w-4 text-green-500" />
              <span>Enterprise configuration active</span>
            </div>
          </div>
        </CardContent>
      </Card>
      {confirmDialog}
    </div>
  );
};
