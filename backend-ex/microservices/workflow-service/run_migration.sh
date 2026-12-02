#!/bin/bash

# Enhanced Custom Fields Workflow Migration Runner
# This script applies the database migration for custom fields workflow support

echo "🔧 Enhanced Custom Fields Workflow Migration Runner"
echo "=================================================="

# Configuration
DB_HOST=${DB_HOST:-localhost}
DB_PORT=${DB_PORT:-5432}
DB_NAME=${DB_NAME:-flowticketverse}
DB_USER=${DB_USER:-postgres}

MIGRATION_FILE="migrations/006_enhanced_custom_fields_support.sql"

echo "📋 Migration Configuration:"
echo "  Host: $DB_HOST"
echo "  Port: $DB_PORT"
echo "  Database: $DB_NAME"
echo "  User: $DB_USER"
echo "  Migration: $MIGRATION_FILE"
echo ""

# Check if migration file exists
if [ ! -f "$MIGRATION_FILE" ]; then
    echo "❌ Migration file not found: $MIGRATION_FILE"
    exit 1
fi

echo "📄 Migration file found: $MIGRATION_FILE"

# Function to run migration with psql
run_migration_psql() {
    echo "🔧 Attempting to run migration with psql..."
    
    if command -v psql &> /dev/null; then
        echo "✅ psql command found"
        
        # Test connection
        echo "🔌 Testing database connection..."
        if psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" -c "SELECT 1;" &> /dev/null; then
            echo "✅ Database connection successful"
            
            # Run migration
            echo "🚀 Running migration..."
            psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" -f "$MIGRATION_FILE"
            
            if [ $? -eq 0 ]; then
                echo "✅ Migration completed successfully!"
                return 0
            else
                echo "❌ Migration failed"
                return 1
            fi
        else
            echo "❌ Unable to connect to database"
            return 1
        fi
    else
        echo "❌ psql command not found"
        return 1
    fi
}

# Function to run migration with Docker PostgreSQL
run_migration_docker() {
    echo "🐳 Attempting to run migration with Docker PostgreSQL..."
    
    if command -v docker &> /dev/null; then
        echo "✅ Docker command found"
        
        # Check if there's a running PostgreSQL container
        POSTGRES_CONTAINER=$(docker ps --filter "name=postgres" --filter "status=running" --format "{{.Names}}" | head -n 1)
        
        if [ ! -z "$POSTGRES_CONTAINER" ]; then
            echo "✅ Found running PostgreSQL container: $POSTGRES_CONTAINER"
            
            # Copy migration file to container
            echo "📁 Copying migration file to container..."
            docker cp "$MIGRATION_FILE" "$POSTGRES_CONTAINER:/tmp/migration.sql"
            
            # Run migration
            echo "🚀 Running migration in container..."
            docker exec "$POSTGRES_CONTAINER" psql -U "$DB_USER" -d "$DB_NAME" -f "/tmp/migration.sql"
            
            if [ $? -eq 0 ]; then
                echo "✅ Migration completed successfully!"
                return 0
            else
                echo "❌ Migration failed"
                return 1
            fi
        else
            echo "❌ No running PostgreSQL container found"
            return 1
        fi
    else
        echo "❌ Docker command not found"
        return 1
    fi
}

# Function to generate Node.js migration runner
generate_nodejs_runner() {
    echo "📝 Generating Node.js migration runner..."
    
    cat > run_migration.js << 'EOF'
/**
 * Node.js Migration Runner for Enhanced Custom Fields Workflow
 */

import { readFileSync } from 'fs';
import { pool } from './server.js';

async function runMigration() {
  console.log('🔧 Running Enhanced Custom Fields Workflow Migration...');
  
  try {
    // Read migration file
    const migrationSQL = readFileSync('migrations/006_enhanced_custom_fields_support.sql', 'utf8');
    
    // Split into individual statements
    const statements = migrationSQL
      .split(';')
      .map(stmt => stmt.trim())
      .filter(stmt => stmt.length > 0);
    
    console.log(`📄 Found ${statements.length} SQL statements to execute`);
    
    // Execute each statement
    for (let i = 0; i < statements.length; i++) {
      const statement = statements[i];
      
      if (statement.trim()) {
        console.log(`⚡ Executing statement ${i + 1}/${statements.length}...`);
        
        try {
          await pool.query(statement);
          console.log(`✅ Statement ${i + 1} completed successfully`);
        } catch (error) {
          // Handle expected errors (like table already exists)
          if (error.code === '42P07' || error.message.includes('already exists')) {
            console.log(`⚠️  Statement ${i + 1} skipped (already exists): ${error.message}`);
          } else {
            throw error;
          }
        }
      }
    }
    
    console.log('✅ Migration completed successfully!');
    
    // Verify migration
    console.log('🔍 Verifying migration...');
    
    const auditTableCheck = await pool.query(`
      SELECT table_name 
      FROM information_schema.tables 
      WHERE table_schema = 'public' 
        AND table_name IN ('workflow_trigger_logs', 'workflow_condition_audit')
    `);
    
    console.log(`📊 Audit tables created: ${auditTableCheck.rows.length}/2`);
    
    if (auditTableCheck.rows.length === 2) {
      console.log('✅ Migration verification passed!');
    } else {
      console.log('⚠️  Migration verification incomplete');
    }
    
  } catch (error) {
    console.error('❌ Migration failed:', error);
    throw error;
  }
}

// Run if called directly
if (import.meta.url === `file://${process.argv[1]}`) {
  runMigration()
    .then(() => {
      console.log('🎉 Migration process completed');
      process.exit(0);
    })
    .catch(error => {
      console.error('💥 Migration process failed:', error);
      process.exit(1);
    });
}

export { runMigration };
EOF

    echo "✅ Node.js migration runner created: run_migration.js"
    echo ""
    echo "📋 To run the migration:"
    echo "  cd $(pwd)"
    echo "  node run_migration.js"
    echo ""
}

# Main execution
echo "🚀 Starting migration process..."
echo ""

# Try different methods
if run_migration_psql; then
    echo "🎉 Migration completed via psql!"
elif run_migration_docker; then
    echo "🎉 Migration completed via Docker!"
else
    echo "⚠️  Direct migration failed. Generating alternative runner..."
    generate_nodejs_runner
    echo "📋 Alternative migration options generated."
    echo ""
    echo "🔧 Manual Migration Steps:"
    echo "1. Ensure PostgreSQL is running and accessible"
    echo "2. Run: node run_migration.js"
    echo "3. Or manually execute: migrations/006_enhanced_custom_fields_support.sql"
    echo ""
fi

echo "✅ Migration runner completed!"
