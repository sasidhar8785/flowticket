import React, { useState, useEffect } from 'react';
import { 
  Card, 
  CardContent, 
  CardDescription, 
  CardHeader, 
  CardTitle 
} from "@/components/ui/card";
import { 
  Button 
} from "@/components/ui/button";
import { 
  Input 
} from "@/components/ui/input";
import { 
  Label 
} from "@/components/ui/label";
import { 
  Select, 
  SelectContent, 
  SelectItem, 
  SelectTrigger, 
  SelectValue 
} from "@/components/ui/select";
import { 
  Textarea 
} from "@/components/ui/textarea";
import { 
  Tabs, 
  TabsContent, 
  TabsList, 
  TabsTrigger 
} from "@/components/ui/tabs";
import { 
  Badge 
} from "@/components/ui/badge";
import { 
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { 
  AlertCircle, 
  CheckCircle2, 
  Plus, 
  Trash2, 
  TestTube, 
  Lock, 
  Key,
  Globe,
  Shield
} from 'lucide-react';
import { toast } from '@/hooks/use-toast';
import { SecureDataSource, ApiAuthConfig, DataSourceTestResult } from '@/types/dataSourceTypes';
import { secureDataSourceService } from '@/services/SecureDataSourceService';

interface SecureDataSourceManagerProps {
  onDataSourceSelect?: (dataSource: SecureDataSource) => void;
}

const SecureDataSourceManager: React.FC<SecureDataSourceManagerProps> = ({ onDataSourceSelect }) => {
  const [dataSources, setDataSources] = useState<SecureDataSource[]>([]);
  const [loading, setLoading] = useState(false);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [testResults, setTestResults] = useState<Record<string, DataSourceTestResult>>({});
  
  // Form state
  const [formData, setFormData] = useState<Partial<SecureDataSource>>({
    name: '',
    description: '',
    sourceType: 'api',
    url: '',
    method: 'GET',
    authConfig: {
      type: 'bearer',
      credentials: {}
    },
    headers: {},
    queryParams: {},
    expectedResponseFormat: 'json',
    cacheDurationMs: 300000
  });

  const [authCredentials, setAuthCredentials] = useState({
    token: '',
    apiKey: '',
    apiKeyHeader: 'X-API-Key',
    username: '',
    password: '',
    clientId: '',
    clientSecret: '',
    tokenUrl: '',
    scope: '',
    customHeaders: ''
  });

  useEffect(() => {
    loadDataSources();
  }, []);

  const loadDataSources = async () => {
    setLoading(true);
    try {
      const sources = await secureDataSourceService.getDataSources();
      setDataSources(sources);
    } catch (error) {
      toast({
        title: "Error",
        description: "Failed to load data sources",
        variant: "destructive"
      });
    } finally {
      setLoading(false);
    }
  };

  const handleSaveDataSource = async () => {
    try {
      // Build auth config based on selected type
      const authConfig: ApiAuthConfig = {
        type: formData.authConfig?.type || 'bearer',
        credentials: {}
      };

      switch (authConfig.type) {
        case 'bearer':
          authConfig.credentials.token = authCredentials.token;
          break;
        case 'api_key':
          authConfig.credentials.apiKey = authCredentials.apiKey;
          authConfig.credentials.apiKeyHeader = authCredentials.apiKeyHeader;
          break;
        case 'basic':
          authConfig.credentials.username = authCredentials.username;
          authConfig.credentials.password = authCredentials.password;
          break;
        case 'oauth2':
          authConfig.credentials.clientId = authCredentials.clientId;
          authConfig.credentials.clientSecret = authCredentials.clientSecret;
          authConfig.credentials.tokenUrl = authCredentials.tokenUrl;
          authConfig.credentials.scope = authCredentials.scope;
          break;
        case 'custom':
          try {
            authConfig.credentials.customHeaders = authCredentials.customHeaders 
              ? JSON.parse(authCredentials.customHeaders) 
              : {};
          } catch {
            toast({
              title: "Error",
              description: "Invalid JSON format for custom headers",
              variant: "destructive"
            });
            return;
          }
          break;
      }

      const dataSourceToSave = {
        ...formData,
        authConfig,
        tenant_id: localStorage.getItem('currentTenantId') || ''
      } as Omit<SecureDataSource, 'id' | 'created_at' | 'updated_at'>;

      // Validate configuration
      const validation = secureDataSourceService.validateDataSourceConfig(dataSourceToSave as SecureDataSource);
      if (!validation.valid) {
        toast({
          title: "Validation Error",
          description: validation.errors.join(', '),
          variant: "destructive"
        });
        return;
      }

      await secureDataSourceService.saveDataSource(dataSourceToSave);
      
      toast({
        title: "Success",
        description: "Data source saved successfully"
      });

      setIsDialogOpen(false);
      resetForm();
      loadDataSources();
    } catch (error) {
      toast({
        title: "Error",
        description: "Failed to save data source",
        variant: "destructive"
      });
    }
  };

  const handleTestDataSource = async (dataSource: SecureDataSource) => {
    try {
      setTestResults(prev => ({ ...prev, [dataSource.id!]: { success: false, error: 'Testing...' } }));
      
      const result = await secureDataSourceService.testDataSource(dataSource);
      setTestResults(prev => ({ ...prev, [dataSource.id!]: result }));

      if (result.success) {
        toast({
          title: "Test Successful",
          description: `Retrieved ${result.totalRecords} records in ${result.responseTime}ms`
        });
      } else {
        toast({
          title: "Test Failed",
          description: result.error,
          variant: "destructive"
        });
      }
    } catch (error) {
      toast({
        title: "Test Error",
        description: "Failed to test data source",
        variant: "destructive"
      });
    }
  };

  const handleDeleteDataSource = async (dataSourceId: string) => {
    try {
      await secureDataSourceService.deleteDataSource(dataSourceId);
      toast({
        title: "Success",
        description: "Data source deleted successfully"
      });
      loadDataSources();
    } catch (error) {
      toast({
        title: "Error",
        description: "Failed to delete data source",
        variant: "destructive"
      });
    }
  };

  const resetForm = () => {
    setFormData({
      name: '',
      description: '',
      sourceType: 'api',
      url: '',
      method: 'GET',
      authConfig: {
        type: 'bearer',
        credentials: {}
      },
      headers: {},
      queryParams: {},
      expectedResponseFormat: 'json',
      cacheDurationMs: 300000
    });
    setAuthCredentials({
      token: '',
      apiKey: '',
      apiKeyHeader: 'X-API-Key',
      username: '',
      password: '',
      clientId: '',
      clientSecret: '',
      tokenUrl: '',
      scope: '',
      customHeaders: ''
    });
  };

  const getAuthIcon = (authType: string) => {
    switch (authType) {
      case 'bearer': return <Key className="h-4 w-4" />;
      case 'api_key': return <Shield className="h-4 w-4" />;
      case 'basic': return <Lock className="h-4 w-4" />;
      case 'oauth2': return <Globe className="h-4 w-4" />;
      default: return <Lock className="h-4 w-4" />;
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex justify-between items-center">
        <div>
          <h3 className="text-lg font-semibold">Secure Data Sources</h3>
          <p className="text-sm text-muted-foreground">
            Configure secure integrations with external APIs for dynamic custom field options
          </p>
        </div>
        
        <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
          <DialogTrigger asChild>
            <Button onClick={resetForm}>
              <Plus className="h-4 w-4 mr-2" />
              Add Data Source
            </Button>
          </DialogTrigger>
          
          <DialogContent className="max-w-4xl max-h-[90vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>Configure Secure Data Source</DialogTitle>
              <DialogDescription>
                Set up a secure connection to an external API for dynamic field options
              </DialogDescription>
            </DialogHeader>

            <Tabs defaultValue="basic" className="w-full">
              <TabsList className="grid w-full grid-cols-3">
                <TabsTrigger value="basic">Basic Settings</TabsTrigger>
                <TabsTrigger value="auth">Authentication</TabsTrigger>
                <TabsTrigger value="advanced">Advanced</TabsTrigger>
              </TabsList>

              <TabsContent value="basic" className="space-y-4">
                <div className="grid grid-cols-3 gap-4">
                  <div>
                    <Label htmlFor="name">Name *</Label>
                    <Input
                      id="name"
                      value={formData.name}
                      onChange={(e) => setFormData(prev => ({ ...prev, name: e.target.value }))}
                      placeholder="e.g., User Directory API"
                    />
                  </div>
                  
                  <div>
                    <Label htmlFor="sourceType">Source Type *</Label>
                    <Select 
                      value={formData.sourceType} 
                      onValueChange={(value) => setFormData(prev => ({ ...prev, sourceType: value as 'api' | 'database' }))}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="api">External API</SelectItem>
                        <SelectItem value="database">Database Connection</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  
                  <div>
                    <Label htmlFor="method">Method</Label>
                    <Select 
                      value={formData.method} 
                      onValueChange={(value) => setFormData(prev => ({ ...prev, method: value as any }))}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="GET">GET</SelectItem>
                        <SelectItem value="POST">POST</SelectItem>
                        <SelectItem value="PUT">PUT</SelectItem>
                        <SelectItem value="DELETE">DELETE</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div>
                  <Label htmlFor="url">{formData.sourceType === 'database' ? 'Connection URL' : 'API URL'} *</Label>
                  <Input
                    id="url"
                    value={formData.url}
                    onChange={(e) => setFormData(prev => ({ ...prev, url: e.target.value }))}
                    placeholder={formData.sourceType === 'database' ? 'postgresql://user:password@host:port/database' : 'https://api.example.com/users'}
                  />
                </div>

                <div>
                  <Label htmlFor="description">Description</Label>
                  <Textarea
                    id="description"
                    value={formData.description}
                    onChange={(e) => setFormData(prev => ({ ...prev, description: e.target.value }))}
                    placeholder="Describe what this data source provides..."
                  />
                </div>
              </TabsContent>

              <TabsContent value="auth" className="space-y-4">
                <div>
                  <Label htmlFor="authType">Authentication Type</Label>
                  <Select 
                    value={formData.authConfig?.type} 
                    onValueChange={(value) => setFormData(prev => ({ 
                      ...prev, 
                      authConfig: { ...prev.authConfig!, type: value as any }
                    }))}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="bearer">Bearer Token</SelectItem>
                      <SelectItem value="api_key">API Key</SelectItem>
                      <SelectItem value="basic">Basic Auth</SelectItem>
                      <SelectItem value="oauth2">OAuth2 Client Credentials</SelectItem>
                      <SelectItem value="custom">Custom Headers</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {/* Bearer Token */}
                {formData.authConfig?.type === 'bearer' && (
                  <div>
                    <Label htmlFor="token">Bearer Token *</Label>
                    <Input
                      id="token"
                      type="password"
                      value={authCredentials.token}
                      onChange={(e) => setAuthCredentials(prev => ({ ...prev, token: e.target.value }))}
                      placeholder="Enter bearer token"
                    />
                  </div>
                )}

                {/* API Key */}
                {formData.authConfig?.type === 'api_key' && (
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <Label htmlFor="apiKey">API Key *</Label>
                      <Input
                        id="apiKey"
                        type="password"
                        value={authCredentials.apiKey}
                        onChange={(e) => setAuthCredentials(prev => ({ ...prev, apiKey: e.target.value }))}
                        placeholder="Enter API key"
                      />
                    </div>
                    <div>
                      <Label htmlFor="apiKeyHeader">Header Name</Label>
                      <Input
                        id="apiKeyHeader"
                        value={authCredentials.apiKeyHeader}
                        onChange={(e) => setAuthCredentials(prev => ({ ...prev, apiKeyHeader: e.target.value }))}
                        placeholder="X-API-Key"
                      />
                    </div>
                  </div>
                )}

                {/* Basic Auth */}
                {formData.authConfig?.type === 'basic' && (
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <Label htmlFor="username">Username *</Label>
                      <Input
                        id="username"
                        value={authCredentials.username}
                        onChange={(e) => setAuthCredentials(prev => ({ ...prev, username: e.target.value }))}
                        placeholder="Enter username"
                      />
                    </div>
                    <div>
                      <Label htmlFor="password">Password *</Label>
                      <Input
                        id="password"
                        type="password"
                        value={authCredentials.password}
                        onChange={(e) => setAuthCredentials(prev => ({ ...prev, password: e.target.value }))}
                        placeholder="Enter password"
                      />
                    </div>
                  </div>
                )}

                {/* OAuth2 */}
                {formData.authConfig?.type === 'oauth2' && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <Label htmlFor="clientId">Client ID *</Label>
                        <Input
                          id="clientId"
                          value={authCredentials.clientId}
                          onChange={(e) => setAuthCredentials(prev => ({ ...prev, clientId: e.target.value }))}
                          placeholder="Enter client ID"
                        />
                      </div>
                      <div>
                        <Label htmlFor="clientSecret">Client Secret *</Label>
                        <Input
                          id="clientSecret"
                          type="password"
                          value={authCredentials.clientSecret}
                          onChange={(e) => setAuthCredentials(prev => ({ ...prev, clientSecret: e.target.value }))}
                          placeholder="Enter client secret"
                        />
                      </div>
                    </div>
                    <div>
                      <Label htmlFor="tokenUrl">Token URL *</Label>
                      <Input
                        id="tokenUrl"
                        value={authCredentials.tokenUrl}
                        onChange={(e) => setAuthCredentials(prev => ({ ...prev, tokenUrl: e.target.value }))}
                        placeholder="https://api.example.com/oauth/token"
                      />
                    </div>
                    <div>
                      <Label htmlFor="scope">Scope (optional)</Label>
                      <Input
                        id="scope"
                        value={authCredentials.scope}
                        onChange={(e) => setAuthCredentials(prev => ({ ...prev, scope: e.target.value }))}
                        placeholder="read:users"
                      />
                    </div>
                  </div>
                )}

                {/* Custom Headers */}
                {formData.authConfig?.type === 'custom' && (
                  <div>
                    <Label htmlFor="customHeaders">Custom Headers (JSON) *</Label>
                    <Textarea
                      id="customHeaders"
                      value={authCredentials.customHeaders}
                      onChange={(e) => setAuthCredentials(prev => ({ ...prev, customHeaders: e.target.value }))}
                      placeholder='{"X-Custom-Auth": "token", "X-Client-ID": "12345"}'
                      rows={4}
                    />
                  </div>
                )}
              </TabsContent>

              <TabsContent value="advanced" className="space-y-4">
                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label htmlFor="dataPath">Data Path (JSONPath)</Label>
                    <Input
                      id="dataPath"
                      value={formData.dataPath || ''}
                      onChange={(e) => setFormData(prev => ({ ...prev, dataPath: e.target.value }))}
                      placeholder="data.users"
                    />
                  </div>
                  
                  <div>
                    <Label htmlFor="responseFormat">Response Format</Label>
                    <Select 
                      value={formData.expectedResponseFormat} 
                      onValueChange={(value) => setFormData(prev => ({ ...prev, expectedResponseFormat: value as any }))}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="json">JSON</SelectItem>
                        <SelectItem value="xml">XML</SelectItem>
                        <SelectItem value="csv">CSV</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-4">
                  <div>
                    <Label htmlFor="valueField">Value Field</Label>
                    <Input
                      id="valueField"
                      value={formData.valueField || ''}
                      onChange={(e) => setFormData(prev => ({ ...prev, valueField: e.target.value }))}
                      placeholder="id"
                    />
                  </div>
                  
                  <div>
                    <Label htmlFor="labelField">Label Field</Label>
                    <Input
                      id="labelField"
                      value={formData.labelField || ''}
                      onChange={(e) => setFormData(prev => ({ ...prev, labelField: e.target.value }))}
                      placeholder="name"
                    />
                  </div>
                </div>
              </TabsContent>
            </Tabs>

            <div className="flex justify-end space-x-2">
              <Button variant="outline" onClick={() => setIsDialogOpen(false)}>
                Cancel
              </Button>
              <Button onClick={handleSaveDataSource}>
                Save Data Source
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </div>

      {/* Data Sources List */}
      <div className="grid gap-4">
        {dataSources.map((dataSource) => (
          <Card key={dataSource.id} className="w-full">
            <CardHeader className="pb-3">
              <div className="flex justify-between items-start">
                <div>
                  <CardTitle className="text-base flex items-center gap-2">
                    {getAuthIcon(dataSource.authConfig.type)}
                    {dataSource.name}
                  </CardTitle>
                  <CardDescription className="text-sm">
                    {dataSource.description || dataSource.url}
                  </CardDescription>
                </div>
                
                <div className="flex items-center gap-2">
                  <Badge variant="outline" className="text-xs">
                    {dataSource.authConfig.type.toUpperCase()}
                  </Badge>
                  <Badge variant="outline" className="text-xs">
                    {dataSource.method}
                  </Badge>
                </div>
              </div>
            </CardHeader>
            
            <CardContent className="pt-0">
              <div className="flex justify-between items-center">
                <div className="flex items-center gap-2">
                  {testResults[dataSource.id!] && (
                    <div className="flex items-center gap-1">
                      {testResults[dataSource.id!].success ? (
                        <CheckCircle2 className="h-4 w-4 text-green-500" />
                      ) : (
                        <AlertCircle className="h-4 w-4 text-red-500" />
                      )}
                      <span className="text-xs text-muted-foreground">
                        {testResults[dataSource.id!].success 
                          ? `${testResults[dataSource.id!].totalRecords} records` 
                          : 'Test failed'
                        }
                      </span>
                    </div>
                  )}
                </div>
                
                <div className="flex gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => handleTestDataSource(dataSource)}
                  >
                    <TestTube className="h-4 w-4 mr-1" />
                    Test
                  </Button>
                  
                  {onDataSourceSelect && (
                    <Button
                      size="sm"
                      onClick={() => onDataSourceSelect(dataSource)}
                    >
                      Select
                    </Button>
                  )}
                  
                  <Button
                    size="sm"
                    variant="destructive"
                    onClick={() => handleDeleteDataSource(dataSource.id!)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            </CardContent>
          </Card>
        ))}
        
        {dataSources.length === 0 && !loading && (
          <Card>
            <CardContent className="py-8 text-center">
              <p className="text-muted-foreground">
                No data sources configured. Add your first secure API integration.
              </p>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
};

export default SecureDataSourceManager;
