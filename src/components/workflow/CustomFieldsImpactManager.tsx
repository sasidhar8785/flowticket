import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { useToast } from '@/hooks/use-toast';
import { 
  Settings, AlertTriangle, Trash2, Plus, Save, Layers, Workflow, 
  Database, RefreshCw, CheckCircle, XCircle, Info, Zap 
} from 'lucide-react';

interface CustomField {
  id: string;
  name: string;
  type: 'text' | 'number' | 'date' | 'select' | 'multi-select' | 'boolean' | 'textarea' | 'email';
  category: string;
  isActive: boolean;
  options?: string[];
  usedInWorkflows: number;
  usedInTickets: number;
  lastModified: string;
}

interface ImpactAnalysis {
  fieldName: string;
  workflowsAffected: Array<{
    id: string;
    name: string;
    type: 'basic' | 'advanced';
    impact: 'high' | 'medium' | 'low';
  }>;
  ticketsAffected: number;
  recommendations: string[];
}

/**
 * Custom Fields Impact Management
 * QA Requirements:
 * - Show impact analysis before field modifications
 * - Handle field removal with migration strategies
 * - Update workflows automatically when fields change
 * - Maintain data integrity across system
 */
const CustomFieldsImpactManager = () => {
  const { toast } = useToast();
  const [customFields, setCustomFields] = useState<CustomField[]>([
    {
      id: 'cf-1',
      name: 'Priority Level',
      type: 'select',
      category: 'Support',
      isActive: true,
      options: ['Low', 'Medium', 'High', 'Critical'],
      usedInWorkflows: 5,
      usedInTickets: 1250,
      lastModified: '2024-01-15'
    },
    {
      id: 'cf-2',
      name: 'Customer Segment',
      type: 'select',
      category: 'Business',
      isActive: true,
      options: ['Enterprise', 'SMB', 'Individual'],
      usedInWorkflows: 3,
      usedInTickets: 890,
      lastModified: '2024-01-10'
    },
    {
      id: 'cf-3',
      name: 'Resolution Notes',
      type: 'textarea',
      category: 'Support',
      isActive: true,
      usedInWorkflows: 2,
      usedInTickets: 456,
      lastModified: '2024-01-08'
    }
  ]);

  const [selectedField, setSelectedField] = useState<CustomField | null>(null);
  const [impactAnalysis, setImpactAnalysis] = useState<ImpactAnalysis | null>(null);
  const [showImpactDialog, setShowImpactDialog] = useState(false);
  const [loading, setLoading] = useState(false);

  const performImpactAnalysis = async (fieldName: string) => {
    setLoading(true);
    try {
      // Simulate API call for impact analysis
      await new Promise(resolve => setTimeout(resolve, 1000));
      
      // Mock impact analysis data
      const analysis: ImpactAnalysis = {
        fieldName,
        workflowsAffected: [
          {
            id: 'wf-1',
            name: 'Priority Based Assignment',
            type: 'basic',
            impact: 'high'
          },
          {
            id: 'wf-2',
            name: 'Customer Escalation Flow',
            type: 'advanced',
            impact: 'medium'
          }
        ],
        ticketsAffected: customFields.find(f => f.name === fieldName)?.usedInTickets || 0,
        recommendations: [
          'Update workflow conditions to use alternative fields',
          'Migrate existing ticket data to new field structure',
          'Create backup of current field configuration',
          'Test workflows after field modification'
        ]
      };
      
      setImpactAnalysis(analysis);
      setShowImpactDialog(true);
    } catch (error) {
      toast({
        title: "Analysis Failed",
        description: "Could not perform impact analysis. Please try again.",
        variant: "destructive"
      });
    } finally {
      setLoading(false);
    }
  };

  const handleFieldRemoval = async (fieldId: string) => {
    const field = customFields.find(f => f.id === fieldId);
    if (!field) return;

    if (field.usedInWorkflows > 0 || field.usedInTickets > 0) {
      await performImpactAnalysis(field.name);
      return;
    }

    // Direct removal for unused fields
    setCustomFields(prev => prev.filter(f => f.id !== fieldId));
    toast({
      title: "Field Removed",
      description: `Custom field "${field.name}" has been removed successfully.`,
    });
  };

  const executeFieldRemoval = async () => {
    if (!selectedField || !impactAnalysis) return;

    setLoading(true);
    try {
      // Simulate field removal with migration
      await new Promise(resolve => setTimeout(resolve, 2000));
      
      // Remove field from state
      setCustomFields(prev => prev.filter(f => f.id !== selectedField.id));
      
      toast({
        title: "Field Removed Successfully",
        description: `${selectedField.name} has been removed and workflows have been updated.`,
      });
      
      setShowImpactDialog(false);
      setSelectedField(null);
      setImpactAnalysis(null);
    } catch (error) {
      toast({
        title: "Removal Failed",
        description: "Failed to remove field. Please try again.",
        variant: "destructive"
      });
    } finally {
      setLoading(false);
    }
  };

  const handleFieldStatusToggle = async (fieldId: string, isActive: boolean) => {
    const field = customFields.find(f => f.id === fieldId);
    if (!field) return;

    if (!isActive && (field.usedInWorkflows > 0 || field.usedInTickets > 0)) {
      setSelectedField(field);
      await performImpactAnalysis(field.name);
      return;
    }

    setCustomFields(prev => prev.map(f => 
      f.id === fieldId ? { ...f, isActive } : f
    ));

    toast({
      title: isActive ? "Field Activated" : "Field Deactivated",
      description: `${field.name} has been ${isActive ? 'activated' : 'deactivated'}.`,
    });
  };

  return (
    <div className="page-wide py-2">
      <div className="flex justify-between items-center mb-6">
        <div>
          <h1 className="text-3xl font-bold flex items-center gap-2">
            <Database className="h-8 w-8" />
            Custom Fields Impact Manager
          </h1>
          <p className="text-muted-foreground mt-2">
            Monitor and manage the impact of custom field changes on workflows and tickets.
          </p>
        </div>
        <Button variant="outline" onClick={() => window.location.reload()}>
          <RefreshCw className="h-4 w-4 mr-2" />
          Refresh Analysis
        </Button>
      </div>

      <Tabs defaultValue="fields" className="w-full">
        <TabsList className="grid w-full grid-cols-3">
          <TabsTrigger value="fields">Custom Fields</TabsTrigger>
          <TabsTrigger value="impact">Impact Analysis</TabsTrigger>
          <TabsTrigger value="migration">Migration Tools</TabsTrigger>
        </TabsList>
        
        <TabsContent value="fields" className="space-y-6">
          <Alert>
            <Info className="h-4 w-4" />
            <AlertDescription>
              Modifying or removing custom fields that are used in workflows or tickets requires careful consideration. 
              Impact analysis will be performed automatically.
            </AlertDescription>
          </Alert>

          <div className="grid gap-4">
            {customFields.map((field) => (
              <Card key={field.id} className="relative">
                <CardHeader>
                  <div className="flex justify-between items-start">
                    <div className="flex-1">
                      <CardTitle className="text-lg flex items-center gap-2">
                        <Database className="h-4 w-4" />
                        {field.name}
                        <Badge variant={field.isActive ? "default" : "secondary"}>
                          {field.isActive ? "Active" : "Inactive"}
                        </Badge>
                        <Badge variant="outline">
                          {field.type}
                        </Badge>
                      </CardTitle>
                      <p className="text-sm text-muted-foreground mt-1">
                        Category: {field.category} • Last modified: {field.lastModified}
                      </p>
                    </div>
                    <div className="flex items-center space-x-2">
                      <Switch
                        checked={field.isActive}
                        onCheckedChange={(isActive) => handleFieldStatusToggle(field.id, isActive)}
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setSelectedField(field);
                          performImpactAnalysis(field.name);
                        }}
                      >
                        <Settings className="h-4 w-4" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleFieldRemoval(field.id)}
                        disabled={loading}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
                    <div>
                      <Label className="text-muted-foreground">Used in Workflows</Label>
                      <div className="flex items-center gap-1 mt-1">
                        <Workflow className="h-4 w-4" />
                        <span className="font-medium">{field.usedInWorkflows}</span>
                      </div>
                    </div>
                    <div>
                      <Label className="text-muted-foreground">Used in Tickets</Label>
                      <div className="flex items-center gap-1 mt-1">
                        <Layers className="h-4 w-4" />
                        <span className="font-medium">{field.usedInTickets}</span>
                      </div>
                    </div>
                    <div>
                      <Label className="text-muted-foreground">Impact Level</Label>
                      <div className="flex items-center gap-1 mt-1">
                        {field.usedInWorkflows > 3 ? (
                          <>
                            <AlertTriangle className="h-4 w-4 text-red-500" />
                            <span className="font-medium text-red-500">High</span>
                          </>
                        ) : field.usedInWorkflows > 0 ? (
                          <>
                            <AlertTriangle className="h-4 w-4 text-yellow-500" />
                            <span className="font-medium text-yellow-500">Medium</span>
                          </>
                        ) : (
                          <>
                            <CheckCircle className="h-4 w-4 text-green-500" />
                            <span className="font-medium text-green-500">Low</span>
                          </>
                        )}
                      </div>
                    </div>
                    <div>
                      <Label className="text-muted-foreground">Status</Label>
                      <div className="flex items-center gap-1 mt-1">
                        {field.isActive ? (
                          <>
                            <CheckCircle className="h-4 w-4 text-green-500" />
                            <span className="font-medium text-green-500">Active</span>
                          </>
                        ) : (
                          <>
                            <XCircle className="h-4 w-4 text-gray-500" />
                            <span className="font-medium text-gray-500">Inactive</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                  
                  {field.options && (
                    <div className="mt-4">
                      <Label className="text-muted-foreground text-sm">Options:</Label>
                      <div className="flex flex-wrap gap-1 mt-1">
                        {field.options.map((option) => (
                          <Badge key={option} variant="outline" className="text-xs">
                            {option}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  )}
                </CardContent>
              </Card>
            ))}
          </div>
        </TabsContent>
        
        <TabsContent value="impact" className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Field Impact Analysis</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-muted-foreground">
                Select a custom field from the fields tab to view its impact analysis and modification options.
              </p>
            </CardContent>
          </Card>
        </TabsContent>
        
        <TabsContent value="migration" className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle>Migration Tools</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-muted-foreground">
                Tools for migrating data and updating workflows when custom fields are modified or removed.
              </p>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Impact Analysis Dialog */}
      <Dialog open={showImpactDialog} onOpenChange={setShowImpactDialog}>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5" />
              Impact Analysis: {impactAnalysis?.fieldName}
            </DialogTitle>
          </DialogHeader>
          
          {impactAnalysis && (
            <div className="space-y-6">
              <Alert>
                <AlertTriangle className="h-4 w-4" />
                <AlertDescription>
                  This field is currently being used. Modifying or removing it will impact existing workflows and tickets.
                </AlertDescription>
              </Alert>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <Card>
                  <CardHeader>
                    <CardTitle className="text-lg">Affected Workflows</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="space-y-3">
                      {impactAnalysis.workflowsAffected.map((workflow) => (
                        <div key={workflow.id} className="flex justify-between items-center p-3 border rounded">
                          <div>
                            <div className="font-medium">{workflow.name}</div>
                            <div className="text-sm text-muted-foreground">{workflow.type} workflow</div>
                          </div>
                          <Badge 
                            variant={workflow.impact === 'high' ? 'destructive' : 
                                    workflow.impact === 'medium' ? 'secondary' : 'default'}
                          >
                            {workflow.impact} impact
                          </Badge>
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle className="text-lg">Impact Summary</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="space-y-4">
                      <div>
                        <Label>Workflows Affected</Label>
                        <div className="text-2xl font-bold">{impactAnalysis.workflowsAffected.length}</div>
                      </div>
                      <div>
                        <Label>Tickets with Data</Label>
                        <div className="text-2xl font-bold">{impactAnalysis.ticketsAffected}</div>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </div>

              <Card>
                <CardHeader>
                  <CardTitle className="text-lg">Recommendations</CardTitle>
                </CardHeader>
                <CardContent>
                  <ul className="space-y-2">
                    {impactAnalysis.recommendations.map((rec, index) => (
                      <li key={index} className="flex items-start gap-2">
                        <CheckCircle className="h-4 w-4 mt-0.5 text-green-500" />
                        <span className="text-sm">{rec}</span>
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>

              <div className="flex justify-end space-x-2">
                <Button variant="outline" onClick={() => setShowImpactDialog(false)}>
                  Cancel
                </Button>
                <Button 
                  onClick={executeFieldRemoval} 
                  disabled={loading}
                  variant="destructive"
                >
                  {loading ? (
                    <>
                      <RefreshCw className="h-4 w-4 mr-2 animate-spin" />
                      Processing...
                    </>
                  ) : (
                    <>
                      <Trash2 className="h-4 w-4 mr-2" />
                      Remove Field & Migrate
                    </>
                  )}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default CustomFieldsImpactManager;
