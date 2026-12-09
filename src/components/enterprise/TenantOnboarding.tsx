
import React, { useState, useEffect } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { useToast } from "@/hooks/use-toast";
import { useNavigate } from "react-router";
import EmailSettings from "@/components/settings/EmailSettings";
import AiSettings from "@/components/settings/AiSettings";
import IntegrationsSettings from "@/components/settings/IntegrationsSettings";
import { tenantService } from "@/services/TenantService";
import { apiClient } from "@/lib/api-client";
import { UserService } from "@/services/userService";
import { useAuth } from "@/contexts/AuthContext";
import { InviteLinkDialog } from "@/components/users/InviteLinkDialog";
import { deliveryLink, deliveryNotice, type InviteDelivery } from "@/components/users/inviteDelivery";
import {
  Building2,
  Users,
  Settings,
  CheckCircle,
  ArrowRight,
  Mail,
  Palette,
  Shield,
  Zap,
  Bot
} from "lucide-react";

interface OnboardingStep {
  id: string;
  title: string;
  description: string;
  completed: boolean;
  required: boolean;
}

interface TenantSettings {
  companyName: string;
  domain: string;
  supportEmail: string;
  primaryColor: string;
  logo: string;
  ticketCategories: string[];
  priorities: string[];
  slaOptions: Array<{
    name: string;
    responseTime: number;
    resolutionTime: number;
  }>;
}

