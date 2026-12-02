# FlowTicket Deployment Guide

## All-in-one Docker deployment (recommended)

The default way to run FlowTicket on one machine (a VM, a small server, a NAS, your laptop). One command, four containers, one published port.

```bash
git clone https://github.com/sasidhar8785/flowticket.git
cd flowticket
./install.sh                       # or: ./install.sh --url https://tickets.example.com --port 8080
```

Open the printed URL. **The first account you create becomes the administrator** (`SIGNUP_MODE=first_user_bootstrap`); public sign-up then closes.

### What runs

```
Browser ---> web (nginx :80, published as ${FLOWTICKET_PORT:-8080})
               |  /            static React app (SPA fallback, hashed assets cached for a year)
               |  /api/*       ---> app:3080   API gateway
               |  /auth/google*, /auth/sso/*, /sso/*  ---> app:3080 (Google sign-in)
               |  /socket.io/* ---> app:3021   WebSocket (real-time notifications)
               v
             app  (one container: supervisor + gateway + ~30 services talking over localhost)
               |
        +------+------+
     postgres        redis        (internal network only; nothing is published to the host)
```

- **Same origin**: the browser only ever talks to `web`, so there is no CORS configuration to get wrong. The image is built with `VITE_API_BASE_URL` and `VITE_WEBSOCKET_URL` empty (same origin).
- **`app` start-up**: waits for PostgreSQL, runs `run-migrations.js --strict` (a failing migration stops the start-up), then starts the services. A crashed service is restarted with exponential backoff (1 s up to 30 s); if the gateway cannot stay up (5 crashes in 2 minutes) the container exits non-zero and Docker restarts it. `docker compose stop` forwards SIGTERM to every service.
- **Networks**: `postgres` and `redis` are only on the `backend` network, `web` only on `frontend`; `app` is on both.
- **Data** lives in three named volumes: `flowticket-postgres` (database), `flowticket-redis`, `flowticket-uploads` (ticket attachments).

### Configuration reference (`.env`)

`./install.sh` creates `.env` from [`.env.example`](../.env.example). It never overwrites a value that is already set. After editing `.env`, apply it with `docker compose up -d`.

| Variable | Default | Meaning |
| --- | --- | --- |
| `FLOWTICKET_URL` | `http://localhost:8080` | Public address (scheme + host + port, no trailing slash). Used for CORS, links in e-mails, password reset and the Google redirect. Must match what users type. |
| `FLOWTICKET_PORT` | `8080` | Host port of the web container. |
| `FLOWTICKET_BIND` | `0.0.0.0` | Interface to bind the port to (`127.0.0.1` behind a local reverse proxy). |
| `SIGNUP_MODE` | `first_user_bootstrap` | `first_user_bootstrap`, `invite_only` or `open`. |
| `POSTGRES_PASSWORD`, `REDIS_PASSWORD` | generated | Internal passwords. Changing `POSTGRES_PASSWORD` after the first start does not change the existing database user; change it inside Postgres too. |
| `JWT_SECRET`, `JWT_REFRESH_SECRET`, `SERVICE_KEY`, `SESSION_SECRET` | generated | Token and session signing, service-to-service key (at least 32 characters each; the refresh secret must differ from the JWT secret). Rotating them signs everyone out. |
| `INTEGRATION_ENCRYPTION_KEY`, `TWO_FACTOR_ENCRYPTION_KEY` | generated | Encrypt stored integration credentials and authenticator secrets. **Never change after you have data**, and back them up with the database. |
| `METRICS_TOKEN` | generated | Bearer token for `/metrics`. The metrics endpoint is not reachable through the web container. |
| `FLOWTICKET_DISABLE_SERVICES` | empty | Comma separated services that do not start (see below). |
| `FLOWTICKET_SERVICE_HEAP_MB` | `256` | Heap cap of every service process. |
| `DB_MAX_CONNECTIONS` | `5` | Database pool size per service. Postgres allows 200 connections. |
| `LOG_LEVEL` | `info` | `error`, `warn`, `info`, `debug`. |

The services refuse to start in production with missing or weak secrets. That is intended: `app` prints exactly which settings are missing and exits.

### File uploads

Every upload (ticket and comment attachments, e-mail attachments, profile pictures, the organisation logo) goes through one policy, `backend-ex/shared/upload-policy.cjs`. The browser reads the live values from `GET /api/files/policy`, so the hints, `accept=` lists and error messages always match the server. Set the variables in `.env` (empty = default), then `docker compose up -d`.

