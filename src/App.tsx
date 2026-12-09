import React, { Suspense, lazy } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, useNavigate, useLocation } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from "@/components/ui/toaster";
import { ThemeProvider } from '@/contexts/ThemeContext';
import { AuthProvider } from '@/contexts/AuthContext';
import { TenantProvider } from '@/contexts/TenantContext';
import { TicketProvider } from '@/contexts/TicketContext';
import { CustomFieldsProvider } from '@/contexts/CustomFieldsContext';
import { NotificationProvider } from '@/contexts/NotificationContext';
import { FeatureGateProvider } from '@/hooks/useFeatureGate';
import { AppLayout } from '@/components/layout/AppLayout';
import { useAuth } from '@/contexts/AuthContext';
import { SetupGate } from '@/components/setup/SetupGate';
import LoadingScreen from '@/components/ui/LoadingScreen';
import { canAccessPath, homePathFor } from '@/lib/permissions';

// Route-level code splitting: every page is loaded on demand.
const LandingPagePremium = lazy(() =>
  import('@/components/landing/LandingPagePremium').then((m) => ({ default: m.LandingPagePremium }))
);
const LoginForm = lazy(() =>
  import('@/components/auth/LoginForm').then((m) => ({ default: m.LoginForm }))
);
const Signup = lazy(() => import('@/pages/Signup'));
const ForgotPassword = lazy(() => import('@/pages/ForgotPassword'));
const ResetPassword = lazy(() => import('@/pages/ResetPassword'));
const AcceptInvite = lazy(() => import('@/pages/AcceptInvite'));
const OnboardingSuccess = lazy(() => import('@/pages/OnboardingSuccess'));
const NotFound = lazy(() => import('@/pages/NotFound'));
const SecuritySettings = lazy(() => import('@/pages/SecuritySettings'));
const PrivacyPolicy = lazy(() => import('@/pages/legal/PrivacyPolicy'));
const TermsOfService = lazy(() => import('@/pages/legal/TermsOfService'));
const GDPRCompliance = lazy(() => import('@/pages/legal/GDPRCompliance'));
const AuthCallback = lazy(() => import('@/pages/AuthCallback'));
const SharedReport = lazy(() => import('@/pages/SharedReport'));
const CsatFeedback = lazy(() => import('@/pages/CsatFeedback'));
const SubmitRequest = lazy(() => import('@/pages/SubmitRequest'));
const ConnectAssistantRoute = lazy(() => import('@/pages/ConnectAssistant'));

