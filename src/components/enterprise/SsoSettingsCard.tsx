import React, { useCallback, useEffect, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { AlertCircle, CheckCircle2, Copy, KeyRound, Loader2, RefreshCw } from 'lucide-react';
import { toast } from '@/components/common/appToast';
import { useConfirm } from '@/components/common/ConfirmDialog';
import {
  deleteOidcConfig,
  getOidcConfig,
  saveOidcConfig,
  testOidcConnection,
  type OidcConfig,
  type OidcPreset,
  type OidcTestResult,
} from '@/lib/sso';
import { getErrorMessage } from '@/lib/form-errors';

interface PresetInfo {
  label: string;
  issuerPlaceholder: string;
  hint: string;
}

const PRESETS: Record<OidcPreset, PresetInfo> = {
  generic: { label: 'Other OpenID Connect provider', issuerPlaceholder: 'https://login.example.com', hint: 'The issuer URL is the address that serves /.well-known/openid-configuration.' },
  azure: { label: 'Microsoft Entra ID (Azure AD)', issuerPlaceholder: '', hint: 'Use the Directory (tenant) ID from the app registration overview, or a verified domain such as contoso.onmicrosoft.com.' },
  okta: { label: 'Okta', issuerPlaceholder: 'https://your-company.okta.com', hint: 'Your Okta domain, or https://your-company.okta.com/oauth2/default for the default authorization server.' },
  keycloak: { label: 'Keycloak', issuerPlaceholder: 'https://keycloak.example.com/realms/acme', hint: 'The realm URL: https://<host>/realms/<realm>.' },
  auth0: { label: 'Auth0', issuerPlaceholder: 'https://your-tenant.auth0.com/', hint: 'Your Auth0 domain. Keep the trailing slash: Auth0 includes it in its issuer.' },
  google: { label: 'Google Workspace', issuerPlaceholder: 'https://accounts.google.com', hint: 'Use https://accounts.google.com and limit sign-in to your company domain below.' },
};

const AZURE_ISSUER = /^https:\/\/login\.microsoftonline\.com\/([^/]+)\/v2\.0$/i;

interface FormState {
  enabled: boolean;
  provider_preset: OidcPreset;
  issuer: string;
  azure_tenant_id: string;
  client_id: string;
  client_secret: string;
  allowed_domains: string;
  default_role: 'viewer' | 'agent';
  auto_provision: boolean;
  require_verified_email: boolean;
}

const EMPTY_FORM: FormState = {
  enabled: false,
  provider_preset: 'generic',
  issuer: '',
  azure_tenant_id: '',
  client_id: '',
  client_secret: '',
  allowed_domains: '',
  default_role: 'viewer',
  auto_provision: false,
  require_verified_email: true,
};

const fromConfig = (config: OidcConfig): FormState => {
  if (!config.configured) return EMPTY_FORM;
  const preset = config.provider_preset ?? 'generic';
  const azureMatch = preset === 'azure' ? AZURE_ISSUER.exec(config.issuer ?? '') : null;
  return {
    enabled: config.enabled,
    provider_preset: preset,
    issuer: azureMatch ? '' : config.issuer ?? '',
    azure_tenant_id: azureMatch ? azureMatch[1] : '',
    client_id: config.client_id ?? '',
    client_secret: '',
    allowed_domains: (config.allowed_domains ?? []).join('\n'),
    default_role: config.default_role ?? 'viewer',
    auto_provision: config.auto_provision ?? false,
    require_verified_email: config.require_verified_email ?? true,
  };
};

const parseDomains = (text: string) => [...new Set(text.split(/[\s,;]+/).map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean))];

interface SsoSettingsCardProps {
  tenantId?: string;
}

/**
 * Single sign-on for one tenant through OpenID Connect (Microsoft Entra ID, Okta, Keycloak, Auth0, Google Workspace, ...).
 * The client secret is write-only: it is never loaded back. SAML 2.0 is not supported.
 */