| Variable | Default | Meaning |
| --- | --- | --- |
| `MAX_FILE_SIZE` | `26214400` (25 MB) | Bytes per file. Larger files are refused with HTTP 413. |
| `MAX_FILES` | `10` | Files per upload. |
| `MAX_UPLOAD_REQUEST_SIZE` | `52428800` (50 MB) | Bytes per upload request, all files together (refused with 413 before the body is read). The web container lets up to 64 MB through (`docker/web/nginx.conf`, `location = /api/files/upload`); raise both together. Behind your own proxy or ingress, raise its body limit too (Kubernetes ingress-nginx: `proxy-body-size`). |
| `UPLOAD_MAX_IMAGE_PIXELS` | `64000000` | Images with more pixels (width x height) are refused (decompression bombs). |
| `AVATAR_MAX_BYTES`, `TENANT_LOGO_MAX_BYTES` | 2 MB, 200 KB | Profile picture and organisation logo. |
| `UPLOAD_ALLOWED_EXTENSIONS` | all of the list below | Comma separated; narrows the allow-list (for example `jpg,png,pdf`). It can never add types. |
| `UPLOAD_ZIP_MAX_ENTRIES`, `UPLOAD_ZIP_MAX_UNCOMPRESSED_MB` | `5000`, `1024` | ZIP and Office files with more entries, or that claim to expand beyond this, are refused. |
| `UPLOAD_ZIP_ALLOW_EXECUTABLES` | `false` | `true` lets ZIP files contain programs (`.exe`, `.bat`, `.jar`, ...). |

**Accepted types:** JPG, PNG, GIF, WebP, PDF, TXT, LOG, CSV, JSON, DOC, DOCX, XLS, XLSX, PPT, PPTX, ZIP. The extension must be on this list and the content must really be that type (the type the browser claims is ignored). Refused whatever the name says: programs and scripts (`.exe`, `.bat`, `.sh`, `.js`, `.ps1`, `.jar`, `.msi`, `.dmg`, `.hta`, `.lnk`, `.php`), web pages and SVG, macro-enabled Office files, names with a program extension anywhere in them (`invoice.pdf.exe`, `shell.php.txt`), executables disguised as documents, text files that are really HTML/SVG/PHP, images with hidden script, images above the pixel limit, empty files, and ZIP files with path traversal (zip-slip), nested archives, programs, or an implausible expansion ratio (zip bombs). Office files containing macros (`vbaProject.bin`) are refused.