const Dashboard = lazy(() => import('@/pages/Dashboard'));
const EnterpriseTicketsList = lazy(() => import('@/pages/EnterpriseTicketsList'));
const EnterpriseViewTicket = lazy(() => import('@/pages/EnterpriseViewTicket'));
const EnterpriseNewTicket = lazy(() => import('@/pages/EnterpriseNewTicket'));
const EnterpriseEditTicket = lazy(() => import('@/pages/EnterpriseEditTicket'));
const KanbanBoard = lazy(() => import('@/pages/KanbanBoard'));
const Users = lazy(() => import('@/pages/Users'));
const Settings = lazy(() => import('@/pages/Settings'));
const Profile = lazy(() => import('@/pages/Profile'));
const PerformanceTools = lazy(() => import('@/pages/PerformanceTools'));
const SecurityHardening = lazy(() => import('@/pages/SecurityHardening'));
const ImpactAnalysis = lazy(() => import('@/pages/ImpactAnalysis'));
const Reports = lazy(() => import('@/pages/Reports'));
const AnalyticsPro = lazy(() => import('@/pages/AnalyticsPro'));
const CalendarPage = lazy(() => import('@/pages/Calendar'));
const SearchPage = lazy(() => import('@/pages/Search'));
const Workflows = lazy(() => import('@/pages/Workflows'));
const AdvancedWorkflows = lazy(() => import('@/pages/AdvancedWorkflows'));
const BasicWorkflows = lazy(() => import('@/pages/BasicWorkflows'));
const EnterpriseWorkflows = lazy(() => import('@/pages/EnterpriseWorkflows'));
const WorkflowsFixed = lazy(() => import('@/pages/WorkflowsFixed'));
const WorkflowCanvasDebugTest = lazy(() => import('@/components/debug/WorkflowCanvasDebugTest'));
const ProfessionalWorkflowTest = lazy(() => import('@/components/debug/ProfessionalWorkflowTest'));
const CustomFieldsSettings = lazy(() => import('@/pages/CustomFieldsSettings'));
const CannedResponsesSettings = lazy(() => import('@/pages/CannedResponsesSettings'));
const GeneralSettings = lazy(() => import('@/components/settings/GeneralSettings'));
const TicketCategoriesSettings = lazy(() => import('@/components/settings/TicketCategoriesSettings'));
const EmailTemplatesSettings = lazy(() => import('@/components/settings/EmailTemplatesSettings'));
const OrganizationNotificationSettings = lazy(() => import('@/components/settings/NotificationSettings'));
const FileStorageSettings = lazy(() => import('@/components/settings/FileStorageSettings'));
const AiSettings = lazy(() => import('@/components/settings/AiSettings'));
const EmailSettings = lazy(() => import('@/components/settings/EmailSettings'));
const SystemConfigurationPanel = lazy(() => import('@/components/settings/SystemConfigurationPanel'));
const EnterpriseSLAManagement = lazy(() => import('@/pages/EnterpriseSLAManagement'));
const EnterpriseTenantsManagement = lazy(() => import('@/pages/EnterpriseTenantsManagement'));
const AdminDashboard = lazy(() => import('@/pages/AdminDashboard'));
const Onboarding = lazy(() => import('@/pages/Onboarding'));
const CMDBSimpleWorking = lazy(() => import('@/pages/CMDBSimpleWorking'));
const AuditLogs = lazy(() => import('@/pages/AuditLogs'));
const Configuration = lazy(() => import('@/pages/Configuration'));
const AdminNotificationDashboard = lazy(
  () => import('@/components/notifications/AdminNotificationDashboard')
);
const IntegrationsSettingsPage = lazy(() => import('@/pages/IntegrationsSettingsPage'));
const DataImportPage = lazy(() => import('@/pages/DataImportPage'));
const ApiKeysSettingsPage = lazy(() => import('@/pages/ApiKeysSettingsPage'));
const WebhooksSettingsPage = lazy(() => import('@/pages/WebhooksSettingsPage'));
const UserNotificationPreferences = lazy(
  () => import('@/components/notifications/UserNotificationPreferences')
);
const KnowledgeBase = lazy(() =>
  import('@/pages/KnowledgeBase').then((m) => ({ default: m.KnowledgeBase }))
);
const KnowledgeArticle = lazy(() =>
  import('@/pages/KnowledgeArticle').then((m) => ({ default: m.KnowledgeArticle }))
);
const ArticleEditor = lazy(() =>
  import('@/pages/ArticleEditor').then((m) => ({ default: m.ArticleEditor }))
);
const IntelligentOpsCenter = lazy(() => import('@/pages/IntelligentOpsCenter'));
const ZeroTrustSecurity = lazy(() => import('@/pages/ZeroTrustSecurity'));
const AgentAssignments = lazy(() => import('@/pages/AgentAssignments'));
const DashboardBuilder = lazy(() => import('@/pages/DashboardBuilder'));
const Dashboards = lazy(() => import('@/pages/Dashboards'));
const EnterpriseDashboard = lazy(() => import('@/pages/EnterpriseDashboard'));
const HelpDocs = lazy(() => import('@/pages/HelpDocs'));
const PlanUsage = lazy(() => import('@/pages/PlanUsage'));
const PricingComparison = lazy(() => import('@/pages/PricingComparison'));

const queryClient = new QueryClient();

// Wrapper component for landing page with proper navigation
function LandingPageWrapper() {
  const navigate = useNavigate();
  
  return (
    <LandingPagePremium 
      onGetStarted={() => navigate('/signup')} 
      onSignIn={() => navigate('/login')}
    />
  );
}

