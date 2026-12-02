import React, { useState, useCallback, useEffect, useMemo } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { Progress } from "@/components/ui/progress";
import { WorkflowCanvas, WorkflowItem } from './WorkflowCanvas';
import { WorkflowSidebar } from './WorkflowSidebar';
import WorkflowErrorBoundary from './WorkflowErrorBoundary';
import { useToast } from '@/hooks/use-toast';
import { workflowService } from '@/services/WorkflowService';
import { itemsToDefinition, validateDefinition } from './hub/definitions';
import { BuilderActions } from './hub/BuilderActions';
import { RunOnTicketDialog } from './hub/RunDialogs';
import { isSavedId } from './hub/persist';
import { Save, Play, TestTube, Settings, Shield, Clock, CheckCircle, AlertTriangle, Zap, Building2, Users } from 'lucide-react';
import { getErrorMessage } from '@/lib/form-errors';

interface EnhancedWorkflowBuilderProps {
  initialWorkflow?: any;
  /** May return the saved workflow so Run can target it. */
  onSave: (workflow: any) => void | Promise<any>;
}

// Enterprise validation rules for advanced workflows
const advancedWorkflowValidationRules = {
  maxComponents: 100,
  maxConnections: 200,
  maxConditionDepth: 15,
  maxExecutionTime: 300, // 5 minutes
  requiredFields: ['name', 'description', 'trigger'],
  supportedTriggers: ['ticket_created', 'ticket_updated', 'time_based', 'manual', 'api_trigger', 'webhook'],
};

