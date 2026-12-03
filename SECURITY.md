# Security Policy

## Supported versions

FlowTicket is under active development. Security fixes are applied to the `main` branch.

## Reporting a vulnerability

Please do **not** open a public issue for security problems.

Report privately, either by e-mail to **support@growvityhub.com** (put "security" in the subject) or through GitHub Security Advisories:

1. Go to the repository's **Security** tab.
2. Choose **Report a vulnerability**.
3. Describe the issue, the affected component (frontend, a specific service, or deployment manifests), reproduction steps, and the impact you expect.

You can expect an acknowledgement within a few days. We will work with you on a fix and a coordinated disclosure timeline, and credit you in the advisory unless you prefer otherwise.

## Scope notes

- Default credentials, seed accounts and the `.env.example` files are for local development only. Never run them in a shared or production environment.
- Deployment manifests under `k8s/` contain placeholders. Generate your own secrets (see `scripts/generate-production-secrets.sh` and `docs/guides/SECRETS_MANAGEMENT_GUIDE.md`).
- If you find a real credential committed to this repository, report it the same way so it can be rotated.

## Known dependency advisories

`npm audit --omit=dev` reports no critical and no high-severity advisories in the web app, the backend or any service. Moderate advisories remain where there is no fixed version we can take, or where the package is only used while building; this is what each one means for you:

| Package | Where | Why it is still open |
| --- | --- | --- |
| `uuid` (missing buffer bounds check in `v3`/`v5`/`v6` when a caller passes its own buffer) through `aws-sdk` v2, `bull` and `jaeger-client` | web app, backend | Upstream has no fixed release: AWS SDK v2 is in maintenance mode, and the Jaeger exporter is deprecated in favour of OTLP. FlowTicket never calls those `uuid` functions with a caller-supplied buffer. Moving file storage to AWS SDK v3 would remove the `aws-sdk` entry. |
| `glob` and `minimatch` (denial of service through crafted patterns) | web app (build tooling), backend (a Google API client) | Patterns come from the project's own build configuration, never from a request. |
| `@opentelemetry/exporter-jaeger` | backend | Deprecated upstream; only used by `shared/tracing.js` and only when you enable tracing (`OTEL_ENABLED=true`). Prefer the default OTLP exporter. |
| `ip-address` (XSS in the HTML-emitting methods of `Address6`; `Address4` reads leading-zero octets as decimal) through `geoip-lite` 1.4 | backend | `geoip-lite` 1.4 pins an old `ip-address` that only its offline database-update script (`scripts/updatedb.js`) uses; the `lookup` calls FlowTicket makes never reach it, and nothing renders its output as HTML. `geoip-lite` 2 fixes it but declares Node.js 24 as its engine and the images run Node.js 20, so it is not adopted yet. |

Fixed in this release: `react-router` 7 (open redirect, ReDoS), `zod` 4 (memory use on very large arrays), the OpenTelemetry SDK, auto-instrumentations and Prometheus exporter (denial of service through malformed headers, database user name in spans).

OpenTelemetry stays on the 2.x SDK line (`@opentelemetry/sdk-node` 0.223) because the 3.x line needs Node.js 22.15 or newer and the Docker images and CI run Node.js 20. Moving to `geoip-lite` 2 (which clears the `ip-address` entry above) waits for the same Node.js upgrade.

Run `npm audit` yourself before you deploy, and subscribe to this repository's security advisories to hear about fixes.
