import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Settings, Save, RotateCcw, AlertCircle, CheckCircle, Globe, Building, FolderOpen } from 'lucide-react';
import { StatusWorkflowSelector } from './StatusWorkflowSelector';
import { PriorityLevelSelector } from './PriorityLevelSelector';
import { apiClient } from '@/lib/api-client';
import { isTenantAdmin } from '@/lib/permissions';
import { getErrorMessage } from '@/lib/form-errors';

interface Configuration {
  id?: string;
  config_type: string;
  config_key: string;
  config_value: any;
  source?: 'global' | 'tenant' | 'category';
  is_active: boolean;
  inherits_from_global?: boolean;
  inherits_from_tenant?: boolean;
  created_at?: string;
  updated_at?: string;
}

interface ConfigurationAdminPanelProps {
  tenantId?: string;
  userRole?: string;
}

export const ConfigurationAdminPanel: React.FC<ConfigurationAdminPanelProps> = ({
  userRole
}) => {
  const [activeTab, setActiveTab] = useState('workflow');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Configuration states
  const [workflowConfig, setWorkflowConfig] = useState<string>('');
  const [priorityConfig, setPriorityConfig] = useState<string>('');
  const [customFieldConfig, setCustomFieldConfig] = useState<string>('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');

  // Load current configurations
  const loadConfiguration = async (configType: string, configKey: string) => {
    try {
      const categoryParam = selectedCategory && selectedCategory !== 'all' ? `?category=${encodeURIComponent(selectedCategory)}` : '';
      // apiClient unwraps {success, data}: what comes back is {value, source}
      const data = await apiClient.request<{ value: any; source: string }>(`/api/configurations/${configType}/${configKey}${categoryParam}`);
      if (data && data.value !== undefined) {
        return { value: JSON.stringify(data.value, null, 2), source: data.source };
      }
      return null;
    } catch (err) {
      console.error(`Error loading ${configType}.${configKey}:`, err);
      return null;
    }
  };

  const loadAllConfigurations = async () => {
    setLoading(true);
    try {
      const [workflow, priority, customFields] = await Promise.all([
        loadConfiguration('status_workflow', 'default'),
        loadConfiguration('priority_levels', 'default'),
        loadConfiguration('custom_fields', 'default_sections')
      ]);

      if (workflow) setWorkflowConfig(workflow.value);
      if (priority) setPriorityConfig(priority.value);
      if (customFields) setCustomFieldConfig(customFields.value);
    } catch (err) {
      setError('Failed to load configurations');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAllConfigurations();
  }, [selectedCategory]);

  const saveConfiguration = async (configType: string, configKey: string, configValue: string) => {
    try {
      setLoading(true);
      setError(null);
      setSuccess(null);

      // Parse and validate JSON
      let parsedValue;
      try {
        parsedValue = JSON.parse(configValue);
      } catch (parseError) {
        throw new Error('The configuration is not valid JSON. Check the brackets, quotes and commas, then save again.');
      }

      // Determine the endpoint based on category selection
      const endpoint = `/api/configurations/tenant/${configType}/${configKey}`;
      
      await apiClient.request(endpoint, {
        method: 'PUT',
        body: JSON.stringify({ configValue: parsedValue, inheritsFromGlobal: false }),
      });
      setSuccess('Saved.');
      // Reload configurations to show updated data
      await loadAllConfigurations();
    } catch (err) {
      setError(getErrorMessage(err, 'Unknown error'));
    } finally {
      setLoading(false);
    }
  };

  const resetToDefault = async (configType: string, configKey: string) => {
    try {
      setLoading(true);
      setError(null);
      setSuccess(null);
      await apiClient.request(`/api/configurations/tenant/${configType}/${configKey}`, { method: 'DELETE' });
      await loadAllConfigurations();
      setSuccess('Reset to the platform default.');
    } catch (err) {
      setError(getErrorMessage(err, "Couldn't reset the configuration."));
    } finally {
      setLoading(false);
    }
  };

  const categories = [
    { id: 'all', name: 'All categories' },
    { id: 'technical', name: 'Technical' },
    { id: 'support', name: 'Support' },
    { id: 'billing', name: 'Billing' },
    { id: 'general', name: 'General' }
  ];

  if (!isTenantAdmin(userRole)) {
    return (
      <Card>
        <CardContent className="p-6">
          <div className="flex items-center space-x-2 text-amber-700 dark:text-amber-400">
            <AlertCircle className="h-5 w-5" />
            <span>Only administrators can change the ticket configuration.</span>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="flex items-center space-x-2">
                <Settings className="h-5 w-5" />
                <span>Status, priority and field sections</span>
              </CardTitle>
              <p className="text-sm text-muted-foreground mt-1">
                Applies to your organization, or to one category when you pick it below.
              </p>
            </div>
            <div className="flex items-center space-x-2">
              <Globe className="h-4 w-4 text-blue-600" />
              <span className="text-xs text-muted-foreground">Global</span>
              <Building className="h-4 w-4 text-green-600" />
              <span className="text-xs text-muted-foreground">Tenant</span>
              <FolderOpen className="h-4 w-4 text-orange-600" />
              <span className="text-xs text-muted-foreground">Category</span>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {/* Category Filter */}
          <div className="mb-6">
            <label htmlFor="config-applies-to" className="text-sm font-medium text-muted-foreground mb-2 block">
              Applies to
            </label>
            <Select value={selectedCategory} onValueChange={setSelectedCategory}>
              <SelectTrigger id="config-applies-to" className="w-64">
                <SelectValue placeholder="Select category..." />
              </SelectTrigger>
              <SelectContent>
                {categories.map((cat) => (
                  <SelectItem key={cat.id} value={cat.id}>
                    <div className="flex items-center space-x-2">
                      {cat.id === 'all' ? (
                        <Building className="h-3 w-3 text-green-600" />
                      ) : (
                        <FolderOpen className="h-3 w-3 text-orange-600" />
                      )}
                      <span>{cat.name}</span>
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Status Messages */}
          {error && (
            <div className="mb-4 p-3 bg-destructive/10 border border-destructive/30 rounded-md">
              <div className="flex items-center space-x-2 text-destructive">
                <AlertCircle className="h-4 w-4" />
                <span className="text-sm">{error}</span>
              </div>
            </div>
          )}

          {success && (
            <div className="mb-4 p-3 bg-green-500/10 border border-green-500/30 rounded-md">
              <div className="flex items-center space-x-2 text-green-700 dark:text-green-400">
                <CheckCircle className="h-4 w-4" />
                <span className="text-sm">{success}</span>
              </div>
            </div>
          )}

          <Tabs value={activeTab} onValueChange={setActiveTab}>
            <TabsList className="grid w-full grid-cols-3">
              <TabsTrigger value="workflow">Status workflow</TabsTrigger>
              <TabsTrigger value="priority">Priority levels</TabsTrigger>
              <TabsTrigger value="fields">Field sections</TabsTrigger>
            </TabsList>

            {/* Status Workflow Configuration */}
            <TabsContent value="workflow" className="space-y-4">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div>
                  <h3 className="text-lg font-medium mb-4">Workflow (JSON)</h3>
                  <div className="space-y-4">
                    <Textarea
                      aria-label="Workflow JSON configuration"
                      spellCheck={false}
                      value={workflowConfig}
                      onChange={(e) => setWorkflowConfig(e.target.value)}
                      placeholder="Workflow JSON configuration..."
                      className="h-64 font-mono text-sm"
                    />
                    <div className="flex space-x-2">
                      <Button 
                        onClick={() => saveConfiguration('status_workflow', 'default', workflowConfig)}
                        disabled={loading}
                        className="flex items-center space-x-2"
                      >
                        <Save className="h-4 w-4" />
                        <span>Save workflow</span>
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() => resetToDefault('status_workflow', 'default')}
                        disabled={loading}
                        className="flex items-center space-x-2"
                      >
                        <RotateCcw className="h-4 w-4" />
                        <span>Reset to default</span>
                      </Button>
                    </div>
                  </div>
                </div>
                <div>
                  <h3 className="text-lg font-medium mb-4">Preview</h3>
                  <StatusWorkflowSelector
                    currentStatus="open"
                    ticketCategory={selectedCategory !== 'all' ? selectedCategory : undefined}
                    userRole={userRole}
                    readOnly={true}
                  />
                </div>
              </div>
            </TabsContent>

            {/* Priority Levels Configuration */}
            <TabsContent value="priority" className="space-y-4">
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div>
                  <h3 className="text-lg font-medium mb-4">Priority levels (JSON)</h3>
                  <div className="space-y-4">
                    <Textarea
                      value={priorityConfig}
                      onChange={(e) => setPriorityConfig(e.target.value)}
                      placeholder="Priority levels JSON configuration..."
                      className="h-64 font-mono text-sm"
                    />
                    <div className="flex space-x-2">
                      <Button 
                        onClick={() => saveConfiguration('priority_levels', 'default', priorityConfig)}
                        disabled={loading}
                        className="flex items-center space-x-2"
                      >
                        <Save className="h-4 w-4" />
                        <span>Save priorities</span>
                      </Button>
                      <Button
                        variant="outline"
                        onClick={() => resetToDefault('priority_levels', 'default')}
                        disabled={loading}
                        className="flex items-center space-x-2"
                      >
                        <RotateCcw className="h-4 w-4" />
                        <span>Reset to default</span>
                      </Button>
                    </div>
                  </div>
                </div>
                <div>
                  <h3 className="text-lg font-medium mb-4">Preview</h3>
                  <PriorityLevelSelector
                    currentPriority="medium"
                    ticketCategory={selectedCategory !== 'all' ? selectedCategory : undefined}
                    readOnly={true}
                    showSLA={true}
                  />
                </div>
              </div>
            </TabsContent>

            {/* Custom Fields Configuration */}
            <TabsContent value="fields" className="space-y-4">
              <div>
                <h3 className="text-lg font-medium mb-4">Field sections (JSON)</h3>
                <div className="space-y-4">
                  <Textarea
                    value={customFieldConfig}
                    onChange={(e) => setCustomFieldConfig(e.target.value)}
                    placeholder="Custom field sections JSON configuration..."
                    className="h-64 font-mono text-sm"
                  />
                  <div className="flex space-x-2">
                    <Button 
                      onClick={() => saveConfiguration('custom_fields', 'default_sections', customFieldConfig)}
                      disabled={loading}
                      className="flex items-center space-x-2"
                    >
                      <Save className="h-4 w-4" />
                      <span>Save field sections</span>
                    </Button>
                      <Button
                        variant="outline"
                        onClick={() => resetToDefault('custom_fields', 'default_sections')}
                        disabled={loading}
                        className="flex items-center space-x-2"
                      >
                        <RotateCcw className="h-4 w-4" />
                        <span>Reset to default</span>
                      </Button>
                  </div>
                </div>
              </div>
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>
    </div>
  );
};

export default ConfigurationAdminPanel;