export const EnhancedWorkflowBuilder: React.FC<EnhancedWorkflowBuilderProps> = ({
  initialWorkflow = null,
  onSave
}) => {
  const { toast } = useToast();
  const [workflowName, setWorkflowName] = useState(initialWorkflow?.name || "");
  const [workflowDescription, setWorkflowDescription] = useState(initialWorkflow?.description || "");
  const [workflowItems, setWorkflowItems] = useState<WorkflowItem[]>(initialWorkflow?.items || []);
  const [isExecuting, setIsExecuting] = useState(false);
  const [isActive, setIsActive] = useState(initialWorkflow?.isActive ?? true);
  const [priority, setPriority] = useState(initialWorkflow?.priority || 'medium');
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [isSaving, setIsSaving] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [testResults, setTestResults] = useState<any>(null);
  const [savedId, setSavedId] = useState<string | null>(isSavedId(initialWorkflow?.id) ? initialWorkflow.id : null);
  const [runOpen, setRunOpen] = useState(false);
  const definition = useMemo(() => itemsToDefinition(workflowItems as any, 'enhanced', { priority }), [workflowItems, priority]);
  const [workflowStats, setWorkflowStats] = useState({
    complexity: 'low' as 'low' | 'medium' | 'high',
    estimatedTime: 0,
    nodeCount: 0,
    connectionCount: 0
  });

  // Calculate workflow metrics in real-time
  useEffect(() => {
    const nodeCount = workflowItems.length;
    const connectionCount = workflowItems.reduce((acc, item) => acc + (item.connections?.length || 0), 0);
    
    // Calculate complexity based on structure
    let complexity: 'low' | 'medium' | 'high' = 'low';
    if (nodeCount > 20 || connectionCount > 30) complexity = 'high';
    else if (nodeCount > 10 || connectionCount > 15) complexity = 'medium';
    
    // Estimate execution time
    const estimatedTime = Math.max(
      2, // Minimum 2 seconds
      nodeCount * 0.5 + connectionCount * 0.2
    );

    setWorkflowStats({
      complexity,
      estimatedTime: Math.round(estimatedTime),
      nodeCount,
      connectionCount
    });
  }, [workflowItems]);

  // Enterprise-level validation
  const validateAdvancedWorkflow = useCallback(() => {
    const errors: string[] = [];
    
    // Basic validations
    if (!workflowName.trim()) {
      errors.push("Workflow name is required");
    }
    if (workflowName.length > 100) {
      errors.push("Workflow name must be less than 100 characters");
    }
    if (!workflowDescription.trim()) {
      errors.push("Workflow description is required");
    }
    if (workflowItems.length === 0) {
      errors.push("At least one workflow component is required");
    }
    
    // Advanced validations
    if (workflowItems.length > advancedWorkflowValidationRules.maxComponents) {
      errors.push(`Maximum ${advancedWorkflowValidationRules.maxComponents} components allowed`);
    }
    
    // Circular connections would never finish (loops belong in a loop node)
    if (detectCycles(workflowItems)) {
      errors.push("Circular dependencies detected in workflow");
    }

    // Check for trigger node
    const triggerNodes = workflowItems.filter(item => item.type === 'TRIGGER');
    if (triggerNodes.length === 0) {
      errors.push("At least one trigger node is required");
    }
    if (triggerNodes.length > 3) {
      errors.push("Maximum 3 trigger nodes allowed");
    }
    
    // Check for orphaned nodes (no connections)
    if (workflowItems.length > 1) {
      const connectedNodes = new Set<string>();
      workflowItems.forEach(item => {
        if (item.connections) {
          item.connections.forEach(connectionId => {
            connectedNodes.add(connectionId);
            connectedNodes.add(item.id);
          });
        }
      });
      
      const orphanedNodes = workflowItems.filter(item => !connectedNodes.has(item.id));
      if (orphanedNodes.length > 0) {
        errors.push(`${orphanedNodes.length} nodes are not connected to the workflow`);
      }
    }
    
    // Validate individual nodes
    workflowItems.forEach((item, index) => {
      if (item.type === 'CONDITION') {
        if (!item.data?.field || !item.data?.operator) {
          errors.push(`Condition node ${index + 1}: Field and operator are required`);
        }
      }
      
      if (item.type === 'ACTION') {
        if (!item.data?.actionType) {
          errors.push(`Action node ${index + 1}: Action type is required`);
        }
      }
      
      if (item.type === 'NOTIFICATION') {
        if (!item.data?.notificationType || !item.data?.recipient) {
          errors.push(`Notification node ${index + 1}: Type and recipient are required`);
        }
      }
    });
    
    // Settings of every step as the engine will read them (valid values, addresses, numbers)
    if (errors.length === 0 && workflowItems.length > 0) {
      errors.push(...validateDefinition(itemsToDefinition(workflowItems as any, 'enhanced') as any));
    }

    setValidationErrors(errors);
    return errors.length === 0;
  }, [workflowName, workflowDescription, workflowItems]);

  // Auto-validate on changes
  useEffect(() => {
    validateAdvancedWorkflow();
  }, [validateAdvancedWorkflow]);

  const handleSave = useCallback(async () => {
    if (!validateAdvancedWorkflow()) {
      toast({
        title: "Validation Failed",
        description: "Please fix the validation errors before saving",
        variant: "destructive"
      });
      return;
    }

    setIsSaving(true);
    try {
      const workflow = {
        id: initialWorkflow?.id || `adv-wf-${Date.now()}`,
        name: workflowName,
        description: workflowDescription,
        isActive,
        priority,
        type: 'advanced',
        items: workflowItems,
        definition,
        version: (initialWorkflow?.version || 0) + 1,
        lastModified: new Date().toISOString(),
        metadata: {
          complexity: workflowStats.complexity,
          estimatedExecutionTime: workflowStats.estimatedTime,
          nodeCount: workflowStats.nodeCount,
          connectionCount: workflowStats.connectionCount,
          lastTested: testResults?.timestamp,
          builderType: 'enhanced'
        }
      };
      
      const saved = await onSave(workflow);
      if (saved && isSavedId(saved.id)) setSavedId(saved.id);
      
      toast({
        title: "Advanced Workflow Saved",
        description: "Your enterprise workflow has been saved successfully",
      });
    } catch (error) {
      toast({
        title: "Save Failed",
        description: "Failed to save workflow. Please try again.",
        variant: "destructive"
      });
    } finally {
      setIsSaving(false);
    }
  }, [workflowName, workflowDescription, workflowItems, isActive, priority, workflowStats, testResults, initialWorkflow, definition, onSave, validateAdvancedWorkflow, toast]);

  /** Run for real: save the current canvas first, then ask which ticket to run it on. */
  const handleExecute = useCallback(async () => {
    if (!validateAdvancedWorkflow()) {
      toast({
        title: "Cannot run yet",
        description: "Fix the problems listed under Validation first",
        variant: "destructive"
      });
      return;
    }
    setIsExecuting(true);
    try {
      const saved = await onSave({
        id: initialWorkflow?.id, name: workflowName, description: workflowDescription, isActive, priority, type: 'advanced',
        items: workflowItems, definition, metadata: { builderType: 'enhanced' }
      });
      const id = saved && isSavedId(saved.id) ? saved.id : savedId;
      if (id) { setSavedId(id); setRunOpen(true); }
      else toast({ title: "Saved", description: "Open the workflow from the list to run it." });
    } catch (error) {
      toast({
        title: "Could not run the workflow",
        description: getErrorMessage(error, "Saving before the run failed"),
        variant: "destructive"
      });
    } finally {
      setIsExecuting(false);
    }
  }, [validateAdvancedWorkflow, toast, onSave, initialWorkflow, workflowName, workflowDescription, isActive, priority, workflowItems, definition, savedId]);

  /** Test run on the real engine: every step reports what it would do, nothing is changed. */
  const handleTest = async () => {
    if (!validateAdvancedWorkflow()) {
      toast({
        title: "Cannot test yet",
        description: "Fix the problems listed under Validation first",
        variant: "destructive"
      });
      return;
    }

    setIsTesting(true);
    try {
      const out = await workflowService.testWorkflow({ definition, workflowId: savedId || undefined }, { sampleTicket: {} });
      const ran = out.steps.filter((st) => st.status === 'would_run').length;
      const results = {
        timestamp: new Date().toISOString(),
        status: out.success ? 'passed' : 'failed',
        executionTime: out.durationMs,
        nodesExecuted: ran,
        connectionsTraversed: Math.max(0, ran - 1),
        coverage: out.steps.length ? Math.round((ran / out.steps.length) * 100) : 0,
        suggestions: [
          ...(out.error ? [out.error] : []),
          ...out.issues.map((i) => i.message),
          ...(out.steps.some((st) => st.status === 'skipped') ? ['Some steps were skipped because their branch was not taken for the sample ticket'] : [])
        ]
      };
      setTestResults(results);
      toast({
        title: out.success ? "Test passed" : "Test found a problem",
        description: out.success ? `${ran} of ${out.steps.length} steps would run (${results.executionTime} ms)` : (out.error || 'See the details below'),
        variant: out.success ? undefined : "destructive"
      });
    } catch (error) {
      toast({
        title: "Test failed",
        description: getErrorMessage(error, "The engine could not test this workflow"),
        variant: "destructive"
      });
    } finally {
      setIsTesting(false);
    }
  };

  return (
    <div className="space-y-6">
      <Tabs defaultValue="design" className="w-full">
        <TabsList className="grid w-full grid-cols-5">
          <TabsTrigger value="design">Design</TabsTrigger>
          <TabsTrigger value="configuration">Configuration</TabsTrigger>
          <TabsTrigger value="validation">Validation</TabsTrigger>
          <TabsTrigger value="testing">Testing</TabsTrigger>
          <TabsTrigger value="metrics">Metrics</TabsTrigger>
        </TabsList>

        <TabsContent value="design" className="space-y-4">
          <Card>
            <CardHeader>
              <div className="flex flex-wrap justify-between items-center gap-3">
                <div>
                  <CardTitle className="flex items-center gap-2">
                    <Building2 className="h-5 w-5" />
                    Enterprise Workflow Designer
                  </CardTitle>
                  <p className="text-sm text-muted-foreground mt-1">
                    Build complex automation workflows with advanced visual canvas
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant="outline" className="text-xs">
                    {workflowStats.nodeCount} nodes
                  </Badge>
                  <Badge variant="outline" className="text-xs">
                    {workflowStats.connectionCount} connections
                  </Badge>
                  <Badge 
                    variant={workflowStats.complexity === 'high' ? 'destructive' : workflowStats.complexity === 'medium' ? 'secondary' : 'default'}
                    className="text-xs"
                  >
                    {workflowStats.complexity} complexity
                  </Badge>
                </div>
              </div>
            </CardHeader>
          </Card>

          {/* Main Workflow Designer */}
          <div className="flex-1 flex bg-background rounded-lg border overflow-x-auto overflow-y-hidden min-h-[600px] [&>*:last-child]:min-w-[480px]">
            <WorkflowSidebar />
            <div className="flex-1">
              <WorkflowErrorBoundary>
                <WorkflowCanvas
                  workflowItems={workflowItems}
                  setWorkflowItems={setWorkflowItems}
                  onSave={handleSave}
                  onExecute={handleExecute}
                  isExecuting={isExecuting}
                />
              </WorkflowErrorBoundary>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="configuration" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Settings className="h-5 w-5" />
                Advanced Configuration
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label htmlFor="workflow-name">Workflow Name *</Label>
                  <Input
                    id="workflow-name"
                    value={workflowName}
                    onChange={(e) => setWorkflowName(e.target.value)}
                    placeholder="Enter workflow name"
                    maxLength={100}
                  />
                  <div className="text-xs text-muted-foreground mt-1">
                    {workflowName.length}/100 characters
                  </div>
                </div>
                
                <div>
                  <Label htmlFor="priority">Priority Level</Label>
                  <select 
                    id="priority"
                    value={priority} 
                    onChange={(e) => setPriority(e.target.value)}
                    className="w-full p-2 border rounded-md"
                  >
                    <option value="low">Low Priority</option>
                    <option value="medium">Medium Priority</option>
                    <option value="high">High Priority</option>
                    <option value="critical">Critical Priority</option>
                  </select>
                </div>
              </div>
              
              <div>
                <Label htmlFor="workflow-description">Description *</Label>
                <Textarea
                  id="workflow-description"
                  value={workflowDescription}
                  onChange={(e) => setWorkflowDescription(e.target.value)}
                  placeholder="Describe the advanced workflow purpose and logic"
                  rows={4}
                  maxLength={1000}
                />
                <div className="text-xs text-muted-foreground mt-1">
                  {workflowDescription.length}/1000 characters
                </div>
              </div>
              
              <div className="flex items-center space-x-2">
                <Switch
                  id="workflow-active"
                  checked={isActive}
                  onCheckedChange={setIsActive}
                />
                <Label htmlFor="workflow-active">Active Workflow</Label>
                <span className="text-sm text-muted-foreground">
                  {isActive ? 'Workflow will execute automatically' : 'Workflow is disabled'}
                </span>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="validation" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Shield className="h-5 w-5" />
                Enterprise Validation
              </CardTitle>
            </CardHeader>
            <CardContent>
              {validationErrors.length === 0 ? (
                <div className="flex items-center gap-2 text-green-600">
                  <CheckCircle className="h-5 w-5" />
                  <span>All enterprise validation checks passed</span>
                </div>
              ) : (
                <div className="space-y-2">
                  {validationErrors.map((error, index) => (
                    <div key={index} className="flex items-start gap-2 text-red-600">
                      <AlertTriangle className="h-4 w-4 mt-0.5" />
                      <span className="text-sm">{error}</span>
                    </div>
                  ))}
                </div>
              )}
              
              <div className="mt-6 pt-4 border-t">
                <h4 className="font-medium mb-3">Workflow Quality Score</h4>
                <div className="space-y-3">
                  <div>
                    <div className="flex justify-between text-sm mb-1">
                      <span>Structure Quality</span>
                      <span>{validationErrors.length === 0 ? '100%' : '75%'}</span>
                    </div>
                    <Progress value={validationErrors.length === 0 ? 100 : 75} className="h-2" />
                  </div>
                  <div>
                    <div className="flex justify-between text-sm mb-1">
                      <span>Configuration Completeness</span>
                      <span>{workflowName && workflowDescription ? '100%' : '50%'}</span>
                    </div>
                    <Progress value={workflowName && workflowDescription ? 100 : 50} className="h-2" />
                  </div>
                  <div>
                    <div className="flex justify-between text-sm mb-1">
                      <span>Enterprise Readiness</span>
                      <span>{validationErrors.length === 0 && workflowItems.length > 0 ? '100%' : '60%'}</span>
                    </div>
                    <Progress value={validationErrors.length === 0 && workflowItems.length > 0 ? 100 : 60} className="h-2" />
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="testing" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <TestTube className="h-5 w-5" />
                Advanced Testing Suite
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex gap-2">
                <Button 
                  onClick={handleTest} 
                  disabled={isTesting || validationErrors.length > 0}
                  className="flex items-center gap-2"
                >
                  {isTesting ? (
                    <Clock className="h-4 w-4 animate-spin" />
                  ) : (
                    <Play className="h-4 w-4" />
                  )}
                  {isTesting ? 'Testing' : 'Run test on the engine'}
                </Button>
              </div>
              <BuilderActions getDefinition={() => definition} workflowId={savedId} workflowName={workflowName} />
              
              {testResults && (
                <Card className="bg-muted/50">
                  <CardContent className="pt-4">
                    <div className="space-y-3">
                      <div className="flex items-center gap-2">
                        <Badge variant={testResults.status === 'passed' ? 'default' : 'destructive'}>
                          {testResults.status}
                        </Badge>
                        <Badge variant="outline">{testResults.coverage}% coverage</Badge>
                        <span className="text-sm text-muted-foreground">
                          {new Date(testResults.timestamp).toLocaleString()}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-4 text-sm">
                        <div>Execution Time: {testResults.executionTime}ms</div>
                        <div>Nodes Executed: {testResults.nodesExecuted}</div>
                        <div>Connections Traversed: {testResults.connectionsTraversed}</div>
                        <div>Test Coverage: {testResults.coverage}%</div>
                      </div>
                      
                      {testResults.suggestions && testResults.suggestions.length > 0 && (
                        <div className="mt-3 p-3 bg-blue-50 rounded">
                          <h5 className="font-medium text-sm mb-2">Optimization Suggestions:</h5>
                          <ul className="text-sm space-y-1">
                            {testResults.suggestions.map((suggestion: string, index: number) => (
                              <li key={index} className="flex items-start gap-1">
                                <span className="text-blue-600">•</span>
                                <span>{suggestion}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  </CardContent>
                </Card>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="metrics" className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <Card>
              <CardContent className="pt-6">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium text-muted-foreground">Complexity</p>
                    <p className="text-2xl font-bold capitalize">{workflowStats.complexity}</p>
                  </div>
                  <Zap className="h-8 w-8 text-muted-foreground" />
                </div>
              </CardContent>
            </Card>
            
            <Card>
              <CardContent className="pt-6">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium text-muted-foreground">Est. Runtime</p>
                    <p className="text-2xl font-bold">{workflowStats.estimatedTime}s</p>
                  </div>
                  <Clock className="h-8 w-8 text-muted-foreground" />
                </div>
              </CardContent>
            </Card>
            
            <Card>
              <CardContent className="pt-6">
                <div className="flex items-center justify-between">
                  <div>
                    <p className="text-sm font-medium text-muted-foreground">Components</p>
                    <p className="text-2xl font-bold">{workflowStats.nodeCount}</p>
                  </div>
                  <Users className="h-8 w-8 text-muted-foreground" />
                </div>
              </CardContent>
            </Card>
          </div>
          
          <Card>
            <CardHeader>
              <CardTitle>Performance Metrics</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-4">
                <div>
                  <div className="flex justify-between text-sm mb-2">
                    <span>Resource Usage</span>
                    <span>{Math.min(100, workflowStats.nodeCount * 2)}%</span>
                  </div>
                  <Progress value={Math.min(100, workflowStats.nodeCount * 2)} />
                </div>
                
                <div>
                  <div className="flex justify-between text-sm mb-2">
                    <span>Scalability Score</span>
                    <span>{Math.max(0, 100 - workflowStats.nodeCount)}%</span>
                  </div>
                  <Progress value={Math.max(0, 100 - workflowStats.nodeCount)} />
                </div>
                
                <div>
                  <div className="flex justify-between text-sm mb-2">
                    <span>Maintainability</span>
                    <span>{workflowStats.complexity === 'low' ? 100 : workflowStats.complexity === 'medium' ? 75 : 50}%</span>
                  </div>
                  <Progress value={workflowStats.complexity === 'low' ? 100 : workflowStats.complexity === 'medium' ? 75 : 50} />
                </div>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <RunOnTicketDialog open={runOpen} onOpenChange={setRunOpen} workflowId={savedId} workflowName={workflowName} />

      <div className="flex justify-end space-x-2 pt-4 border-t">
        <Button variant="outline" onClick={handleTest} disabled={isTesting || validationErrors.length > 0}>
          <TestTube className="h-4 w-4 mr-2" />
          Test workflow
        </Button>
        <Button onClick={handleSave} disabled={!workflowName || workflowItems.length === 0 || isSaving || validationErrors.length > 0}>
          {isSaving ? (
            <>
              <Clock className="h-4 w-4 mr-2 animate-spin" />
              Saving...
            </>
          ) : (
            <>
              <Save className="h-4 w-4 mr-2" />
              Save Enterprise Workflow
            </>
          )}
        </Button>
      </div>
    </div>
  );
};


/** Restored from the original Enhanced builder: a connection that leads back to an earlier step is flagged. */
export function detectCycles(items: Array<{ id: string; connections?: string[] }>): boolean {
  const adjacency = new Map<string, string[]>();
  items.forEach((item) => adjacency.set(item.id, item.connections || []));
  const visited = new Set<string>();
  const stack = new Set<string>();

  const visit = (id: string): boolean => {
    if (stack.has(id)) return true;
    if (visited.has(id)) return false;
    visited.add(id);
    stack.add(id);
    for (const next of adjacency.get(id) || []) if (visit(next)) return true;
    stack.delete(id);
    return false;
  };

  return items.some((item) => !visited.has(item.id) && visit(item.id));
}
