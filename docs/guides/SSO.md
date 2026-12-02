# Single sign-on (OpenID Connect)

FlowTicket supports single sign-on through **OpenID Connect (OIDC)**, configured **per tenant**. Any compliant
provider works: Microsoft Entra ID (Azure AD), Okta, Keycloak, Auth0, Google Workspace and others.

**SAML 2.0 is not supported.** No SAML library is a dependency of this project. If your provider only speaks SAML, put
an OIDC-capable broker such as Keycloak in front of it.

Google sign-in for the whole installation (`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`) is a separate, older feature and
keeps working next to this.

## How it works

1. A person clicks **Sign in with SSO** on the login page and enters their work email.
2. The server finds the tenant whose allowed domains include the email's domain and redirects the browser to the
   tenant's identity provider (authorization code flow with **PKCE**, `state` and `nonce`).
3. The provider redirects back to `<API>/auth/oidc/callback`. The server exchanges the code, validates the ID token
   (signature from the provider's JWKS, `iss`, `aud`, `exp`, `nonce`) and requires a verified email address.
4. The person lands in the app with a normal session. The tenant's security policy still applies: two-factor is asked
   for (or its set-up is forced when the tenant requires it), the IP allowlist is checked and session lifetimes follow
   the tenant's settings.

Accounts:

- A returning person is recognised by the provider's stable subject id, not by email.
- On the first sign-in the person is matched to an existing user by email **only if that user is already a member of this
  tenant**. People of other tenants are never pulled in through a tenant's identity provider.
- Without **Create accounts on first sign-in**, only existing users (or invited people) can use SSO. With it, a
  password-less user is created with the configured default role (viewer or agent, never an administrator).
- Platform administrators (`global_admin`) always sign in with their password.
- Only the **allowed email domains** can sign in. At least one is required, public mail domains (gmail.com, ...) are
  refused, and a domain belongs to one tenant.

## Server setup

| Variable | Purpose |
| --- | --- |
| `SSO_ENCRYPTION_KEY` | Encrypts the stored client secrets (AES-256-GCM). 64 hex chars (`openssl rand -hex 32`) or a passphrase. Falls back to `INTEGRATION_ENCRYPTION_KEY`. **Required**: without a key the settings page cannot save. Keep it stable. |
| `OIDC_REDIRECT_URI` | Redirect URL registered at the provider. Default `<PUBLIC_API_URL or API_URL>/auth/oidc/callback`. The settings page shows the exact value. |
| `FRONTEND_URL` | Where the browser is sent after sign-in (`<FRONTEND_URL>/auth/callback`). |
| `OUTBOUND_ALLOW_PRIVATE_HOSTS`, `OUTBOUND_ALLOW_HTTP` | Discovery, token and JWKS requests go through the SSRF guard (https only, no private addresses). A self-hosted provider on a private network needs `OUTBOUND_ALLOW_PRIVATE_HOSTS=true` (and `OUTBOUND_ALLOW_HTTP=true` for plain http). |
| `SSO_TRUST_PROXY` | `trust proxy` of the sso-service (default: loopback and private ranges, where the gateway lives). |

Run the migrations (`npm run migrate`): migration `120_tenant_security_enforcement_and_oidc_sso.sql` creates the tables.

## Configure a tenant

Sign in as a tenant administrator, open **Enterprise > Security > Single sign-on**, choose the provider, fill in the
fields and press **Test connection** (it fetches the provider's discovery document and reports what it found). Then
**Save**, with *Turn on single sign-on* enabled. Saving with it enabled repeats the check.

Register the **Redirect URL** shown on that page at your provider, with the `openid`, `email` and `profile` scopes.
The client secret is write-only: it is never displayed again, and leaving the field empty keeps the stored one.

### Microsoft Entra ID (Azure AD)

1. Entra admin center > **App registrations** > **New registration**. Account type: *Single tenant*. Redirect URI:
   platform **Web**, the URL from the settings page.
2. Copy the **Application (client) ID** and the **Directory (tenant) ID** from the overview page.
3. **Certificates & secrets** > **New client secret**. Copy the secret **value** (not the secret id).
4. In FlowTicket choose *Microsoft Entra ID*, paste the Directory (tenant) ID (the issuer
   `https://login.microsoftonline.com/<tenant-id>/v2.0` is derived), client ID and secret, and add your email domains.
5. Entra ID tokens do not say whether the email address is verified. Because the issuer is pinned to your own
   directory, turn **Require a verified email address** off (choosing the Entra ID preset does this for you). With it
   off, the user principal name is used when a token carries no `email` claim.

Multi-tenant endpoints (`common`, `organizations`, `consumers`) are refused: the issuer must be one directory.

### Okta

1. Okta admin console > **Applications** > **Create App Integration** > **OIDC** > **Web Application**.
2. Sign-in redirect URI: the URL from the settings page. Assign the people or groups that may use it.
3. Copy the **Client ID** and **Client secret**.
4. In FlowTicket choose *Okta* and use your Okta domain as the issuer, for example `https://your-company.okta.com`
   (or `https://your-company.okta.com/oauth2/default` for the default authorization server). The issuer must match
   what `/.well-known/openid-configuration` announces at that address.

### Keycloak

1. In your realm > **Clients** > **Create client**: type *OpenID Connect*, enable **Client authentication**, standard flow only.
2. **Valid redirect URIs**: the URL from the settings page. Under *Advanced*, set **Proof Key for Code Exchange Code
   Challenge Method** to `S256`.
3. **Credentials** tab: copy the client secret. Make sure users have a verified email (the `email_verified` claim comes
   from the user's *Email verified* flag).
4. In FlowTicket choose *Keycloak*, issuer `https://<host>/realms/<realm>`. A Keycloak on a private network needs
   `OUTBOUND_ALLOW_PRIVATE_HOSTS=true` on the server.

### Auth0 and Google Workspace

- **Auth0**: issuer `https://<tenant>.auth0.com/` (keep the trailing slash), a *Regular Web Application*, allowed callback
  URL from the settings page.
- **Google Workspace**: issuer `https://accounts.google.com`, an OAuth client of type *Web application* in Google Cloud
  Console, and the redirect URL from the settings page. Limit sign-in to your company domain with *Allowed email domains*.

## Troubleshooting

| Symptom | Likely cause |
| --- | --- |
| "Test connection" says the address is not allowed | Private / loopback issuer: set `OUTBOUND_ALLOW_PRIVATE_HOSTS=true`, or use an https public address. |
| "announces a different issuer" | The issuer you typed differs from the one in the provider's discovery document (check the trailing slash, `/v2.0`, realm name). |
| Sign-in ends on the login page with "hasn't verified your email" | The provider sent no `email_verified: true`. Verify the user's email there, or (Entra ID) turn the requirement off. |
| "You don't have an account in this workspace" | The person has no account in this tenant and *Create accounts on first sign-in* is off. Invite them or enable it. |
| Token exchange rejected | Wrong client secret, a redirect URL that differs from the registered one, or a provider that requires PKCE to be enabled for the client. |
| Secrets unreadable after a restart | `SSO_ENCRYPTION_KEY` changed. Restore it, or re-enter the client secret in the app. |

## Tenant security policy

The same page area holds the tenant security policy. It is enforced, not just stored:

- **Password rules** (length, character classes, password history) on sign-up, password reset, password change and
  invitation acceptance. A user in several tenants gets the strictest rules of all of them.
- **Idle timeout / maximum session length**: set the lifetime of the refresh token and the access token at sign-in and are
  checked again on every refresh.
- **Require two-factor**: people without it are sent through the two-factor set-up right after signing in (they get no
  session before it is done). Not enforced while the server has no `TWO_FACTOR_ENCRYPTION_KEY`.
- **IP allowlist**: checked at sign-in and on every authenticated request at the gateway, using the real client address
  (configure `GATEWAY_TRUST_PROXY` behind a load balancer). Platform administrators are exempt, and an administrator
  cannot save a list that excludes their own address.
- **Audit log retention**: a daily job deletes audit entries older than the tenant's retention days (90 by default).
  Set `AUDIT_RETENTION_JOB=off` to disable it.

Policies are cached for up to 60 seconds.
