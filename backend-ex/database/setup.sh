#!/bin/bash

# Database setup script for FlowTicket Enterprise
# This script initializes the PostgreSQL database with schema and seed data

set -e

# Default values
DB_HOST=${DB_HOST:-localhost}
DB_PORT=${DB_PORT:-5432}
DB_NAME=${DB_NAME:-flowticket}
DB_USER=${DB_USER:-flowticket_user}
DB_PASSWORD=${DB_PASSWORD:-}

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

echo_info() {
    echo -e "${GREEN}[INFO]${NC} $1"
}

echo_warn() {
    echo -e "${YELLOW}[WARN]${NC} $1"
}

echo_error() {
    echo -e "${RED}[ERROR]${NC} $1"
}

# Check if PostgreSQL is running
check_postgres() {
    echo_info "Checking PostgreSQL connection..."
    if pg_isready -h "$DB_HOST" -p "$DB_PORT" -q; then
        echo_info "PostgreSQL is running and accepting connections"
    else
        echo_error "PostgreSQL is not running or not accessible at $DB_HOST:$DB_PORT"
        exit 1
    fi
}

# Create database if it doesn't exist
create_database() {
    echo_info "Creating database '$DB_NAME' if it doesn't exist..."
    
    # Check if database exists
    DB_EXISTS=$(psql -h "$DB_HOST" -p "$DB_PORT" -U postgres -lqt | cut -d \| -f 1 | grep -qw "$DB_NAME" && echo "true" || echo "false")
    
    if [ "$DB_EXISTS" = "false" ]; then
        echo_info "Database '$DB_NAME' does not exist. Creating..."
        psql -h "$DB_HOST" -p "$DB_PORT" -U postgres -c "CREATE DATABASE $DB_NAME;"
        echo_info "Database '$DB_NAME' created successfully"
    else
        echo_info "Database '$DB_NAME' already exists"
    fi
}

# Create user if it doesn't exist
create_user() {
    echo_info "Creating user '$DB_USER' if it doesn't exist..."
    
    # Check if user exists
    USER_EXISTS=$(psql -h "$DB_HOST" -p "$DB_PORT" -U postgres -tAc "SELECT 1 FROM pg_roles WHERE rolname='$DB_USER'" | grep -q 1 && echo "true" || echo "false")
    
    if [ "$USER_EXISTS" = "false" ]; then
        echo_info "User '$DB_USER' does not exist. Creating..."
        psql -h "$DB_HOST" -p "$DB_PORT" -U postgres -c "CREATE USER $DB_USER WITH PASSWORD '$DB_PASSWORD';"
        psql -h "$DB_HOST" -p "$DB_PORT" -U postgres -c "GRANT ALL PRIVILEGES ON DATABASE $DB_NAME TO $DB_USER;"
        echo_info "User '$DB_USER' created successfully"
    else
        echo_info "User '$DB_USER' already exists"
        # Ensure user has correct permissions
        psql -h "$DB_HOST" -p "$DB_PORT" -U postgres -c "GRANT ALL PRIVILEGES ON DATABASE $DB_NAME TO $DB_USER;"
    fi
}