**What happens to an accepted file:** it is stored under a random server-generated name (`<uuid>_file.<ext>`; the real name only lives in the database, cleaned of paths, control and right-to-left characters), with the type found by inspecting its content. GPS position, XMP and Photoshop/IPTC metadata are removed from JPEG and PNG images. Downloads need a signed-in user of the same tenant (customers only see their own tickets' attachments, never internal notes), are always sent as an attachment with `X-Content-Type-Options: nosniff` and a sandbox CSP, and are never rendered by the app origin. Uploads need a ticket; the tenant's plan storage quota is checked before and after inspection.

**Optional virus scan.** FlowTicket does not ship or start an antivirus. If you run ClamAV yourself (for example the `clamav/clamav` image next to the app, never published to the internet), set:

| Variable | Default | Meaning |
| --- | --- | --- |
| `UPLOAD_SCAN_CLAMD` | empty (scan off) | `host:port` of clamd, for example `clamav:3310`. Every upload (attachments, e-mail attachments, avatars) is streamed to it (INSTREAM) after the checks above. |
| `UPLOAD_SCAN_FAIL_MODE` | `closed` | When clamd is unreachable or times out: `closed` refuses the upload (HTTP 503, "virus scanner is unavailable"); `open` accepts it and logs a warning. An infected file is always refused (HTTP 422). |
| `UPLOAD_SCAN_TIMEOUT_MS` | `15000` | Connect and scan time limit. |

Set clamd's `StreamMaxLength` (and `MaxFileSize`) in `clamd.conf` to at least `MAX_FILE_SIZE`, otherwise large files count as a scanner outage. Without `UPLOAD_SCAN_CLAMD`, files are checked for type and structure only, not for malware: agents should open attachments from unknown senders with the usual care.

### Memory and optional services

Every service is a Node.js process with its own heap cap (`FLOWTICKET_SERVICE_HEAP_MB`, default 256 MB). Measured on an idle instance (`docker stats`, Docker on arm64, Node 20): the `app` container uses about **0.8 GiB** with the default 24 services and about **1.0 GiB** with all 30; PostgreSQL adds about 60 MB, Redis and nginx about 15 MB. Plan for **2 GiB RAM** for a small team and 4 GiB if you also build on the same machine. Images: `flowticket-app` is about 1.6 GB on disk (234 MB compressed), `flowticket-web` about 100 MB.

Six services are **switched off by default** (`FLOWTICKET_DISABLE_SERVICES` in `.env`): `performance` (forks one worker per CPU core), `ai-enhanced`, `ai-assistant`, `security-hardening`, `cloud-monitoring` and `docs`. The API gateway has no route to any of them and no other service depends on them, so the web app does not use them. Set `FLOWTICKET_DISABLE_SERVICES=` (empty) to start all 30.

To change what runs, edit `.env` and run `docker compose up -d`:

```
# default
FLOWTICKET_DISABLE_SERVICES=performance,ai-enhanced,ai-assistant,security-hardening,cloud-monitoring,docs
# lean: also drop the experimental services (their screens then show an error)
FLOWTICKET_DISABLE_SERVICES=performance,ai-enhanced,ai-assistant,security-hardening,cloud-monitoring,docs,advanced-analytics,ioc,zero-trust,api-security
```

Service keys are listed in `backend-ex/shared/service-registry.cjs`. The gateway answers `502`/`503` for the routes of a service that is not running. Keep the core on (gateway, auth, user, tenant, ticket, workflow, notification, files, configuration, websocket, board, sla, kb, cmdb, reports, analytics, sso, integration, agent-assignment, search).

### HTTPS (reverse proxy)

The web container speaks plain HTTP on `FLOWTICKET_PORT`. For anything beyond your own machine put a TLS terminating proxy in front and tell FlowTicket its public address.

1. Point a DNS name at the server and set `FLOWTICKET_URL=https://tickets.example.com` in `.env`.
2. Bind the web container to localhost only, so nothing can bypass TLS: set `FLOWTICKET_BIND=127.0.0.1` (and `FLOWTICKET_PORT` if 8080 is taken) in `.env`.
3. Caddy (automatic Let's Encrypt certificates) in front of it, `/etc/caddy/Caddyfile`:

   ```
   tickets.example.com {
       reverse_proxy 127.0.0.1:8080
   }
   ```

   Caddy forwards WebSockets automatically. With nginx or Traefik make sure `Upgrade`/`Connection` headers are forwarded for `/socket.io/`.
4. `docker compose up -d`.

Behind another proxy the backend's rate limiting sees the proxy's address instead of each visitor's; this is fine for a small team.

### Upgrade

```bash
./install.sh --upgrade        # git pull --ff-only, rebuild with fresh base images, restart, wait until healthy
```

Migrations run automatically when `app` starts and are forward-only: take a backup first (below).

### Backup and restore

```bash
./install.sh backup                       # -> backups/flowticket-20260131-120000.sql.gz
                                          #    backups/flowticket-20260131-120000-uploads.tar.gz
./install.sh restore                      # newest backup in ./backups (asks for confirmation)
./install.sh restore backups/flowticket-20260131-120000.sql.gz
./install.sh restore --yes                # no prompt (scripts, cron)
```

- `backup` runs `pg_dump` inside the `postgres` container (a consistent snapshot, no downtime) and archives the attachments directory `/app/uploads` (the `flowticket-uploads` volume, where the files service stores ticket attachments) from the `app` container. Files are timestamped and written to `./backups` (override with `FLOWTICKET_BACKUP_DIR`). Old backups are not deleted; rotate them yourself, for example `find backups -mtime +30 -delete` in a nightly cron job next to `./install.sh backup`.
- `restore` first loads the dump into a scratch database; only if that succeeds does it stop the application, swap the database in and restore the attachments from the matching `-uploads` archive (if there is none, attachments are left alone). A broken dump therefore never destroys the current data. Everything created after the backup is gone: it asks you to type `restore` unless you pass `--yes`. When the application starts again, migrations that are newer than the backup are applied automatically.
- **Keep `.env` safe too.** It is not part of the backup (it holds secrets). A restore needs the same `INTEGRATION_ENCRYPTION_KEY` and `TWO_FACTOR_ENCRYPTION_KEY`, otherwise 2FA secrets and integration credentials in the dump cannot be decrypted.
- Disaster recovery on a new machine: clone the repository, copy your saved `.env` and the backup files over, run `./install.sh` (creates an empty installation), then `./install.sh restore --yes`.

Plain commands, if you prefer them:

```bash
docker compose exec -T postgres pg_dump -U flowticket --no-owner --no-privileges flowticket | gzip > flowticket.sql.gz
```

### Upgrading an existing installation (and the migration consolidation)

```bash
./install.sh backup
./install.sh --upgrade        # git pull --ff-only, rebuild with fresh base images, restart, wait until healthy
```

Database changes ship as SQL files in `backend-ex/database/migrations/`, applied in file-name order when `app` starts (`run-migrations.js --strict`: the first failing file stops the start-up, the container logs say which statement failed, and the previous database content stays untouched because every file runs in one transaction). Applied files are recorded in the `migration_history` table.

The migration set was consolidated: the old `database/init/*.sql` scripts and a few superseded files were replaced by `000_base_schema.sql` and renumbered files. What this means for a database that already exists:

- **Database created through this runner (it has a `migration_history` table with the file names)**: nothing to do. Recorded files are skipped and only new ones run. A file that was edited after it ran produces a warning ("checksum differs") and is not re-run.
- **Database created by the old `database/init` scripts, by hand, or with renamed/removed migration files (no matching `migration_history` rows)**: every unrecorded file runs again. Statements that fail only because the object already exists (table, column, index, constraint, function, type) are skipped, anything missing is added, and the file is then recorded. Verified: truncating `migration_history` on a fully populated database and running the migration runner (what `app` does on start) re-applied all 60 files, skipped the already-existing objects of 13 of them, kept all data, and recorded everything again. The first start after such an upgrade therefore takes a little longer and logs "already-existing statement(s) skipped". Seed `INSERT`s in migrations must be idempotent (`ON CONFLICT DO NOTHING`) for this to work; keep that rule when you add migrations.
- **If the first start after the upgrade fails** (`docker compose logs app` shows `Migration failed` with the statement): nothing was half-applied. Do not edit the database by hand. Report the log and go back to the previous version: `git checkout <previous release>`, `./install.sh` (rebuilds the old images), then `./install.sh restore --yes` to put the backup you just took in place.

### Stop, remove

```bash
docker compose stop             # stop, keep everything
docker compose down             # remove containers and networks, KEEP the data volumes
docker compose down -v          # also DELETE the database, cache and uploads (irreversible)
```

### Optional integrations

Everything below is off until configured in `.env` (then `docker compose up -d`). Per-tenant integrations (Slack, Teams, GitHub, Jira, Twilio, SendGrid, Zapier) are configured inside the app and stored encrypted with `INTEGRATION_ENCRYPTION_KEY`.

| Feature | Variables |
| --- | --- |
| E-mail (invitations, password reset, notifications) | `EMAIL_FROM`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_REQUIRE_TLS` or `SENDGRID_API_KEY`. Without them the app runs and shows e-mail as "Not configured". |
| Google sign-in | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, optional `SSO_ALLOWED_DOMAINS`. Register `<FLOWTICKET_URL>/auth/google/callback` as the redirect URI. |
| LLM smart replies | `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` (otherwise template replies). |
| Outbound webhook signing | `WEBHOOK_SECRET`. |

The search service starts without MeiliSearch (indexing is deferred). MeiliSearch, the monitoring stack (Prometheus, Grafana, Loki, Jaeger) and Elastic APM are optional profiles of the advanced compose file below; they are not part of the all-in-one stack.

### Troubleshooting

| Symptom | Check |
| --- | --- |
| `./install.sh` stops with "not healthy" | `docker compose logs app`: missing secret, failed migration or no database. |
| Browser shows CORS or sign-in errors | `FLOWTICKET_URL` must equal the address in the browser bar exactly (including the port). |
| Port already in use | `./install.sh --port 8090` (or set `FLOWTICKET_PORT`). |
| A service keeps restarting | `docker compose logs app \| grep <service-name>`; disable it with `FLOWTICKET_DISABLE_SERVICES` if you do not need it. |
| Out of memory | See "Memory and optional services". |

### Advanced: one container per service

`backend-ex/docker-compose.yml` (profile `app`) runs the gateway and every service in its own container (about 30), plus optional Meilisearch and a monitoring stack. Use it to debug or scale a single service, not as your first install. It needs the secrets in `backend-ex/.env` (see `backend-ex/.env.example`):

```bash
cd backend-ex
cp .env.example .env            # set NODE_ENV=production, secrets, passwords
docker compose --profile app up -d --build
```

---

## 🚀 Deployment Options

FlowTicket Enterprise supports two deployment models (for a single server, start with the all-in-one Docker deployment above):

1. **SaaS (Software as a Service)** - Multi-tenant cloud deployment
2. **On-Premise / Private Cloud** - Single-tenant dedicated deployment

---

## 📋 System Requirements

### Minimum Requirements (Small - Up to 50 users)
- **CPU**: 4 cores
- **RAM**: 16 GB
- **Storage**: 100 GB SSD
- **Database**: PostgreSQL 15+
- **Cache**: Redis 7+
- **Search**: MeiliSearch v1.4+

### Recommended (Medium - Up to 500 users)
- **CPU**: 8 cores
- **RAM**: 32 GB
- **Storage**: 500 GB SSD
- **Nodes**: 3 for high availability

### Enterprise (Large - 500+ users)
- **CPU**: 16+ cores per node
- **RAM**: 64 GB per node
- **Storage**: 1 TB+ SSD (NVMe recommended)
- **Nodes**: 5+ for high availability
- **Load Balancer**: Required

---

## 🏢 SaaS Deployment (Multi-Tenant)

### Architecture Overview
```
                    ┌─────────────────┐
                    │   CloudFlare    │
                    │   (CDN + WAF)   │
                    └────────┬────────┘
                             │
                    ┌────────▼────────┐
                    │   Ingress       │
                    │   Controller    │
                    └────────┬────────┘
                             │
        ┌────────────────────┼────────────────────┐
        │                    │                    │
┌───────▼───────┐   ┌───────▼───────┐   ┌───────▼───────┐
│   Frontend    │   │  API Gateway  │   │  WebSocket    │
│   (React)     │   │   (Port 3080) │   │   Server      │
└───────────────┘   └───────┬───────┘   └───────────────┘
                            │
        ┌───────────────────┼───────────────────┐
        │                   │                   │
┌───────▼───────┐  ┌───────▼───────┐  ┌───────▼───────┐
│ Microservices │  │ Microservices │  │ Microservices │
│   (Group A)   │  │   (Group B)   │  │   (Group C)   │
└───────┬───────┘  └───────┬───────┘  └───────┬───────┘
        │                  │                  │
        └──────────────────┼──────────────────┘
                           │
        ┌──────────────────┼──────────────────┐
        │                  │                  │
┌───────▼───────┐  ┌───────▼───────┐  ┌───────▼───────┐
│  PostgreSQL   │  │    Redis      │  │  MeiliSearch  │
│   Cluster     │  │   Cluster     │  │   Cluster     │
└───────────────┘  └───────────────┘  └───────────────┘
```

### Kubernetes Deployment

#### 1. Prerequisites
```bash
# Install required tools
brew install kubectl helm kustomize

# Configure kubectl
aws eks update-kubeconfig --region us-east-1 --name flowticket-cluster
# OR for GKE
gcloud container clusters get-credentials flowticket-cluster --zone us-central1-a
# OR for AKS
az aks get-credentials --resource-group flowticket-rg --name flowticket-cluster
```

#### 2. Create Namespace
```bash
kubectl apply -f k8s/base/namespace.yaml
```

#### 3. Install Secrets
```bash
# Create secrets from environment
kubectl create secret generic flowticket-secrets \
  --from-literal=jwt-secret='your-super-secret-jwt-key-2024' \
  --from-literal=db-password='your-db-password' \
  --from-literal=redis-password='your-redis-password' \
  --from-literal=meilisearch-key='your-meilisearch-key' \
  --namespace flowticket
```

#### 4. Deploy Infrastructure
```bash
# PostgreSQL
kubectl apply -f k8s/infrastructure/postgres-statefulset.yaml

# Redis
kubectl apply -f k8s/infrastructure/redis-statefulset.yaml

# MeiliSearch
kubectl apply -f k8s/infrastructure/meilisearch-statefulset.yaml

# Wait for infrastructure to be ready
kubectl wait --for=condition=ready pod -l app=postgres --timeout=300s -n flowticket
kubectl wait --for=condition=ready pod -l app=redis --timeout=300s -n flowticket
kubectl wait --for=condition=ready pod -l app=meilisearch --timeout=300s -n flowticket
```

#### 5. Deploy Microservices
```bash
# Deploy all services
kubectl apply -f k8s/services/

# Verify deployments
kubectl get deployments -n flowticket
kubectl get pods -n flowticket
```

#### 6. Configure Ingress
```bash
# Install NGINX Ingress Controller
kubectl apply -f https://raw.githubusercontent.com/kubernetes/ingress-nginx/controller-v1.8.0/deploy/static/provider/cloud/deploy.yaml

# Install cert-manager for TLS
kubectl apply -f https://github.com/cert-manager/cert-manager/releases/download/v1.13.0/cert-manager.yaml

# Apply ingress configuration
kubectl apply -f k8s/infrastructure/ingress.yaml
```

#### 7. Configure Auto-scaling
```bash
# Apply HPA for critical services
kubectl apply -f k8s/autoscaling/hpa.yaml

# Verify HPA
kubectl get hpa -n flowticket
```

### Docker Compose (Development/Staging)

For a single host use the [all-in-one deployment](#all-in-one-docker-deployment-recommended) (`./install.sh`). The per-service layout in `backend-ex/docker-compose.yml` is described under "Advanced: one container per service".

---

## 🏠 On-Premise Deployment (Single-Tenant)

### Architecture Overview
```
                    ┌─────────────────┐
                    │   Load         │
                    │   Balancer     │
                    │   (HAProxy)    │
                    └────────┬────────┘
                             │
        ┌────────────────────┼────────────────────┐
        │                    │                    │
┌───────▼───────┐   ┌───────▼───────┐   ┌───────▼───────┐
│   Node 1      │   │   Node 2      │   │   Node 3      │
│  All Services │   │  All Services │   │  All Services │
└───────┬───────┘   └───────┬───────┘   └───────┬───────┘
        │                   │                   │
        └───────────────────┼───────────────────┘
                            │
        ┌───────────────────┼───────────────────┐
        │                   │                   │
┌───────▼───────┐   ┌───────▼───────┐   ┌───────▼───────┐
│  PostgreSQL   │   │    Redis      │   │  MeiliSearch  │
│   Primary     │   │    Primary    │   │               │
│  + Replica    │   │   + Replica   │   │               │
└───────────────┘   └───────────────┘   └───────────────┘
```

### VM/Bare Metal Installation

#### 1. System Preparation
```bash
# Update system
sudo apt update && sudo apt upgrade -y

# Install Node.js 20 LTS
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install -y nodejs

# Install PM2
sudo npm install -g pm2

# Install Docker (optional, for databases)
curl -fsSL https://get.docker.com | sudo bash
sudo usermod -aG docker $USER
```

#### 2. Clone Repository
```bash
git clone https://github.com/sasidhar8785/flowticket.git
cd flowticket
```

#### 3. Configure Environment
```bash
# Copy example environment
cp backend-ex/.env.example backend-ex/.env

# Edit configuration
nano backend-ex/.env
```

**Required Environment Variables:**
```env
# Database
DB_HOST=your-postgres-host
DB_PORT=5432
DB_USER=flowticket
DB_PASSWORD=your-secure-password
DB_NAME=flowticket
DATABASE_URL=postgresql://flowticket:your-secure-password@your-postgres-host:5432/flowticket

# Redis
REDIS_URL=redis://:your-redis-password@your-redis-host:6379
REDIS_PASSWORD=your-redis-password

# MeiliSearch
MEILI_HOST=http://your-meilisearch-host:7700
MEILI_MASTER_KEY=your-meilisearch-key

# Security
JWT_SECRET=your-256-bit-secret-key-minimum-32-characters
JWT_REFRESH_SECRET=your-refresh-token-secret-key

# Application
NODE_ENV=production
CORS_ORIGINS=https://yourdomain.com
```

#### 4. Install Dependencies
```bash
# Backend
cd backend-ex
npm ci --production

# Frontend
cd ../
npm ci
```

#### 5. Build Frontend
```bash
npm run build
```

#### 6. Initialize Database
```bash
cd backend-ex

# Run migrations
psql -h $DB_HOST -U $DB_USER -d $DB_NAME -f database/schema.sql
psql -h $DB_HOST -U $DB_USER -d $DB_NAME -f migrations/007_enterprise_security_features.sql
```

#### 7. Start Services
```bash
# Production mode
pm2 start ecosystem.config.cjs --env production

# Save PM2 configuration
pm2 save

# Setup PM2 startup script
pm2 startup
```

#### 8. Configure Reverse Proxy (Nginx)
```nginx
# /etc/nginx/sites-available/flowticket
upstream api_gateway {
    server localhost:3080;
    keepalive 32;
}

server {
    listen 443 ssl http2;
    server_name api.yourdomain.com;

    ssl_certificate /etc/letsencrypt/live/yourdomain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/yourdomain.com/privkey.pem;
    
    # Security headers
    add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
    add_header X-Frame-Options "SAMEORIGIN" always;
    add_header X-Content-Type-Options "nosniff" always;
    add_header X-XSS-Protection "1; mode=block" always;

    location / {
        proxy_pass http://api_gateway;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_cache_bypass $http_upgrade;
        
        # Timeouts
        proxy_connect_timeout 60s;
        proxy_send_timeout 60s;
        proxy_read_timeout 60s;
    }
}

server {
    listen 443 ssl http2;
    server_name yourdomain.com;

    ssl_certificate /etc/letsencrypt/live/yourdomain.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/yourdomain.com/privkey.pem;

    root /var/www/flowticket/dist;
    index index.html;

    location / {
        try_files $uri $uri/ /index.html;
    }

    location /assets {
        expires 1y;
        add_header Cache-Control "public, immutable";
    }
}
```

---

## 🔒 Security Configuration

### SSL/TLS Setup
```bash
# Install certbot
sudo apt install certbot python3-certbot-nginx

# Obtain certificate
sudo certbot --nginx -d yourdomain.com -d api.yourdomain.com
```

### Firewall Configuration
```bash
# UFW setup
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow ssh
sudo ufw allow http
sudo ufw allow https
sudo ufw enable
```

### Database Security
```sql
-- Create restricted user for application
CREATE USER flowticket_app WITH ENCRYPTED PASSWORD 'app-password';
GRANT CONNECT ON DATABASE flowticket TO flowticket_app;
GRANT USAGE ON SCHEMA public TO flowticket_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO flowticket_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO flowticket_app;
```

---

## 📊 Monitoring and alerts

**What is exposed.** Every service (and the API gateway) answers `GET /metrics` in the Prometheus text format: HTTP request, error and latency metrics, process and Node.js metrics, plus the help desk families listed below. The gateway requires `Authorization: Bearer <METRICS_TOKEN>` (or a global-admin token); the other services answer on their internal port without a token, so keep those ports on the private network (the compose files publish them on `127.0.0.1` only). Nothing under `/metrics` is reachable through the web container.

**What is provided, and what is not.** A ready Prometheus + Alertmanager + Grafana + Loki stack is part of the repository but it is **optional and not started by `./install.sh`**: the one-command all-in-one install does not include it. The configuration is checked statically in CI (`cd backend-ex && npm run check:monitoring`: every metric used by an alert rule or a dashboard panel must be declared by a service, scrape targets must be services of the registry, Alertmanager routes must be valid, Loki panels may only select labels promtail sets). It was also run for real (see "What was verified" below); on your own server still open Prometheus > Status > Targets and make sure all targets are `UP`.

**Start it.** Two variants, same rules, dashboards and alert routing. Both need the gateway's `METRICS_TOKEN` (any random string of at least 16 characters, set it in `backend-ex/.env` for the gateway and pass the same value to Prometheus).

*A. Services run in containers* (the `app` profile, one container per service; reads `backend-ex/.env`, see `backend-ex/.env.example`):

```bash
cd backend-ex
docker compose --profile app --profile monitoring up -d
```

*B. Services run directly on the host* (`npm run dev:all`, PM2, systemd): Prometheus reaches them through `host.docker.internal`, the exporters connect to the host's PostgreSQL and Redis:

```bash
cd backend-ex/monitoring
METRICS_TOKEN=<same value as the gateway> \
DB_HOST_PORT=5432 DB_USER=flowticket DB_PASSWORD=<db password> DB_NAME=flowticket \
REDIS_HOST_PORT=6379 REDIS_PASSWORD=<redis password> \
docker compose -f docker-compose.monitoring.yml up -d
```

Variant B publishes Prometheus on `127.0.0.1:9090`, Alertmanager `9093`, Grafana `3000`, Loki `3100`, Jaeger `16686`, and reads the service logs from `backend-ex/logs` (promtail labels every line with `service_name`). Stop it with `docker compose -f docker-compose.monitoring.yml down` (add `-v` to delete the stored metrics).

| Component | Address (bound to 127.0.0.1) |
| --- | --- |
| Prometheus (metrics, alert state) | http://localhost:9090 (Alerts: `/alerts`, Targets: `/targets`) |
| Alertmanager (routing, silences) | http://localhost:9093 |
| Grafana (dashboards: Service Overview, System Overview, Service Map, Business Metrics, Security & SIEM, Logs) | http://localhost:3000, user `admin`, password `GRAFANA_ADMIN_PASSWORD` (default `admin`: change it before exposing the port) |

**Alerts, in plain language.** Severity `critical` is meant to wake someone, `warning` to be read within the day.

| Alert | Fires when |
| --- | --- |
| MonitoringTargetsMissing (critical) | Prometheus has no FlowTicket service target at all: the monitoring itself is broken. |
| ServiceDown / ServiceTargetDown (critical), SearchServiceDown, ZeroTrustGatewayDown, SLAServiceDown | A service cannot be scraped for 1 to 2 minutes (down, unreachable, or the gateway's `METRICS_TOKEN` does not match). |
| ServiceUnhealthy (critical), HighServiceRestarts | Fewer than 25 services are up; a service restarted more than 5 times in an hour. |
| HighErrorRate / ServiceHighErrorRate, ServiceCriticalErrorRate, AvailabilitySLABreach | 5xx answers above 5% (warning) or 10% (critical) of a service's requests; 24-hour availability below 99.9%. |
| HighResponseTime, CriticalResponseTime, HighRequestLatency, HighSearchLatency | The slowest 5% of requests take longer than 2 s (critical: 5 s); search longer than 1 s. |
| HighRequestRate | More than 1000 requests per second in total. |
| DatabaseConnectionsHigh / Critical | A service uses more than 80% (95%) of its database connection pool. |
| ServiceHighMemoryUsage, CriticalMemoryUsage | A service process uses more than 400 MB (500 MB). |
| HighMemoryUsage, HighCPUUsage, DiskSpaceLow | The host is above 85% memory, 80% CPU, or has less than 15% free disk (node-exporter). |
| PostgreSQLDown, PostgreSQLHighConnections, PostgreSQLSlowQueries, RedisDown, RedisHighMemory, RedisHighKeyEviction | The database or cache is down, near its connection or memory limit, or runs a transaction longer than 60 s (exporters). |
| SLABreach / CriticalSLABreach | Less than 90% (80%) of SLA-tracked tickets of the last 30 days met their first-response and resolution targets. |
| HighTicketBacklog | More than 100 tickets are in status open (all tenants together). |
| LowCustomerSatisfaction | Fewer than 70% of the satisfaction answers of the last 30 days are rated good (at least 10 answers). |
| WorkflowExecutionFailures | More than 5 workflow executions failed in 10 minutes. |
| WebSocketConnectionsDrop | 50 or more real-time connections were lost within 5 minutes. |
| HighFailedLogins, HighAuthFailures, SuspiciousLoginActivity | Failed sign-ins (wrong password or two-step code, or refused by the failure limit) above 20, 30 and 60 per minute. |
| TenantIsolationBreach | A signed-in user asked for another tenant's data; the guard answered 403 and no data was returned. Check the service log for who. |
| PrometheusHighMemory, LokiDown, AlertmanagerDown | The monitoring stack itself is unhealthy. |

The help desk metrics behind these alerts: `tickets_by_status`, `tickets_active`, `ticket_operations_total`, `ticket_status_changes_total`, `csat_satisfied_ratio`, `sla_breaches_total`, `sla_warnings_total`, `sla_compliance_ratio`, `auth_attempts_total`, `auth_token_operations_total`, `auth_active_sessions`, `workflow_executions_total`, `websocket_connections_active`, `tenant_isolation_violations_total`, `db_pool_connections`, `db_queries_total`, `cache_operations_total`. Labels are small fixed sets; no user, tenant or ticket ids ever appear in a label.

**What you must configure: where alerts go.** `backend-ex/monitoring/alertmanager/alertmanager.yml` ships without any destination, so alerts are only visible in the Alertmanager and Prometheus pages. Open the file, follow the `ADMIN` comments, and add an e-mail (SMTP) address, a chat webhook or any generic webhook to the receivers; keep secrets in files next to it (`url_file`, `api_url_file`, `smtp_auth_password_file`) instead of the YAML, then `docker compose --profile monitoring restart alertmanager` (variant B: `docker compose -f docker-compose.monitoring.yml restart alertmanager`). Send yourself a test alert once (`curl -X POST http://localhost:9093/api/v2/alerts -H 'Content-Type: application/json' -d '[{"labels":{"alertname":"TestAlert","severity":"warning"}}]'`).

**What was verified (2026-12-02, Prometheus 2.47.0, Alertmanager 0.26.0, Grafana 10.1.0, node-exporter 1.7.0, Loki/promtail 2.9.0, on OrbStack, 31 FlowTicket services on the host).** `promtool check config` / `check rules` and `amtool check-config` pass. With variant B all 31 FlowTicket targets (30 services plus the gateway, scraped with its bearer token) and the PostgreSQL, Redis, node, Loki, Grafana, Alertmanager and Prometheus targets were `up`; the 43 rules loaded with no evaluation error; Grafana came up with the three datasources and all 6 dashboards, and all 84 panel queries ran against Prometheus/Loki without error and with data (a few legitimately show 0 on an idle system: ticket status changes, database pool in use, blocked cross-tenant requests). With variant A the Prometheus token entrypoint, Alertmanager, Grafana (healthcheck, 6 dashboards) and node-exporter were started and behaved the same; the full `app` profile (all service containers) was not run. End to end alerting: stopping one service made `ServiceDown` (and `ServiceTargetDown`, suppressed by the inhibit rule) fire in Prometheus and Alertmanager and reach a test webhook after about 80 seconds; starting it again sent the `resolved` notification. The counters `auth_attempts_total{result="mfa_failed"}`, `sla_breaches_total`, `sla_warnings_total`, `db_errors_total`, `cache_operations_total{result="miss"}` and `workflow_executions_total{status="failed"}` were each triggered through the real application once and seen rising.

Notes from that run: inside Docker Desktop / OrbStack node-exporter describes the Linux VM (its CPU, memory and disk), not the Mac; `DiskSpaceLow` looks at every real filesystem, not at `/`. Jaeger is started but no service sends traces to it yet.

**Kubernetes.** `k8s/monitoring/` holds the same checks as ConfigMaps. Prometheus finds the service pods by their `app` label and the container port named `http`. For the gateway create the `flowticket-metrics-token` secret in both namespaces (commands are in `k8s/monitoring/prometheus-config.yaml`) and fill the placeholders in `k8s/monitoring/alertmanager-deployment.yaml` (marked `CONFIGURE THIS`). The in-app Admin > Operations page is separate from all of this.

### Log Aggregation
```bash
# Configure log rotation
sudo nano /etc/logrotate.d/flowticket
```

```
/var/log/flowticket/*.log {
    daily
    rotate 14
    compress
    delaycompress
    missingok
    notifempty
    create 0640 flowticket flowticket
}
```

---

## 🔄 Backup & Disaster Recovery

### Automated Backups
```bash
# Database backup script
#!/bin/bash
BACKUP_DIR=/backups/postgres
DATE=$(date +%Y%m%d_%H%M%S)

pg_dump -h localhost -U flowticket -d flowticket | gzip > $BACKUP_DIR/flowticket_$DATE.sql.gz

# Keep last 30 days
find $BACKUP_DIR -type f -mtime +30 -delete
```

### Restore Procedure
```bash
# Restore from backup
gunzip -c /backups/postgres/flowticket_20251001_120000.sql.gz | psql -h localhost -U flowticket -d flowticket
```

---

## 🚀 Scaling Guidelines

### Horizontal Scaling
| Component | Scaling Method | Max Instances |
|-----------|---------------|---------------|
| API Gateway | StatefulSet | 5 |
| Auth Service | Deployment | 3 |
| Ticket Service | Deployment | 10 |
| Analytics Service | Deployment | 5 |
| AI Services | Deployment | 3 |
| PostgreSQL | Read Replicas | 5 |
| Redis | Cluster Mode | 6 |

### Vertical Scaling
- Increase pod resources in Kubernetes
- Add more CPU/RAM to VMs
- Upgrade database instance size

---

## Support

- Questions and bugs: [GitHub issues](https://github.com/sasidhar8785/flowticket/issues)
- Security issues: see [SECURITY.md](../SECURITY.md)

---
