#!/bin/sh
# FlowTicket installer: one command from a fresh clone to a running instance.
#
#   ./install.sh                         create .env (random secrets), build, start, wait until healthy
#   ./install.sh --url https://tickets.example.com --port 8080
#   ./install.sh --upgrade               git pull (fast-forward), rebuild with fresh base images, restart
#   ./install.sh backup                  database dump + uploaded files into ./backups (timestamped)
#   ./install.sh restore [FILE] [--yes]  restore the newest (or the given) backup; asks before overwriting
#   ./install.sh --help
#
# Safe to run again: existing values in .env are never overwritten (only missing/empty ones are filled in),
# and `docker compose up` only recreates containers whose image or configuration changed.
#
# Environment overrides: FLOWTICKET_ENV_FILE (default .env), COMPOSE_PROJECT_NAME, FLOWTICKET_WAIT_SECONDS (300),
# FLOWTICKET_BACKUP_DIR (default ./backups).

set -eu

cd "$(dirname "$0")"

ENV_FILE=${FLOWTICKET_ENV_FILE:-.env}
WAIT_SECONDS=${FLOWTICKET_WAIT_SECONDS:-300}
MODE=install
OPT_URL=
OPT_PORT=
OPT_YES=
RESTORE_FILE=
BACKUP_DIR=${FLOWTICKET_BACKUP_DIR:-backups}

say()  { printf '%s\n' "$*"; }
info() { printf '==> %s\n' "$*"; }
warn() { printf 'WARNING: %s\n' "$*" >&2; }
die()  { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'USAGE'
Usage: ./install.sh [--url URL] [--port PORT] [--upgrade] [--help]
       ./install.sh backup
       ./install.sh restore [FILE.sql.gz | latest] [--yes]

  --url URL     public address users will open (default http://localhost:8080). Saved as FLOWTICKET_URL.
  --port PORT   host port for the web container (default 8080). Saved as FLOWTICKET_PORT.
  --upgrade     update an existing installation: git pull --ff-only, rebuild images, restart.
  backup        write backups/flowticket-<timestamp>.sql.gz (pg_dump) and
                backups/flowticket-<timestamp>-uploads.tar.gz (attachments). Does not include .env: keep a copy of it.
  restore       replace the database (and attachments, when the matching -uploads archive exists) with a backup.
                FILE defaults to the newest backup. Asks for confirmation unless --yes is given.
  --help        this text.

The configuration lives in .env (created from .env.example). Re-running the script never overwrites it.
USAGE
}

while [ $# -gt 0 ]; do
  case "$1" in
    --upgrade) MODE=upgrade ;;
    backup)    MODE=backup ;;
    restore)   MODE=restore ;;
    --yes|-y)  OPT_YES=1 ;;
    --url)     [ $# -ge 2 ] || die "--url needs a value"; OPT_URL=$2; shift ;;
    --url=*)   OPT_URL=${1#--url=} ;;
    --port)    [ $# -ge 2 ] || die "--port needs a value"; OPT_PORT=$2; shift ;;
    --port=*)  OPT_PORT=${1#--port=} ;;
    -h|--help) usage; exit 0 ;;
    *.sql.gz|latest) [ "$MODE" = restore ] || die "unexpected argument: $1"; RESTORE_FILE=$1 ;;
    *)         usage >&2; die "unknown option: $1" ;;
  esac
  shift
done

# ---- prerequisites ---------------------------------------------------------------------------------------
command -v docker >/dev/null 2>&1 || die "docker is not installed (https://docs.docker.com/get-docker/)."
docker info >/dev/null 2>&1 || die "cannot talk to the Docker daemon. Is Docker running, and may your user use it (docker group / sudo)?"

if docker compose version >/dev/null 2>&1; then
  COMPOSE="docker compose"
elif command -v docker-compose >/dev/null 2>&1 && docker-compose version >/dev/null 2>&1; then
  COMPOSE="docker-compose"
else
  die "Docker Compose is missing. Install the Compose plugin (docker compose) or docker-compose."
fi

compose() { $COMPOSE --env-file "$ENV_FILE" "$@"; }

# ---- helpers for .env ------------------------------------------------------------------------------------
# value of KEY in $ENV_FILE (empty when absent); surrounding quotes are dropped
env_get() {
  [ -f "$ENV_FILE" ] || return 0
  sed -n "s/^$1=//p" "$ENV_FILE" | tail -n 1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/"
}