# Run migrations
run_migrations() {
    echo_info "Running database migrations..."
    
    # Get the directory where this script is located
    SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
    MIGRATIONS_DIR="$SCRIPT_DIR/migrations"
    
    if [ ! -d "$MIGRATIONS_DIR" ]; then
        echo_error "Migrations directory not found: $MIGRATIONS_DIR"
        exit 1
    fi
    
    # Run each migration file in order
    for migration_file in "$MIGRATIONS_DIR"/*.sql; do
        if [ -f "$migration_file" ]; then
            echo_info "Running migration: $(basename "$migration_file")"
            PGPASSWORD="$DB_PASSWORD" psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" -f "$migration_file"
            echo_info "Migration completed: $(basename "$migration_file")"
        fi
    done
}

# Refuse to create the database user with a missing / placeholder password outside development.
check_password() {
    if [ "$NODE_ENV" = "development" ] || [ "$NODE_ENV" = "test" ]; then
        DB_PASSWORD=${DB_PASSWORD:-flowticket123}
        return
    fi
    if [ -z "$DB_PASSWORD" ] || [ "$DB_PASSWORD" = "your_secure_password" ] || [ "$DB_PASSWORD" = "flowticket123" ]; then
        echo_error "DB_PASSWORD is not set (or is a well-known default). Set a strong DB_PASSWORD, or NODE_ENV=development for a local dev database."
        exit 1
    fi
}

# Run seed data (optional) - DEVELOPMENT ONLY: the seed files create accounts with public passwords.
run_seed_data() {
    if [ "$1" = "--with-seed" ] || [ "$1" = "-s" ]; then
        if [ "$NODE_ENV" != "development" ] && [ "$NODE_ENV" != "test" ] && [ "$ALLOW_DEMO_SEED" != "true" ]; then
            echo_error "Refusing to load demo seed data (publicly known passwords) unless NODE_ENV=development (or ALLOW_DEMO_SEED=true for a throw-away database)."
            exit 1
        fi
        echo_warn "Loading DEMO data with publicly known credentials. Development databases only!"
        echo_info "Running seed data..."
        
        SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
        SEED_DIR="$SCRIPT_DIR/seed"
        
        if [ ! -d "$SEED_DIR" ]; then
            echo_warn "Seed directory not found: $SEED_DIR"
            return
        fi
        
        # Run each seed file
        for seed_file in "$SEED_DIR"/*.sql; do
            if [ -f "$seed_file" ]; then
                echo_info "Running seed data: $(basename "$seed_file")"
                PGPASSWORD="$DB_PASSWORD" psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" -f "$seed_file"
                echo_info "Seed data completed: $(basename "$seed_file")"
            fi
        done
    fi
}

# Main execution
main() {
    echo_info "Starting FlowTicket Enterprise database setup..."
    echo_info "Database: $DB_NAME"
    echo_info "Host: $DB_HOST:$DB_PORT"
    echo_info "User: $DB_USER"
    echo
    
    check_password
    check_postgres
    create_database
    create_user
    run_migrations
    run_seed_data "$1"
    
    echo
    echo_info "Database setup completed successfully!"
    echo_info "You can now start the FlowTicket Enterprise backend server"
    echo
    echo_info "Connection details:"
    echo "  Host: $DB_HOST"
    echo "  Port: $DB_PORT"
    echo "  Database: $DB_NAME"
    echo "  User: $DB_USER"
    
    if [ "$1" = "--with-seed" ] || [ "$1" = "-s" ]; then
        echo
        echo_warn "DEMO accounts created (DEVELOPMENT ONLY - passwords are public, delete before exposing this database):"
        echo "  Admin: admin@demo.com / admin123"
        echo "  User: user@demo.com / user123"
        echo "  Support: support@demo.com / support123"
    fi
}

# Parse command line arguments
if [ "$1" = "--help" ] || [ "$1" = "-h" ]; then
    echo "FlowTicket Enterprise Database Setup Script"
    echo
    echo "Usage: $0 [options]"
    echo
    echo "Options:"
    echo "  --with-seed, -s    Include demo/seed data"
    echo "  --help, -h         Show this help message"
    echo
    echo "Environment Variables:"
    echo "  DB_HOST           Database host (default: localhost)"
    echo "  DB_PORT           Database port (default: 5432)"
    echo "  DB_NAME           Database name (default: flowticket)"
    echo "  DB_USER           Database user (default: flowticket_user)"
    echo "  DB_PASSWORD       Database password (default: your_secure_password)"
    echo
    echo "Examples:"
    echo "  $0                    # Setup without seed data"
    echo "  $0 --with-seed        # Setup with demo data"
    echo "  DB_HOST=myhost $0     # Setup with custom host"
    exit 0
fi

# Run main function
main "$1"