export const SsoSettingsCard: React.FC<SsoSettingsCardProps> = ({ tenantId }) => {
  const [config, setConfig] = useState<OidcConfig | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<OidcTestResult | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const { confirm, confirmDialog } = useConfirm();

  useEffect(() => {
    if (!tenantId) return;
    let cancelled = false;
    setLoadState('loading');
    getOidcConfig(tenantId)
      .then((loaded) => {
        if (cancelled) return;
        setConfig(loaded);
        setForm(fromConfig(loaded));
        setTestResult(null);
        setFormError(null);
        setLoadState('ready');
      })
      .catch((error) => {
        if (cancelled) return;
        console.error('Error loading SSO settings:', error);
        setLoadState('error');
      });
    return () => { cancelled = true; };
  }, [tenantId, loadAttempt]);

  const update = useCallback(<K extends keyof FormState>(key: K, value: FormState[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setFormError(null);
  }, []);

  const changePreset = (preset: OidcPreset) => {
    setForm((prev) => ({
      ...prev,
      provider_preset: preset,
      // Entra ID's ID tokens carry no email_verified claim unless an optional claim is added
      require_verified_email: preset === 'azure' ? false : prev.provider_preset === 'azure' ? true : prev.require_verified_email,
      ...(preset === 'google' && !prev.issuer ? { issuer: 'https://accounts.google.com' } : {}),
    }));
    setTestResult(null);
    setFormError(null);
  };

  if (!tenantId) return null;

  const isAzure = form.provider_preset === 'azure';
  const preset = PRESETS[form.provider_preset];
  const encryptionMissing = config !== null && !config.encryption_configured;
  const hasSecret = config?.has_client_secret === true;

  const validate = (): string | null => {
    if (isAzure ? !form.azure_tenant_id.trim() : !form.issuer.trim()) return isAzure ? 'Enter the Directory (tenant) ID.' : 'Enter the issuer URL.';
    if (!form.client_id.trim()) return 'Enter the client ID.';
    if (!form.client_secret.trim() && !hasSecret) return 'Enter the client secret.';
    if (parseDomains(form.allowed_domains).length === 0) return 'Add at least one email domain that may sign in (for example acme.com).';
    return null;
  };

  const handleTest = async () => {
    if (isAzure ? !form.azure_tenant_id.trim() : !form.issuer.trim()) {
      setFormError(isAzure ? 'Enter the Directory (tenant) ID first.' : 'Enter the issuer URL first.');
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      setTestResult(await testOidcConnection(
        { provider_preset: form.provider_preset, issuer: form.issuer.trim(), azure_tenant_id: form.azure_tenant_id.trim() },
        tenantId,
      ));
    } catch (error) {
      setTestResult({ ok: false, message: getErrorMessage(error, "Couldn't run the check. Try again.") });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    const problem = validate();
    if (problem) {
      setFormError(problem);
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const saved = await saveOidcConfig({
        enabled: form.enabled,
        provider_preset: form.provider_preset,
        issuer: isAzure ? undefined : form.issuer.trim(),
        azure_tenant_id: isAzure ? form.azure_tenant_id.trim() : undefined,
        client_id: form.client_id.trim(),
        client_secret: form.client_secret.trim() || undefined,
        allowed_domains: parseDomains(form.allowed_domains),
        default_role: form.default_role,
        auto_provision: form.auto_provision,
        require_verified_email: form.require_verified_email,
      }, tenantId);
      setConfig(saved);
      setForm(fromConfig(saved));
      toast.success(saved.enabled ? 'Single sign-on is on' : 'Single sign-on settings saved');
    } catch (error) {
      setFormError(getErrorMessage(error, "Couldn't save the settings. Try again."));
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async () => {
    const ok = await confirm({
      title: 'Remove single sign-on?',
      description: 'People will no longer be able to use the identity provider to sign in. Their accounts stay, and they can sign in with a password.',
      confirmLabel: 'Remove',
      destructive: true,
    });
    if (!ok) return;
    setSaving(true);
    try {
      await deleteOidcConfig(tenantId);
      setLoadAttempt((n) => n + 1);
      toast.success('Single sign-on removed');
    } catch (error) {
      toast.error("Couldn't remove single sign-on", getErrorMessage(error, 'Try again.'));
    } finally {
      setSaving(false);
    }
  };

  const copyRedirect = async () => {
    if (!config) return;
    try {
      await navigator.clipboard.writeText(config.redirect_uri);
      toast.success('Redirect URL copied');
    } catch {
      toast.error("Couldn't copy", 'Select the text and copy it manually.');
    }
  };

  const disabledAll = loadState !== 'ready' || saving || encryptionMissing;

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2">
            <KeyRound className="h-5 w-5" aria-hidden="true" />
            Single sign-on (OpenID Connect)
          </CardTitle>
          {config?.configured && (
            <Badge variant={config.enabled ? 'default' : 'outline'}>{config.enabled ? 'On' : 'Off'}</Badge>
          )}
        </div>
        <CardDescription>
          Let people sign in with your identity provider: Microsoft Entra ID, Okta, Keycloak, Auth0 or Google Workspace.
          SAML 2.0 isn&apos;t supported.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {loadState === 'loading' && (
          <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            Loading…
          </div>
        )}

        {loadState === 'error' && (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/20 bg-destructive/10 p-3">
            <AlertCircle className="h-4 w-4 flex-shrink-0 text-destructive" aria-hidden="true" />
            <p className="flex-1 text-sm text-destructive">Couldn&apos;t load the single sign-on settings.</p>
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setLoadAttempt((n) => n + 1)}>
              <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />
              Try again
            </Button>
          </div>
        )}

        {encryptionMissing && (
          <div role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/10 p-3">
            <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0 text-destructive" aria-hidden="true" />
            <p className="text-sm text-destructive">
              This server can&apos;t store a client secret yet. An administrator needs to set{' '}
              <code className="rounded bg-muted px-1 py-0.5 text-xs">SSO_ENCRYPTION_KEY</code> (or{' '}
              <code className="rounded bg-muted px-1 py-0.5 text-xs">INTEGRATION_ENCRYPTION_KEY</code>) first.
            </p>
          </div>
        )}

        {loadState === 'ready' && config && (
          <>
            <div className="space-y-2">
              <Label htmlFor="sso-redirect">Redirect URL</Label>
              <div className="flex flex-wrap items-center gap-2">
                <Input id="sso-redirect" readOnly value={config.redirect_uri} className="min-h-[44px] max-w-xl font-mono text-sm" onFocus={(e) => e.currentTarget.select()} />
                <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => void copyRedirect()}>
                  <Copy className="mr-2 h-4 w-4" aria-hidden="true" />
                  Copy
                </Button>
              </div>
              <p className="text-sm text-muted-foreground">Register this address as the sign-in redirect (callback) URL in your identity provider.</p>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="sso-preset">Provider</Label>
                <Select value={form.provider_preset} onValueChange={(v) => changePreset(v as OidcPreset)} disabled={disabledAll}>
                  <SelectTrigger id="sso-preset" className="min-h-[44px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(PRESETS) as OidcPreset[]).map((key) => (
                      <SelectItem key={key} value={key}>{PRESETS[key].label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              {isAzure ? (
                <div className="space-y-2">
                  <Label htmlFor="sso-azure-tenant">Directory (tenant) ID</Label>
                  <Input id="sso-azure-tenant" className="min-h-[44px]" placeholder="00000000-0000-0000-0000-000000000000" value={form.azure_tenant_id} onChange={(e) => update('azure_tenant_id', e.target.value)} disabled={disabledAll} autoComplete="off" />
                  <p className="text-sm text-muted-foreground">{preset.hint}</p>
                </div>
              ) : (
                <div className="space-y-2">
                  <Label htmlFor="sso-issuer">Issuer URL</Label>
                  <Input id="sso-issuer" type="url" className="min-h-[44px]" placeholder={preset.issuerPlaceholder} value={form.issuer} onChange={(e) => update('issuer', e.target.value)} disabled={disabledAll} autoComplete="off" />
                  <p className="text-sm text-muted-foreground">{preset.hint}</p>
                </div>
              )}

              <div className="space-y-2">
                <Label htmlFor="sso-client-id">Client ID</Label>
                <Input id="sso-client-id" className="min-h-[44px]" value={form.client_id} onChange={(e) => update('client_id', e.target.value)} disabled={disabledAll} autoComplete="off" />
              </div>

              <div className="space-y-2">
                <Label htmlFor="sso-client-secret">Client secret</Label>
                <Input
                  id="sso-client-secret"
                  type="password"
                  className="min-h-[44px]"
                  placeholder={hasSecret ? 'Saved. Leave empty to keep it.' : ''}
                  value={form.client_secret}
                  onChange={(e) => update('client_secret', e.target.value)}
                  disabled={disabledAll}
                  autoComplete="new-password"
                />
                <p className="text-sm text-muted-foreground">Stored encrypted. It is never shown again.</p>
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="sso-domains">Allowed email domains</Label>
              <Textarea id="sso-domains" rows={3} placeholder={'acme.com\nsubsidiary.acme.com'} value={form.allowed_domains} onChange={(e) => update('allowed_domains', e.target.value)} disabled={disabledAll} />
              <p className="text-sm text-muted-foreground">
                One per line. Only these domains can sign in, and a work email on one of them is how the sign-in page finds your organization.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="sso-role">Role for new people</Label>
                <Select value={form.default_role} onValueChange={(v) => update('default_role', v as 'viewer' | 'agent')} disabled={disabledAll}>
                  <SelectTrigger id="sso-role" className="min-h-[44px]"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="viewer">Customer</SelectItem>
                    <SelectItem value="agent">Agent</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-sm text-muted-foreground">Used when an account is created on first sign-in. Administrators are never created this way.</p>
              </div>
            </div>

            <div className="space-y-4">
              <div className="flex items-center justify-between gap-4">
                <div className="space-y-0.5">
                  <Label htmlFor="sso-auto" className="text-base">Create accounts on first sign-in</Label>
                  <p className="text-sm text-muted-foreground">Off: only people who already have an account (or an invitation) can use single sign-on.</p>
                </div>
                <Switch id="sso-auto" checked={form.auto_provision} onCheckedChange={(v) => update('auto_provision', v)} disabled={disabledAll} />
              </div>
              <div className="flex items-center justify-between gap-4">
                <div className="space-y-0.5">
                  <Label htmlFor="sso-verified" className="text-base">Require a verified email address</Label>
                  <p className="text-sm text-muted-foreground">
                    Keep this on. Turn it off only for Entra ID, whose sign-in tokens don&apos;t say whether the address is verified.
                  </p>
                </div>
                <Switch id="sso-verified" checked={form.require_verified_email} onCheckedChange={(v) => update('require_verified_email', v)} disabled={disabledAll} />
              </div>
              <div className="flex items-center justify-between gap-4">
                <div className="space-y-0.5">
                  <Label htmlFor="sso-enabled" className="text-base">Turn on single sign-on</Label>
                  <p className="text-sm text-muted-foreground">Checks the connection when you save. Password sign-in keeps working.</p>
                </div>
                <Switch id="sso-enabled" checked={form.enabled} onCheckedChange={(v) => update('enabled', v)} disabled={disabledAll} />
              </div>
            </div>

            {testResult && (
              'message' in testResult ? (
                <div role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/10 p-3">
                  <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0 text-destructive" aria-hidden="true" />
                  <p className="text-sm text-destructive">{testResult.message}</p>
                </div>
              ) : (
                <div role="status" className="flex items-start gap-2 rounded-lg border bg-muted/50 p-3">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 flex-shrink-0 text-primary" aria-hidden="true" />
                  <div className="space-y-1 text-sm">
                    <p className="font-semibold">Connection works</p>
                    <p className="break-all text-muted-foreground">Issuer: {testResult.issuer}</p>
                    <p className="text-muted-foreground">Signing: {testResult.signing_algorithms.join(', ')}. PKCE is supported.</p>
                  </div>
                </div>
              )
            )}

            {formError && (
              <div role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/20 bg-destructive/10 p-3">
                <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0 text-destructive" aria-hidden="true" />
                <p className="text-sm text-destructive">{formError}</p>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                {config.configured && (
                  <Button type="button" variant="outline" className="min-h-[44px] border-destructive text-destructive hover:bg-destructive hover:text-destructive-foreground" onClick={() => void handleRemove()} disabled={disabledAll}>
                    Remove
                  </Button>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => void handleTest()} disabled={disabledAll || testing}>
                  {testing && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                  {testing ? 'Checking…' : 'Test connection'}
                </Button>
                <Button type="button" className="min-h-[44px]" onClick={() => void handleSave()} disabled={disabledAll}>
                  {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
                  {saving ? 'Saving…' : 'Save'}
                </Button>
              </div>
            </div>
          </>
        )}
      </CardContent>
      {confirmDialog}
    </Card>
  );
};

export default SsoSettingsCard;