# set KEY=VALUE: replaces an empty/commented template line, appends otherwise
env_set() {
  key=$1; value=$2
  if grep -q "^$key=" "$ENV_FILE" 2>/dev/null; then
    tmp="$ENV_FILE.tmp.$$"
    awk -v k="$key" -v v="$value" 'BEGIN{done=0} $0 ~ "^" k "=" && !done {print k "=" v; done=1; next} {print}' "$ENV_FILE" > "$tmp"
    cat "$tmp" > "$ENV_FILE"; rm -f "$tmp"
  else
    printf '%s=%s\n' "$key" "$value" >> "$ENV_FILE"
  fi
}

# 64 hex characters from the OS random source (hex avoids quoting/URL-encoding problems in connection strings)
random_hex() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex 32
  else
    head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n'; echo
  fi
}

ensure_secret() {
  if [ -z "$(env_get "$1")" ]; then
    env_set "$1" "$(random_hex)"
    GENERATED="$GENERATED $1"
  fi
}

ensure_default() {
  if [ -z "$(env_get "$1")" ]; then
    env_set "$1" "$2"
  fi
}

# ---- health wait -----------------------------------------------------------------------------------------
health_of() {
  cid=$(compose ps -q "$1" 2>/dev/null | head -n 1)
  [ -n "$cid" ] || { echo missing; return; }
  docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$cid" 2>/dev/null || echo unknown
}

wait_healthy() {
  info "Waiting for the services to become healthy (up to ${WAIT_SECONDS}s; a start applies pending database migrations)"
  waited=0
  while :; do
    app=$(health_of app); web=$(health_of web)
    if [ "$app" = healthy ] && [ "$web" = healthy ]; then break; fi
    if [ "$app" = exited ] || [ "$app" = dead ] || [ "$web" = exited ] || [ "$web" = dead ]; then
      compose logs --tail 60 app web >&2 || true
      die "a container stopped (app: $app, web: $web). The log above shows why; fix .env or the error and run ./install.sh again."
    fi
    if [ "$waited" -ge "$WAIT_SECONDS" ]; then
      compose logs --tail 60 app web >&2 || true
      die "not healthy after ${WAIT_SECONDS}s (app: $app, web: $web). See the log above, or run: $COMPOSE logs -f app"
    fi
    sleep 3
    waited=$((waited + 3))
  done
}

# ---- backup / restore ------------------------------------------------------------------------------------
# Runs a command inside the (running or, failing that, a throw-away) app container; stdin/stdout are passed through.
# Attachments live in /app/uploads (the flowticket-uploads volume).
app_sh() {
  if [ "$(health_of app)" = missing ] || [ "$(health_of app)" = exited ]; then
    compose run --rm --no-deps -T --entrypoint sh app -c "$1"
  else
    compose exec -T app sh -c "$1"
  fi
}

do_backup() {
  [ -f "$ENV_FILE" ] || die "$ENV_FILE not found: nothing to back up."
  [ "$(health_of postgres)" = healthy ] || die "the postgres container is not running/healthy. Start it first: $COMPOSE up -d postgres"
  mkdir -p "$BACKUP_DIR"
  ts=$(date +%Y%m%d-%H%M%S)
  db_file="$BACKUP_DIR/flowticket-$ts.sql.gz"
  up_file="$BACKUP_DIR/flowticket-$ts-uploads.tar.gz"
  info "Dumping the database -> $db_file"
  if ! compose exec -T postgres pg_dump -U flowticket --no-owner --no-privileges flowticket | gzip > "$db_file.part"; then
    rm -f "$db_file.part"; die "pg_dump failed."
  fi
  gzip -t "$db_file.part" || { rm -f "$db_file.part"; die "the dump is not a valid gzip file."; }
  mv "$db_file.part" "$db_file"
  info "Archiving uploaded files -> $up_file"
  if app_sh 'mkdir -p /app/uploads && tar czf - -C /app/uploads .' > "$up_file.part" && gzip -t "$up_file.part"; then
    mv "$up_file.part" "$up_file"
  else
    rm -f "$up_file.part"; warn "could not archive the uploads volume; the database dump is complete, attachments were NOT backed up."
  fi
  chmod 600 "$BACKUP_DIR"/flowticket-"$ts"* 2>/dev/null || true
  say ""
  say "Backup written to $BACKUP_DIR/:"
  ls -l "$BACKUP_DIR"/flowticket-"$ts"* | awk '{print "  " $NF "  (" $5 " bytes)"}'
  say ""
  say "Also keep a private copy of $ENV_FILE (it holds the keys that decrypt 2FA secrets and integration credentials)."
}