export const TenantOnboarding: React.FC = () => {
  const { toast } = useToast();
  const navigate = useNavigate();
  // Safely get auth context, handle case where it's not available
  let tenantId = null;
  let userRole = null;
  
  try {
    const authContext = useAuth();
    tenantId = authContext.tenantId;
    userRole = authContext.user?.role || null;
  } catch (error) {
    // Rendered outside an auth context: continue without a tenant
  }
  const [currentStep, setCurrentStep] = useState(0);
  const [loading, setLoading] = useState(false);
  const [settings, setSettings] = useState<TenantSettings>({
    companyName: '',
    domain: '',
    supportEmail: '',
    primaryColor: '#0ea5e9',
    logo: '',
    ticketCategories: ['General', 'Technical', 'Feature request'],
    priorities: ['Low', 'Medium', 'High', 'Critical'],
    slaOptions: [
      { name: 'Standard', responseTime: 24, resolutionTime: 72 },
      { name: 'Premium', responseTime: 8, resolutionTime: 48 },
      { name: 'Urgent', responseTime: 2, resolutionTime: 24 }
    ]
  });

  const [invitesSent, setInvitesSent] = useState(false);
  // Invitations whose e-mail did not go out: the admin copies each link, one dialog at a time.
  const [linksToShare, setLinksToShare] = useState<{ email: string; link: string; notice: string }[]>([]);

  const stepDefinitions: Omit<OnboardingStep, 'completed'>[] = [
    {
      id: 'company-info',
      title: 'Company information',
      description: 'Set up your organization details',
      required: true
    },
    {
      id: 'branding',
      title: 'Branding',
      description: 'Choose your brand color',
      required: false
    },
    {
      id: 'ticket-setup',
      title: 'Ticket setup',
      description: 'Configure ticket categories and priorities',
      required: true
    },
    {
      id: 'sla-setup',
      title: 'Response targets',
      description: 'Set default response and resolution times',
      required: true
    },
    {
      id: 'email',
      title: 'E-mail',
      description: 'Choose how FlowTicket sends e-mail (invitations, password resets, notifications) and send a test message',
      required: false
    },
    {
      id: 'ai',
      title: 'AI assistant',
      description: 'Add an AI provider key to turn on AI suggestions and summaries',
      required: false
    },
    {
      id: 'connect',
      title: 'Connect your tools',
      description: 'Connect Slack, Teams, Jira and more, and test each connection',
      required: false
    },
    {
      id: 'users-invites',
      title: 'Invite your team',
      description: 'Invite team members to your workspace',
      required: false
    }
  ];

  const [inviteEmails, setInviteEmails] = useState<string[]>(['']);
  const [newCategory, setNewCategory] = useState('');
  const [newPriority, setNewPriority] = useState('');

  useEffect(() => {
    loadCurrentSettings();
  }, [tenantId]);

  const loadCurrentSettings = async () => {
    if (!tenantId) return;

    try {
      // Load existing tenant settings
      const tenantData = await tenantService.getTenant(tenantId);
      if (!tenantData) throw new Error('Tenant not found');

      const settingsData = await tenantService.getTenantSettings(tenantId);

      if (tenantData && settingsData) {
        setSettings(prev => ({
          ...prev,
          companyName: tenantData.name || '',
          domain: tenantData.domain || '',
          supportEmail: settingsData?.settings?.support_email || '',
          primaryColor: settingsData?.settings?.primary_color || '#0ea5e9',
          ticketCategories: settingsData?.settings?.ticket_categories || prev.ticketCategories,
          priorities: settingsData?.settings?.priorities || prev.priorities
        }));

      }
    } catch (error) {
      console.error('Error loading settings:', error);
      toast({ title: "Couldn't load your saved settings", description: 'The form shows defaults, not your saved values. Reload before saving.', variant: 'destructive' });
    }
  };

  const saveSettings = async (): Promise<boolean> => {
    if (!tenantId) return false;

    if (!settings.companyName.trim() || !settings.domain.trim()) {
      toast({ title: 'Company name and domain are required', variant: 'destructive' });
      setCurrentStep(0);
      return false;
    }
    if (settings.supportEmail && !/^\S+@\S+\.\S+$/.test(settings.supportEmail)) {
      toast({ title: 'Enter a valid support email', variant: 'destructive' });
      setCurrentStep(0);
      return false;
    }

    try {
      setLoading(true);

      // Update tenant basic info
      await tenantService.updateTenant(tenantId, {
        name: settings.companyName,
        domain: settings.domain
      });

      // Update tenant settings
      await tenantService.updateTenantSettings(tenantId, {
        support_email: settings.supportEmail,
        primary_color: settings.primaryColor,
        ticket_categories: settings.ticketCategories,
        priorities: settings.priorities
      });

      // Create SLA options (Note: SLA functionality would need to be implemented in microservices)
      // For now, we'll store them in tenant settings
      const updatedSettings = {
        support_email: settings.supportEmail,
        primary_color: settings.primaryColor,
        ticket_categories: settings.ticketCategories,
        priorities: settings.priorities,
        sla_options: settings.slaOptions
      };
      
      await tenantService.updateTenantSettings(tenantId, updatedSettings);

      toast({
        title: "Progress saved",
        description: "Your changes were saved."
      });
      return true;

    } catch (error) {
      console.error('Error saving settings:', error);
      toast({
        title: "Couldn't save your changes",
        description: "Try again in a moment.",
        variant: "destructive"
      });
      return false;
    } finally {
      setLoading(false);
    }
  };

  const sendInvitations = async () => {
    try {
      setLoading(true);
      
      const validEmails = inviteEmails.filter(email => email.trim() && email.includes('@'));
      
      if (validEmails.length === 0) {
        toast({
          title: "Add at least one email",
          description: "Enter a valid email address to send an invitation.",
          variant: "destructive"
        });
        return;
      }

      const emails = validEmails.map(email => email.trim());
      const results = await Promise.allSettled(
        emails.map(email =>
          apiClient.request<{ delivery?: InviteDelivery }>('/api/tenant/invite', {
            method: 'POST',
            body: JSON.stringify({ email, role: 'agent' })
          })
        )
      );
      const created = results.filter(r => r.status === 'fulfilled').length;
      const failed = emails.length - created;

      if (created === 0) {
        throw new Error('No invitations could be sent');
      }

      // "Sent" only when the email really went out; otherwise the admin gets the link to pass on.
      const emailed = results.filter(r => r.status === 'fulfilled' && (r.value as { delivery?: InviteDelivery })?.delivery?.status === 'sent').length;
      const links = results.flatMap((r, i) => {
        if (r.status !== 'fulfilled') return [];
        const delivery = (r.value as { delivery?: InviteDelivery })?.delivery;
        const link = deliveryLink(delivery);
        return delivery && delivery.status !== 'sent' && link ? [{ email: emails[i], link, notice: deliveryNotice(delivery) }] : [];
      });
      const unsent = created - emailed;
      setLinksToShare(links);

      if (unsent === 0) {
        toast({
          title: emailed === 1 ? "Invitation sent" : "Invitations sent",
          description: failed > 0
            ? `${emailed} sent, ${failed} failed. Check the addresses and try again.`
            : `${emailed} ${emailed === 1 ? 'person was' : 'people were'} invited.`,
          variant: failed > 0 ? "destructive" : "default"
        });
      } else {
        toast({
          title: emailed > 0 ? "Some invitations weren't emailed" : "Invitations created, but not emailed",
          description: links.length > 0
            ? `Copy the ${links.length === 1 ? 'link' : 'links'} and send ${links.length === 1 ? 'it' : 'them'} yourself.${failed > 0 ? ` ${failed} failed.` : ''}`
            : "The server couldn't create invitation links. Ask whoever runs it to set the public URL (APP_URL).",
          variant: links.length > 0 && failed === 0 ? "default" : "destructive"
        });
      }

      setInvitesSent(true);
    } catch (error) {
      console.error('Error sending invitations:', error);
      toast({
        title: "Couldn't send invitations",
        description: "Something went wrong. Try again.",
        variant: "destructive"
      });
    } finally {
      setLoading(false);
    }
  };

  const addCategory = () => {
    if (newCategory.trim() && !settings.ticketCategories.includes(newCategory.trim())) {
      setSettings(prev => ({
        ...prev,
        ticketCategories: [...prev.ticketCategories, newCategory.trim()]
      }));
      setNewCategory('');
    }
  };

  const removeCategory = (category: string) => {
    setSettings(prev => ({
      ...prev,
      ticketCategories: prev.ticketCategories.filter(c => c !== category)
    }));
  };

  const addPriority = () => {
    if (newPriority.trim() && !settings.priorities.includes(newPriority.trim())) {
      setSettings(prev => ({
        ...prev,
        priorities: [...prev.priorities, newPriority.trim()]
      }));
      setNewPriority('');
    }
  };

  const removePriority = (priority: string) => {
    setSettings(prev => ({
      ...prev,
      priorities: prev.priorities.filter(p => p !== priority)
    }));
  };

  const addInviteEmail = () => {
    setInviteEmails(prev => [...prev, '']);
  };

  const updateInviteEmail = (index: number, email: string) => {
    setInviteEmails(prev => prev.map((e, i) => i === index ? email : e));
  };

  const removeInviteEmail = (index: number) => {
    setInviteEmails(prev => prev.filter((_, i) => i !== index));
  };

  const nextStep = () => {
    if (currentStep < steps.length - 1) {
      setCurrentStep(currentStep + 1);
    }
  };

  const prevStep = () => {
    if (currentStep > 0) {
      setCurrentStep(currentStep - 1);
    }
  };

  const completionById: Record<string, boolean> = {
    'company-info': !!(settings.companyName && settings.domain && settings.supportEmail),
    'branding': !!settings.primaryColor,
    'ticket-setup': settings.ticketCategories.length > 0 && settings.priorities.length > 0,
    'sla-setup': settings.slaOptions.length > 0,
    'users-invites': invitesSent,
  };
  const steps: OnboardingStep[] = stepDefinitions.map(step => ({ ...step, completed: !!completionById[step.id] }));
  const progress = ((currentStep + 1) / steps.length) * 100;
  const isLastStep = currentStep === steps.length - 1;

  // Records the outcome on the organization so the wizard stops opening by itself (see SetupGate in App.tsx).
  const closeSetup = async (outcome: 'done' | 'skipped') => {
    if (!tenantId) return;
    try {
      setLoading(true);
      if (outcome === 'done' && !(await saveSettings())) return;
      await tenantService.updateTenantSettings(tenantId, { setup: outcome });
      toast(outcome === 'done'
        ? { title: 'Setup finished', description: 'You can change any of this later in Settings.' }
        : { title: 'Setup skipped', description: 'Everything here is also under Settings. Open Set up your organization again at /onboarding.' });
      navigate('/dashboard', { replace: true });
    } catch {
      toast({ title: "Couldn't close setup", description: 'Try again in a moment.', variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  };

  if (userRole !== 'tenant_admin' && userRole !== 'global_admin') {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-center">
          <Shield className="h-12 w-12 text-muted-foreground mx-auto mb-4" />
          <h3 className="text-lg font-semibold">Admin access required</h3>
          <p className="text-muted-foreground">Ask an administrator to set up your organization.</p>
        </div>
      </div>
    );
  }

  const renderStepContent = () => {
    const step = steps[currentStep];

    switch (step.id) {
      case 'company-info':
        return (
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <Label htmlFor="company-name">Company name</Label>
                <Input
                  id="company-name"
                  value={settings.companyName}
                  onChange={(e) => setSettings(prev => ({ ...prev, companyName: e.target.value }))}
                  placeholder="Enter your company name"
                />
              </div>
              <div>
                <Label htmlFor="domain">Domain</Label>
                <Input
                  id="domain"
                  value={settings.domain}
                  onChange={(e) => setSettings(prev => ({ ...prev, domain: e.target.value }))}
                  placeholder="company.com"
                />
              </div>
            </div>
            <div>
              <Label htmlFor="support-email">Support email</Label>
              <Input
                id="support-email"
                type="email"
                value={settings.supportEmail}
                onChange={(e) => setSettings(prev => ({ ...prev, supportEmail: e.target.value }))}
                placeholder="support@company.com"
              />
            </div>
          </div>
        );

      case 'branding':
        return (
          <div className="space-y-4">
            <div>
              <Label htmlFor="primary-color">Brand color</Label>
              <div className="flex items-center space-x-2 mt-2">
                <Input
                  id="primary-color"
                  type="color"
                  value={settings.primaryColor}
                  onChange={(e) => setSettings(prev => ({ ...prev, primaryColor: e.target.value }))}
                  className="w-16 h-10"
                />
                <Input
                  value={settings.primaryColor}
                  onChange={(e) => setSettings(prev => ({ ...prev, primaryColor: e.target.value }))}
                  placeholder="#0ea5e9"
                  className="flex-1"
                />
              </div>
            </div>
          </div>
        );

      case 'ticket-setup':
        return (
          <div className="space-y-6">
            <div>
              <Label>Ticket categories</Label>
              <div className="mt-2 space-y-2">
                <div className="flex flex-wrap gap-2">
                  {settings.ticketCategories.map((category) => (
                    <Badge key={category} variant="secondary" className="flex items-center space-x-1">
                      <span>{category}</span>
                      <button
                        type="button"
                        onClick={() => removeCategory(category)}
                        aria-label={`Remove category ${category}`}
                        className="ml-1 inline-flex h-6 w-6 items-center justify-center rounded-full hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        ×
                      </button>
                    </Badge>
                  ))}
                </div>
                <div className="flex space-x-2">
                  <Input
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value)}
                    placeholder="Add a category"
                    onKeyDown={(e) => e.key === 'Enter' && addCategory()}
                  />
                  <Button onClick={addCategory} className="min-h-[44px]">Add</Button>
                </div>
              </div>
            </div>

            <div>
              <Label>Priority levels</Label>
              <div className="mt-2 space-y-2">
                <div className="flex flex-wrap gap-2">
                  {settings.priorities.map((priority) => (
                    <Badge key={priority} variant="secondary" className="flex items-center space-x-1">
                      <span>{priority}</span>
                      <button
                        type="button"
                        onClick={() => removePriority(priority)}
                        aria-label={`Remove priority ${priority}`}
                        className="ml-1 inline-flex h-6 w-6 items-center justify-center rounded-full hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        ×
                      </button>
                    </Badge>
                  ))}
                </div>
                <div className="flex space-x-2">
                  <Input
                    value={newPriority}
                    onChange={(e) => setNewPriority(e.target.value)}
                    placeholder="Add a priority"
                    onKeyDown={(e) => e.key === 'Enter' && addPriority()}
                  />
                  <Button onClick={addPriority} className="min-h-[44px]">Add</Button>
                </div>
              </div>
            </div>
          </div>
        );

      case 'sla-setup':
        return (
          <div className="space-y-4">
            <div>
              <Label>Response targets</Label>
              <p className="text-sm text-muted-foreground">
                Define how quickly tickets should get a first response and a resolution.
              </p>
            </div>
            <div className="space-y-4">
              {settings.slaOptions.map((sla, index) => (
                <div key={index} className="border rounded-lg p-4">
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div>
                      <Label>Name</Label>
                      <Input
                        value={sla.name}
                        onChange={(e) => {
                          const newSlaOptions = [...settings.slaOptions];
                          newSlaOptions[index].name = e.target.value;
                          setSettings(prev => ({ ...prev, slaOptions: newSlaOptions }));
                        }}
                      />
                    </div>
                    <div>
                      <Label>Response time (hours)</Label>
                      <Input
                        type="number"
                        value={sla.responseTime}
                        onChange={(e) => {
                          const newSlaOptions = [...settings.slaOptions];
                          newSlaOptions[index].responseTime = parseInt(e.target.value, 10) || 0;
                          setSettings(prev => ({ ...prev, slaOptions: newSlaOptions }));
                        }}
                      />
                    </div>
                    <div>
                      <Label>Resolution time (hours)</Label>
                      <Input
                        type="number"
                        value={sla.resolutionTime}
                        onChange={(e) => {
                          const newSlaOptions = [...settings.slaOptions];
                          newSlaOptions[index].resolutionTime = parseInt(e.target.value, 10) || 0;
                          setSettings(prev => ({ ...prev, slaOptions: newSlaOptions }));
                        }}
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        );

      case 'users-invites':
        return (
          <div className="space-y-4">
            <div>
              <Label>Invite team members</Label>
              <p className="text-sm text-muted-foreground">
                Invitees join as agents. You can change roles later in Users.
              </p>
            </div>
            <div className="space-y-2">
              {inviteEmails.map((email, index) => (
                <div key={index} className="flex space-x-2">
                  <Input
                    type="email"
                    value={email}
                    onChange={(e) => updateInviteEmail(index, e.target.value)}
                    placeholder="team@company.com"
                    aria-label={`Invite email ${index + 1}`}
                    className="flex-1"
                  />
                  <Button
                    variant="outline"
                    className="min-h-[44px]"
                    onClick={() => removeInviteEmail(index)}
                    disabled={inviteEmails.length === 1}
                  >
                    Remove
                  </Button>
                </div>
              ))}
              <Button variant="outline" onClick={addInviteEmail}>
                Add another email
              </Button>
            </div>
            <Button className="min-h-[44px]" onClick={sendInvitations} disabled={loading}>
              <Mail className="h-4 w-4 mr-2" />
              {loading ? 'Sending…' : 'Send invitations'}
            </Button>
          </div>
        );

      case 'email':
        return <EmailSettings />;

      case 'ai':
        return <AiSettings />;

      case 'connect':
        return <IntegrationsSettings />;

      default:
        return <div>Step content not found</div>;
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Set up your organization</h1>
          <p className="text-muted-foreground">
            Complete these steps to configure your workspace.
          </p>
        </div>
        <div className="text-right">
          <div className="text-sm text-muted-foreground">
            Step {currentStep + 1} of {steps.length}
          </div>
          <Progress value={progress} className="w-32 mt-1" aria-label={`Step ${currentStep + 1} of ${steps.length}`} />
          <Button variant="ghost" className="mt-1 min-h-[44px]" onClick={() => closeSetup('skipped')} disabled={loading}>
            Skip for now
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-4 gap-6">
        {/* Step Navigation */}
        <div className="lg:col-span-1">
          <Card>
            <CardHeader>
              <CardTitle>Setup steps</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {steps.map((step, index) => (
                <button
                  type="button"
                  key={step.id}
                  aria-current={index === currentStep ? 'step' : undefined}
                  className={`flex min-h-[44px] w-full items-center space-x-2 rounded-md p-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                    index === currentStep
                      ? 'bg-primary text-primary-foreground'
                      : step.completed
                      ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
                      : 'hover:bg-muted'
                  }`}
                  onClick={() => setCurrentStep(index)}
                >
                  {step.completed ? (
                    <CheckCircle className="h-4 w-4" />
                  ) : (
                    <div className={`w-4 h-4 rounded-full border-2 ${
                      index === currentStep ? 'border-primary-foreground' : 'border-muted-foreground'
                    }`} />
                  )}
                  <div className="flex-1">
                    <div className="text-sm font-medium">{step.title}</div>
                    {step.required && (
                      <Badge variant="outline" className="text-xs">Required</Badge>
                    )}
                  </div>
                </button>
              ))}
            </CardContent>
          </Card>
        </div>

        {/* Main Content */}
        <div className="lg:col-span-3">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center space-x-2">
                {steps[currentStep].id === 'company-info' && <Building2 className="h-5 w-5" />}
                {steps[currentStep].id === 'branding' && <Palette className="h-5 w-5" />}
                {steps[currentStep].id === 'ticket-setup' && <Settings className="h-5 w-5" />}
                {steps[currentStep].id === 'sla-setup' && <Shield className="h-5 w-5" />}
                {steps[currentStep].id === 'users-invites' && <Users className="h-5 w-5" />}
                {steps[currentStep].id === 'email' && <Mail className="h-5 w-5" />}
                {steps[currentStep].id === 'ai' && <Bot className="h-5 w-5" />}
                {steps[currentStep].id === 'connect' && <Zap className="h-5 w-5" />}
                <span>{steps[currentStep].title}</span>
              </CardTitle>
              <CardDescription>
                {steps[currentStep].description}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {renderStepContent()}
              
              <div className="flex justify-between items-center mt-6 pt-6 border-t">
                <Button
                  variant="outline"
                  className="min-h-[44px]"
                  onClick={prevStep}
                  disabled={currentStep === 0}
                >
                  Previous
                </Button>
                
                <div className="flex space-x-2">
                  <Button variant="outline" className="min-h-[44px]" onClick={saveSettings} disabled={loading}>
                    {loading ? 'Saving…' : 'Save progress'}
                  </Button>
                  
                  {isLastStep ? (
                    <Button className="min-h-[44px]" onClick={() => closeSetup('done')} disabled={loading}>
                      Finish setup
                      <CheckCircle className="h-4 w-4 ml-2" />
                    </Button>
                  ) : (
                    <Button className="min-h-[44px]" onClick={nextStep}>
                      Next
                      <ArrowRight className="h-4 w-4 ml-2" />
                    </Button>
                  )}
                </div>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
      {linksToShare.length > 0 && (
        <InviteLinkDialog
          open
          onOpenChange={(open) => { if (!open) setLinksToShare((prev) => prev.slice(1)); }}
          title="Copy the invitation link"
          notice={linksToShare[0].notice}
          link={linksToShare[0].link}
          recipient={linksToShare[0].email}
        />
      )}
    </div>
  );
};