// Keeps a signed-in user on the pages their role may use (docs/guides/ROLES.md). The server enforces the same rules;
// this only avoids sending people to screens whose calls would all fail. Customers land on their tickets.
function RoleGate({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const { pathname, search } = useLocation();
  if (!canAccessPath(user?.role, pathname, search)) {
    return <Navigate to={homePathFor(user?.role)} replace />;
  }
  return <>{children}</>;
}

// Component for protected routes that need authentication
function ProtectedRoutes() {
  const { user, loading } = useAuth();

  if (loading) {
    return <LoadingScreen />;
  }

  if (!user) {
    return <Navigate to="/login" replace />;
  }

  return (
    <TenantProvider>
      <FeatureGateProvider>
        <TicketProvider>
          <CustomFieldsProvider>
            <NotificationProvider>
              <Routes>
                <Route element={<RoleGate><SetupGate><AppLayout /></SetupGate></RoleGate>}>
                  <Route path="/dashboard" element={<Dashboard />} />
                  <Route path="/tickets" element={<EnterpriseTicketsList />} />
                  <Route path="/tickets/new" element={<EnterpriseNewTicket />} />
                  <Route path="/tickets/:id" element={<EnterpriseViewTicket />} />
                  <Route path="/tickets/:id/edit" element={<EnterpriseEditTicket />} />
                  <Route path="/kanban" element={<KanbanBoard />} />
                  <Route path="/search" element={<SearchPage />} />
                  <Route path="/cmdb" element={<CMDBSimpleWorking />} />
                  <Route path="/users" element={<Users />} />
                  <Route path="/profile" element={<Profile />} />
                  <Route path="/settings" element={<Settings />} />
                  <Route path="/enterprise-settings" element={<Navigate to="/settings" replace />} />
                  <Route path="/settings/system-configuration" element={<SystemConfigurationPanel />} />
                  <Route path="/settings/general" element={<GeneralSettings />} />
                  <Route path="/settings/categories" element={<TicketCategoriesSettings />} />
                  <Route path="/settings/email-templates" element={<EmailTemplatesSettings />} />
                  <Route path="/settings/organization-notifications" element={<OrganizationNotificationSettings />} />
                  <Route path="/settings/file-storage" element={<FileStorageSettings />} />
                  <Route path="/settings/ai" element={<AiSettings />} />
                  <Route path="/settings/email" element={<EmailSettings />} />
                  <Route path="/settings/custom-fields" element={<CustomFieldsSettings />} />
                  <Route path="/settings/canned-responses" element={<CannedResponsesSettings />} />
                  <Route path="/settings/integrations" element={<IntegrationsSettingsPage />} />
                  <Route path="/settings/data-import" element={<DataImportPage />} />
                  <Route path="/settings/api-keys" element={<ApiKeysSettingsPage />} />
                  <Route path="/settings/webhooks" element={<WebhooksSettingsPage />} />
                  <Route path="/settings/security" element={<SecuritySettings />} />
                  <Route path="/settings/notifications" element={<UserNotificationPreferences />} />
                  <Route path="/sla" element={<EnterpriseSLAManagement />} />
                  <Route path="/reports" element={<Reports />} />
                  <Route path="/dashboards" element={<Dashboards />} />
                  <Route path="/dashboards/:id" element={<EnterpriseDashboard />} />
                  <Route path="/dashboard-builder" element={<DashboardBuilder />} />
                  <Route path="/analytics-pro" element={<AnalyticsPro />} />
                  <Route path="/calendar" element={<CalendarPage />} />
                  <Route path="/workflows" element={<Workflows />} />
                  <Route path="/workflows/basic" element={<BasicWorkflows />} />
                  <Route path="/workflows/advanced" element={<AdvancedWorkflows />} />
                  <Route path="/workflows/enterprise" element={<EnterpriseWorkflows />} />
                  <Route path="/workflows/custom-fields" element={<WorkflowsFixed />} />
                  <Route path="/enhanced-workflows" element={<Navigate to="/workflows?tab=visual&mode=professional" replace />} />
                  {/* developer test pages: development builds only */}
                  {import.meta.env.DEV && <Route path="/debug/workflow-canvas" element={<WorkflowCanvasDebugTest />} />}
                  {import.meta.env.DEV && <Route path="/debug/professional-workflow" element={<ProfessionalWorkflowTest />} />}
                  <Route path="/knowledge-base" element={<KnowledgeBase />} />
                  <Route path="/knowledge-base/editor" element={<ArticleEditor />} />
                  <Route path="/knowledge-base/editor/:id" element={<ArticleEditor />} />
                  <Route path="/knowledge-base/article/:id" element={<KnowledgeArticle />} />
                  <Route path="/knowledge-base/:id" element={<KnowledgeArticle />} />
                  <Route path="/admin" element={<AdminDashboard />} />
                  <Route path="/admin/configuration" element={<Configuration />} />
                  <Route path="/configuration" element={<Navigate to="/admin/configuration" replace />} />
                  <Route path="/admin/notifications" element={<AdminNotificationDashboard />} />
                  <Route path="/admin/performance" element={<PerformanceTools />} />
                  <Route path="/admin/security-hardening" element={<SecurityHardening />} />
                  <Route path="/impact-analysis" element={<ImpactAnalysis />} />
                  <Route path="/audit-logs" element={<AuditLogs />} />
                  <Route path="/tenant-management" element={<EnterpriseTenantsManagement />} />
                  <Route path="/onboarding" element={<Onboarding />} />
                  <Route path="/ops-center" element={<IntelligentOpsCenter />} />
                  <Route path="/security-center" element={<ZeroTrustSecurity />} />
                  <Route path="/agent-assignments" element={<AgentAssignments />} />
                  <Route path="/settings/plan" element={<PlanUsage />} />
                  <Route path="/help" element={<HelpDocs />} />
                  <Route path="/help/:category/:slug" element={<HelpDocs />} />
                </Route>
                <Route path="*" element={<Suspense fallback={<LoadingScreen />}><NotFound /></Suspense>} />
              </Routes>
            </NotificationProvider>
          </CustomFieldsProvider>
        </TicketProvider>
      </FeatureGateProvider>
    </TenantProvider>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider defaultTheme="system" storageKey="flowticket-theme">
        <Router>
          <div className="App">
            <Suspense fallback={<LoadingScreen />}>
              <Routes>
                {/* PUBLIC ROUTES - NO AuthContext */}
                <Route path="/" element={<LandingPageWrapper />} />
                <Route path="/privacy" element={<PrivacyPolicy />} />
                <Route path="/terms" element={<TermsOfService />} />
                <Route path="/gdpr" element={<GDPRCompliance />} />
                <Route path="/login" element={<LoginForm />} />
                <Route path="/auth/callback" element={<AuthCallback />} />
                <Route path="/signup" element={<Signup />} />
                <Route path="/pricing" element={<PricingComparison />} />
                <Route path="/forgot-password" element={<ForgotPassword />} />
                <Route path="/reset-password" element={<ResetPassword />} />
                <Route path="/accept-invite" element={<AcceptInvite />} />
                <Route path="/onboarding-success" element={<OnboardingSuccess />} />

                {/* PUBLIC SHARED REPORT ACCESS */}
                <Route path="/shared-report/:accessToken" element={<SharedReport />} />
                <Route path="/csat" element={<CsatFeedback />} />

                {/* PUBLIC REQUEST FORM: a tenant's "Submit a request" page (no login; the token selects the form) */}
                <Route path="/submit/:token" element={<SubmitRequest />} />

                {/* OAuth consent for AI assistants (claude.ai, ChatGPT ...): own sign-in gate, no app layout */}
                <Route path="/connect-assistant" element={
                  <AuthProvider>
                    <ConnectAssistantRoute />
                  </AuthProvider>
                } />

                {/* PROTECTED ROUTES - All other routes handled by ProtectedRoutes */}
                <Route path="*" element={
                  <AuthProvider>
                    <ProtectedRoutes />
                  </AuthProvider>
                } />
              </Routes>
            </Suspense>
            <Toaster />
          </div>
        </Router>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

export default App;