do_restore() {
  [ -f "$ENV_FILE" ] || die "$ENV_FILE not found. Restore needs the SAME secrets the backup was made with: put your saved .env in place first."
  if [ -z "$RESTORE_FILE" ] || [ "$RESTORE_FILE" = latest ]; then
    RESTORE_FILE=$(ls -1 "$BACKUP_DIR"/flowticket-*.sql.gz 2>/dev/null | grep -v -- '-uploads' | sort | tail -n 1 || true)
    [ -n "$RESTORE_FILE" ] || die "no backups found in $BACKUP_DIR/ (create one with: ./install.sh backup)."
  fi
  [ -f "$RESTORE_FILE" ] || die "backup file not found: $RESTORE_FILE"
  gzip -t "$RESTORE_FILE" || die "$RESTORE_FILE is not a valid gzip file."
  UPLOADS_FILE=${RESTORE_FILE%.sql.gz}-uploads.tar.gz
  [ -f "$UPLOADS_FILE" ] || UPLOADS_FILE=

  say "This will REPLACE the current FlowTicket database with:"
  say "  $RESTORE_FILE"
  if [ -n "$UPLOADS_FILE" ]; then say "and REPLACE all uploaded files with:"; say "  $UPLOADS_FILE"
  else say "(no matching -uploads archive: uploaded files are left untouched)"; fi
  say "Everything created after that backup is lost. Consider './install.sh backup' first."
  if [ -z "$OPT_YES" ]; then
    [ -t 0 ] || die "refusing to overwrite without confirmation: run interactively or pass --yes."
    printf 'Type "restore" to continue: '
    read -r answer
    [ "$answer" = restore ] || die "aborted, nothing was changed."
  fi

  info "Starting the database"
  compose up -d postgres redis
  waited=0
  until [ "$(health_of postgres)" = healthy ]; do
    [ "$waited" -lt 120 ] || die "postgres did not become healthy."
    sleep 2; waited=$((waited + 2))
  done

  info "Stopping the application"
  compose stop web app

  # Load into a scratch database first: if the dump is broken, the current database is still untouched.
  info "Loading the dump into a scratch database"
  psql_admin() { compose exec -T postgres psql -U flowticket -d postgres -v ON_ERROR_STOP=1 -q "$@"; }
  psql_admin -c "DROP DATABASE IF EXISTS flowticket_restore WITH (FORCE)" -c "CREATE DATABASE flowticket_restore OWNER flowticket"
  if ! gunzip -c "$RESTORE_FILE" | compose exec -T postgres psql -U flowticket -d flowticket_restore -v ON_ERROR_STOP=1 -q --single-transaction -o /dev/null; then
    psql_admin -c "DROP DATABASE IF EXISTS flowticket_restore WITH (FORCE)" || true
    die "loading the dump failed. The current database was NOT changed (the application is stopped: $COMPOSE up -d to start it again)."
  fi
  info "Switching to the restored database"
  psql_admin -c "DROP DATABASE flowticket WITH (FORCE)" -c "ALTER DATABASE flowticket_restore RENAME TO flowticket"

  if [ -n "$UPLOADS_FILE" ]; then
    info "Restoring uploaded files"
    app_sh 'mkdir -p /app/uploads && find /app/uploads -mindepth 1 -delete && tar xzf - -C /app/uploads' < "$UPLOADS_FILE" \
      || warn "could not restore the uploaded files from $UPLOADS_FILE"
  fi

  info "Starting the application (pending migrations of a newer version are applied on start)"
  compose up -d
  wait_healthy
  say ""
  say "Restore complete. Open $(env_get FLOWTICKET_URL)"
}

if [ "$MODE" = backup ]; then do_backup; exit 0; fi
if [ "$MODE" = restore ]; then do_restore; exit 0; fi

# ---- configuration ---------------------------------------------------------------------------------------
GENERATED=

if [ "$MODE" = upgrade ] && [ ! -f "$ENV_FILE" ]; then
  die "$ENV_FILE not found: nothing to upgrade. Run ./install.sh first."
fi

