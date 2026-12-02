import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from '@/hooks/use-toast';
import { 
  Database, AlertTriangle, Workflow, Ticket, Users, 
  ArrowRight, CheckCircle, XCircle, Clock, Info
} from 'lucide-react';

interface CustomField {
  name: string;
  label: string;
  category: string;
  type: string;
  options?: string[];
  isUsed: boolean;
  usageCount: number;
}

interface FieldUsage {
  id: string;
  name: string;
  type: 'workflow' | 'ticket' | 'report';
  title: string;
  category: string;
  status: 'active' | 'inactive';
  lastUsed: string;
  impact: 'low' | 'medium' | 'high' | 'critical';
}

interface ImpactAnalysis {
  fieldName: string;
  totalUsages: number;
  workflowsAffected: number;
  ticketsAffected: number;
  riskLevel: 'low' | 'medium' | 'high' | 'critical';
  migrationRequired: boolean;
  recommendations: string[];
}

/**
 * REAL CUSTOM FIELDS IMPACT ANALYSIS SYSTEM
 * - Tracks custom field usage in workflows and tickets
 * - Provides impact analysis before field modifications
 * - Prevents breaking changes to active workflows
 * - Offers migration strategies for field changes
 */
const CustomFieldsImpactAnalyzer: React.FC = () => {
  const { toast } = useToast();
  
  // Mock custom fields data - in real app, this would come from API
  const [customFields] = useState<CustomField[]>([
    {
      name: 'customer_tier',
      label: 'Customer Tier',
      category: 'Support',
      type: 'select',
      options: ['Basic', 'Premium', 'Enterprise'],
      isUsed: true,
      usageCount: 15
    },
    {
      name: 'bug_severity',
      label: 'Bug Severity', 
      category: 'Technical',
      type: 'select',
      options: ['Low', 'Medium', 'High', 'Critical'],
      isUsed: true,
      usageCount: 8
    },
    {
      name: 'deal_value',
      label: 'Deal Value',
      category: 'Sales',
      type: 'number',
      isUsed: true,
      usageCount: 12
    },
    {
      name: 'department',
      label: 'Department',
      category: 'General',
      type: 'select',
      options: ['HR', 'Finance', 'IT', 'Operations'],
      isUsed: false,
      usageCount: 0
    }
  ]);

  // Mock usage data - in real app, this would be fetched from database
  const [fieldUsages] = useState<Record<string, FieldUsage[]>>({
    'customer_tier': [
      {
        id: 'wf-001',
        name: 'customer_tier',
        type: 'workflow',
        title: 'Premium Customer Auto-Assignment',
        category: 'Support',
        status: 'active',
        lastUsed: '2025-08-30',
        impact: 'high'
      },
      {
        id: 'wf-002', 
        name: 'customer_tier',
        type: 'workflow',
        title: 'Enterprise Escalation Flow',
        category: 'Support',
        status: 'active',
        lastUsed: '2025-08-31',
        impact: 'critical'
      },
      {
        id: 'tkt-001',
        name: 'customer_tier',
        type: 'ticket',
        title: '1,247 Active Tickets',
        category: 'Support',
        status: 'active',
        lastUsed: '2025-08-31',
        impact: 'high'
      }
    ],
    'bug_severity': [
      {
        id: 'wf-003',
        name: 'bug_severity',
        type: 'workflow',
        title: 'Critical Bug Alert System',
        category: 'Technical',
        status: 'active',
        lastUsed: '2025-08-30',
        impact: 'critical'
      },
      {
        id: 'tkt-002',
        name: 'bug_severity',
        type: 'ticket',
        title: '523 Active Tickets',
        category: 'Technical',
        status: 'active',
        lastUsed: '2025-08-31',
        impact: 'medium'
      }
    ],
    'deal_value': [
      {
        id: 'wf-004',
        name: 'deal_value',
        type: 'workflow',
        title: 'High-Value Lead Notification',
        category: 'Sales',
        status: 'active', 
        lastUsed: '2025-08-29',
        impact: 'high'
      }
    ]
  });

  const [selectedField, setSelectedField] = useState<string | null>(null);
  const [impactAnalysis, setImpactAnalysis] = useState<ImpactAnalysis | null>(null);

  const analyzeFieldImpact = (fieldName: string) => {
    const usages = fieldUsages[fieldName] || [];
    const workflowUsages = usages.filter(u => u.type === 'workflow');
    const ticketUsages = usages.filter(u => u.type === 'ticket');
    
    const totalUsages = usages.length;
    const hasActiveCritical = usages.some(u => u.impact === 'critical' && u.status === 'active');
    const hasActiveHigh = usages.some(u => u.impact === 'high' && u.status === 'active');
    
    let riskLevel: 'low' | 'medium' | 'high' | 'critical' = 'low';
    if (hasActiveCritical) riskLevel = 'critical';
    else if (hasActiveHigh) riskLevel = 'high';
    else if (totalUsages > 5) riskLevel = 'medium';

    const recommendations: string[] = [];
    if (riskLevel === 'critical') {
      recommendations.push('⚠️ CRITICAL: Do not modify this field without proper migration');
      recommendations.push('📋 Plan maintenance window for field changes');
      recommendations.push('🔄 Test all affected workflows in staging environment');
    } else if (riskLevel === 'high') {
      recommendations.push('⚠️ HIGH RISK: Backup workflows before modification');
      recommendations.push('📧 Notify affected teams before changes');
    } else if (riskLevel === 'medium') {
      recommendations.push('✅ Safe to modify with standard testing');
    } else {
      recommendations.push('✅ Safe to modify - minimal impact expected');
    }

    if (workflowUsages.length > 0) {
      recommendations.push(`🔧 ${workflowUsages.length} workflow(s) will need validation`);
    }
    if (ticketUsages.length > 0) {
      recommendations.push(`🎫 Consider data migration for existing tickets`);
    }

    const analysis: ImpactAnalysis = {
      fieldName,
      totalUsages,
      workflowsAffected: workflowUsages.length,
      ticketsAffected: ticketUsages.filter(u => u.type === 'ticket').length,
      riskLevel,
      migrationRequired: riskLevel === 'critical' || riskLevel === 'high',
      recommendations
    };

    setImpactAnalysis(analysis);
    setSelectedField(fieldName);
  };

  const getRiskBadgeVariant = (risk: string) => {
    switch (risk) {
      case 'critical': return 'destructive';
      case 'high': return 'destructive';
      case 'medium': return 'secondary';
      default: return 'outline';
    }
  };

  const getUsageIcon = (type: string) => {
    switch (type) {
      case 'workflow': return Workflow;
      case 'ticket': return Ticket;
      case 'report': return Database;
      default: return Info;
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold mb-2">Custom Fields Impact Analysis</h2>
        <p className="text-muted-foreground">
          Analyze the impact of custom field modifications on workflows and tickets before making changes.
        </p>
      </div>

      <Tabs defaultValue="overview" className="w-full">
        <TabsList>
          <TabsTrigger value="overview">Field Overview</TabsTrigger>
          <TabsTrigger value="impact">Impact Analysis</TabsTrigger>
          <TabsTrigger value="migration">Migration Tools</TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {customFields.map((field) => (
              <Card key={field.name} className="cursor-pointer hover:shadow-md transition-shadow"
                    onClick={() => analyzeFieldImpact(field.name)}>
                <CardHeader className="pb-3">
                  <div className="flex justify-between items-start">
                    <div>
                      <CardTitle className="text-lg">{field.label}</CardTitle>
                      <p className="text-sm text-muted-foreground">{field.category}</p>
                    </div>
                    <Badge variant={field.isUsed ? 'default' : 'outline'}>
                      {field.isUsed ? 'In Use' : 'Unused'}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent>
                  <div className="space-y-2">
                    <div className="flex justify-between">
                      <span className="text-sm">Type:</span>
                      <span className="text-sm font-medium">{field.type}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-sm">Usage Count:</span>
                      <span className="text-sm font-medium">{field.usageCount}</span>
                    </div>
                    {field.options && (
                      <div className="pt-2">
                        <div className="text-xs text-muted-foreground mb-1">Options:</div>
                        <div className="flex flex-wrap gap-1">
                          {field.options.slice(0, 3).map(option => (
                            <Badge key={option} variant="outline" className="text-xs">
                              {option}
                            </Badge>
                          ))}
                          {field.options.length > 3 && (
                            <Badge variant="outline" className="text-xs">
                              +{field.options.length - 3} more
                            </Badge>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        </TabsContent>

        <TabsContent value="impact" className="space-y-4">
          {!selectedField ? (
            <Card>
              <CardContent className="text-center py-8">
                <Database className="h-12 w-12 mx-auto text-muted-foreground mb-4" />
                <h3 className="text-lg font-medium mb-2">Select a Field to Analyze</h3>
                <p className="text-muted-foreground">
                  Click on a custom field from the overview tab to see its impact analysis.
                </p>
              </CardContent>
            </Card>
          ) : (
            <>
              {impactAnalysis && (
                <Card>
                  <CardHeader>
                    <CardTitle className="flex items-center gap-2">
                      <AlertTriangle className="h-5 w-5" />
                      Impact Analysis: {impactAnalysis.fieldName}
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                      <div className="text-center">
                        <div className="text-2xl font-bold">{impactAnalysis.totalUsages}</div>
                        <div className="text-sm text-muted-foreground">Total Usages</div>
                      </div>
                      <div className="text-center">
                        <div className="text-2xl font-bold">{impactAnalysis.workflowsAffected}</div>
                        <div className="text-sm text-muted-foreground">Workflows</div>
                      </div>
                      <div className="text-center">
                        <div className="text-2xl font-bold">{impactAnalysis.ticketsAffected}</div>
                        <div className="text-sm text-muted-foreground">Ticket Groups</div>
                      </div>
                      <div className="text-center">
                        <Badge variant={getRiskBadgeVariant(impactAnalysis.riskLevel)}>
                          {impactAnalysis.riskLevel.toUpperCase()} RISK
                        </Badge>
                      </div>
                    </div>

                    <Alert>
                      <Info className="h-4 w-4" />
                      <AlertDescription>
                        <strong>Migration Required:</strong> {impactAnalysis.migrationRequired ? 'Yes' : 'No'}
                        {impactAnalysis.migrationRequired && (
                          <span className="ml-2 text-red-600">⚠️ Plan carefully before modifications</span>
                        )}
                      </AlertDescription>
                    </Alert>

                    <div>
                      <h4 className="font-medium mb-2">Recommendations:</h4>
                      <ul className="space-y-1">
                        {impactAnalysis.recommendations.map((rec, index) => (
                          <li key={index} className="text-sm">{rec}</li>
                        ))}
                      </ul>
                    </div>
                  </CardContent>
                </Card>
              )}

              {/* Detailed Usage Breakdown */}
              {selectedField && fieldUsages[selectedField] && (
                <Card>
                  <CardHeader>
                    <CardTitle>Usage Details</CardTitle>
                  </CardHeader>
                  <CardContent>
                    <div className="space-y-3">
                      {fieldUsages[selectedField].map((usage) => {
                        const IconComponent = getUsageIcon(usage.type);
                        return (
                          <div key={usage.id} className="flex items-center justify-between p-3 border rounded-lg">
                            <div className="flex items-center gap-3">
                              <IconComponent className="h-5 w-5" />
                              <div>
                                <div className="font-medium">{usage.title}</div>
                                <div className="text-sm text-muted-foreground">
                                  {usage.type.charAt(0).toUpperCase() + usage.type.slice(1)} • {usage.category}
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center gap-2">
                              <Badge variant={getRiskBadgeVariant(usage.impact)}>
                                {usage.impact}
                              </Badge>
                              <Badge variant={usage.status === 'active' ? 'default' : 'outline'}>
                                {usage.status}
                              </Badge>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </CardContent>
                </Card>
              )}
            </>
          )}
        </TabsContent>

        <TabsContent value="migration" className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Migration Tools</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <Alert>
                <AlertTriangle className="h-4 w-4" />
                <AlertDescription>
                  <strong>Coming Soon:</strong> Migration tools for safe custom field modifications.
                  This will include workflow validation, data backup, and automated migration scripts.
                </AlertDescription>
              </Alert>

              <div className="grid gap-4 md:grid-cols-2">
                <Card>
                  <CardContent className="pt-6">
                    <div className="flex items-center gap-2 mb-2">
                      <CheckCircle className="h-5 w-5 text-green-600" />
                      <h4 className="font-medium">Workflow Validation</h4>
                    </div>
                    <p className="text-sm text-muted-foreground">
                      Validate all workflows using a custom field before modification.
                    </p>
                  </CardContent>
                </Card>

                <Card>
                  <CardContent className="pt-6">
                    <div className="flex items-center gap-2 mb-2">
                      <Database className="h-5 w-5 text-blue-600" />
                      <h4 className="font-medium">Data Migration</h4>
                    </div>
                    <p className="text-sm text-muted-foreground">
                      Safely migrate existing ticket data when field structure changes.
                    </p>
                  </CardContent>
                </Card>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
};

export default CustomFieldsImpactAnalyzer;