if [ ! -f "$ENV_FILE" ]; then
  info "Creating $ENV_FILE from .env.example"
  [ -f .env.example ] || die ".env.example is missing; run this script from a complete checkout."
  cp .env.example "$ENV_FILE"
elif ! grep -q '^FLOWTICKET_URL=' "$ENV_FILE" && grep -q '^VITE_' "$ENV_FILE"; then
  # An old file that only holds frontend development variables: keep a copy, then add the deployment settings.
  if [ "$ENV_FILE" = .env ] && [ ! -f .env.dev-backup ]; then
    cp "$ENV_FILE" .env.dev-backup
    info "Existing $ENV_FILE holds development variables only; saved a copy as .env.dev-backup and added the deployment settings."
  fi
fi
chmod 600 "$ENV_FILE" 2>/dev/null || true

ensure_default FLOWTICKET_URL "http://localhost:8080"
ensure_default FLOWTICKET_PORT "8080"
ensure_default SIGNUP_MODE "first_user_bootstrap"
# Only when the key is absent: an empty value is a deliberate "start every service".
grep -q '^FLOWTICKET_DISABLE_SERVICES=' "$ENV_FILE" || \
  printf 'FLOWTICKET_DISABLE_SERVICES=%s\n' "" >> "$ENV_FILE"

if [ -n "$OPT_PORT" ]; then
  case "$OPT_PORT" in *[!0-9]*|'') die "--port must be a number" ;; esac
  env_set FLOWTICKET_PORT "$OPT_PORT"
  # keep the default URL in step with the port unless a URL was given
  if [ -z "$OPT_URL" ] && [ "$(env_get FLOWTICKET_URL)" = "http://localhost:8080" ]; then
    env_set FLOWTICKET_URL "http://localhost:$OPT_PORT"
  fi
fi
if [ -n "$OPT_URL" ]; then
  OPT_URL=${OPT_URL%/}
  case "$OPT_URL" in http://*|https://*) ;; *) die "--url must start with http:// or https://" ;; esac
  env_set FLOWTICKET_URL "$OPT_URL"
fi

for key in POSTGRES_PASSWORD REDIS_PASSWORD JWT_SECRET JWT_REFRESH_SECRET SERVICE_KEY SESSION_SECRET \
           INTEGRATION_ENCRYPTION_KEY TWO_FACTOR_ENCRYPTION_KEY METRICS_TOKEN; do
  ensure_secret "$key"
done
[ -z "$GENERATED" ] || info "Generated secrets:$GENERATED (kept in $ENV_FILE - back this file up)"

URL=$(env_get FLOWTICKET_URL)
PORT=$(env_get FLOWTICKET_PORT)

# ---- upgrade: fetch new code -----------------------------------------------------------------------------
BUILD_FLAGS=
if [ "$MODE" = upgrade ]; then
  if [ -d .git ] && command -v git >/dev/null 2>&1; then
    info "Updating the code (git pull --ff-only)"
    git pull --ff-only || warn "git pull failed (local changes or diverged history?). Continuing with the code in this directory."
  else
    warn "Not a git checkout: skipping the code update. Replace this directory with the new release first."
  fi
  BUILD_FLAGS=--pull
fi

# ---- build and start -------------------------------------------------------------------------------------
info "Building and starting FlowTicket (the first build takes a few minutes)"
# shellcheck disable=SC2086
compose build $BUILD_FLAGS
compose up -d

# ---- wait until healthy ----------------------------------------------------------------------------------
wait_healthy

say ""
say "FlowTicket is running."
say ""
say "  Open:  $URL"
say "  AI assistants (MCP server): $URL/mcp   (create a key in Settings > Integrations > AI assistants)"
if [ "$MODE" = install ]; then
  say ""
  say "  The first account you create becomes the administrator."
fi
say ""
say "  Logs:      $COMPOSE logs -f app"
say "  Stop:      $COMPOSE down            (data is kept in Docker volumes)"
say "  Upgrade:   ./install.sh --upgrade"
say "  Backup:    ./install.sh backup      (restore: ./install.sh restore)"
say "  Docs:      docs/DEPLOYMENT.md (HTTPS, backup/restore, optional integrations)"
case "$URL" in
  http://localhost*|http://127.0.0.1*) : ;;
  http://*) warn "$URL is plain HTTP. Put a TLS reverse proxy in front before using it over the internet (docs/DEPLOYMENT.md)." ;;
esac
