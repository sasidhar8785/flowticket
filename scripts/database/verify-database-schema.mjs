#!/usr/bin/env node

/**
 * Database Schema Verification Script
 * Verifies that the database schema matches our expected structure
 */

import { Client } from 'pg';
import fs from 'fs';

const DB_CONFIG = {
  host: process.env.DB_HOST || 'localhost',
  port: process.env.DB_PORT || 5432,
  database: process.env.DB_NAME || 'flowticket',
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD
};

class DatabaseVerifier {
  constructor() {
    this.client = new Client(DB_CONFIG);
    this.issues = [];
    this.verified = [];
  }

  async connect() {
    try {
      await this.client.connect();
      console.log('✅ Connected to database successfully');
    } catch (error) {
      console.error('❌ Failed to connect to database:', error.message);
      process.exit(1);
    }
  }

  async disconnect() {
    await this.client.end();
  }

  async verifyTables() {
    console.log('\n🔍 Verifying table structure...');
    
    const expectedTables = [
      'users', 'tenants', 'tenant_memberships', 'tenant_settings',
      'tickets', 'ticket_activities', 'file_uploads',
      'custom_field_definitions', 'custom_field_values', 'custom_field_data_sources',
      'workflows', 'workflow_executions', 'workflow_triggers',
      'workflow_execution_logs', 'workflow_execution_steps',
      'workflow_system_configuration', 'custom_field_workflow_rules',
      'analytics_cache', 'data_source_cache',
      'audit_logs', 'user_approvals'
    ];

    // Get all tables in the database
    const result = await this.client.query(`
      SELECT table_name 
      FROM information_schema.tables 
      WHERE table_schema = 'public' 
      AND table_type = 'BASE TABLE'
      ORDER BY table_name
    `);

    const actualTables = result.rows.map(row => row.table_name);
    
    // Check for missing tables
    for (const table of expectedTables) {
      if (actualTables.includes(table)) {
        this.verified.push(`Table: ${table}`);
      } else {
        this.issues.push(`Missing table: ${table}`);
      }
    }

    // Check for unexpected tables
    for (const table of actualTables) {
      if (!expectedTables.includes(table)) {
        this.issues.push(`Unexpected table: ${table}`);
      }
    }

    console.log(`✅ Found ${actualTables.length} tables`);
  }

  async verifyEnums() {
    console.log('\n🔍 Verifying enum types...');
    
    const expectedEnums = [
      'user_role', 'ticket_status', 'ticket_priority',
      'custom_field_type', 'workflow_trigger_type', 'ci_status'
    ];

    const result = await this.client.query(`
      SELECT typname 
      FROM pg_type 
      WHERE typtype = 'e'
      ORDER BY typname
    `);

    const actualEnums = result.rows.map(row => row.typname);
    
    for (const enumType of expectedEnums) {
      if (actualEnums.includes(enumType)) {
        this.verified.push(`Enum: ${enumType}`);
      } else {
        this.issues.push(`Missing enum: ${enumType}`);
      }
    }

    console.log(`✅ Found ${actualEnums.length} enum types`);
  }

  async verifyIndexes() {
    console.log('\n🔍 Verifying indexes...');
    
    const result = await this.client.query(`
      SELECT indexname 
      FROM pg_indexes 
      WHERE schemaname = 'public'
      AND indexname NOT LIKE '%_pkey'
      ORDER BY indexname
    `);

    const indexes = result.rows.map(row => row.indexname);
    console.log(`✅ Found ${indexes.length} custom indexes`);
    
    // Verify some critical indexes exist
    const criticalIndexes = [
      'idx_tickets_tenant_id',
      'idx_workflows_tenant_id',
      'idx_custom_field_values_ticket'
    ];

    for (const index of criticalIndexes) {
      if (indexes.includes(index)) {
        this.verified.push(`Index: ${index}`);
      } else {
        this.issues.push(`Missing critical index: ${index}`);
      }
    }
  }

  async verifyTriggers() {
    console.log('\n🔍 Verifying triggers...');
    
    const result = await this.client.query(`
      SELECT trigger_name, event_object_table
      FROM information_schema.triggers
      WHERE trigger_schema = 'public'
      ORDER BY trigger_name
    `);

    const triggers = result.rows;
    console.log(`✅ Found ${triggers.length} triggers`);

    // Check for updated_at triggers on key tables
    const tablesWithUpdatedAt = [
      'users', 'tenants', 'tickets', 'workflows', 'custom_field_definitions'
    ];

    for (const table of tablesWithUpdatedAt) {
      const triggerExists = triggers.some(t => 
        t.trigger_name === `update_${table}_updated_at` && 
        t.event_object_table === table
      );
      
      if (triggerExists) {
        this.verified.push(`Trigger: update_${table}_updated_at`);
      } else {
        this.issues.push(`Missing trigger: update_${table}_updated_at`);
      }
    }
  }

  async verifyColumns() {
    console.log('\n🔍 Verifying critical columns...');
    
    // Check for specific columns that are important
    const criticalColumns = [
      { table: 'tickets', column: 'workflow_state' },
      { table: 'custom_field_definitions', column: 'data_source_id' },
      { table: 'custom_field_data_sources', column: 'enhanced_auth_config' },
      { table: 'workflow_executions', column: 'custom_fields_snapshot' },
      { table: 'users', column: 'two_factor_enabled' }
    ];

    for (const { table, column } of criticalColumns) {
      const result = await this.client.query(`
        SELECT 1 
        FROM information_schema.columns 
        WHERE table_name = $1 AND column_name = $2
      `, [table, column]);

      if (result.rows.length > 0) {
        this.verified.push(`Column: ${table}.${column}`);
      } else {
        this.issues.push(`Missing column: ${table}.${column}`);
      }
    }
  }

  async verifyConstraints() {
    console.log('\n🔍 Verifying foreign key constraints...');
    
    const result = await this.client.query(`
      SELECT 
        tc.constraint_name,
        tc.table_name,
        kcu.column_name,
        ccu.table_name AS foreign_table_name,
        ccu.column_name AS foreign_column_name
      FROM information_schema.table_constraints AS tc 
      JOIN information_schema.key_column_usage AS kcu
        ON tc.constraint_name = kcu.constraint_name
        AND tc.table_schema = kcu.table_schema
      JOIN information_schema.constraint_column_usage AS ccu
        ON ccu.constraint_name = tc.constraint_name
        AND ccu.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'FOREIGN KEY'
      AND tc.table_schema = 'public'
      ORDER BY tc.table_name
    `);

    const constraints = result.rows;
    console.log(`✅ Found ${constraints.length} foreign key constraints`);

    // Verify some critical foreign keys
    const criticalFKs = [
      { table: 'tickets', column: 'tenant_id', references: 'tenants' },
      { table: 'workflows', column: 'tenant_id', references: 'tenants' },
      { table: 'custom_field_values', column: 'ticket_id', references: 'tickets' }
    ];

    for (const fk of criticalFKs) {
      const exists = constraints.some(c => 
        c.table_name === fk.table && 
        c.column_name === fk.column && 
        c.foreign_table_name === fk.references
      );
      
      if (exists) {
        this.verified.push(`FK: ${fk.table}.${fk.column} -> ${fk.references}`);
      } else {
        this.issues.push(`Missing FK: ${fk.table}.${fk.column} -> ${fk.references}`);
      }
    }
  }

  async generateReport() {
    console.log('\n📊 Generating verification report...');
    
    const report = {
      timestamp: new Date().toISOString(),
      database: DB_CONFIG.database,
      summary: {
        total_verified: this.verified.length,
        total_issues: this.issues.length,
        status: this.issues.length === 0 ? 'PASS' : 'FAIL'
      },
      verified_items: this.verified,
      issues: this.issues
    };

    // Save report to file
    const reportPath = './database-verification-report.json';
    fs.writeFileSync(reportPath, JSON.stringify(report, null, 2));
    
    console.log(`📄 Report saved to: ${reportPath}`);
    return report;
  }

  async run() {
    try {
      await this.connect();
      
      await this.verifyTables();
      await this.verifyEnums();
      await this.verifyIndexes();
      await this.verifyTriggers();
      await this.verifyColumns();
      await this.verifyConstraints();
      
      const report = await this.generateReport();
      
      console.log('\n' + '='.repeat(60));
      console.log('📋 VERIFICATION SUMMARY');
      console.log('='.repeat(60));
      console.log(`✅ Verified: ${report.summary.total_verified} items`);
      console.log(`❌ Issues: ${report.summary.total_issues} items`);
      console.log(`📊 Status: ${report.summary.status}`);
      
      if (report.issues.length > 0) {
        console.log('\n🚨 ISSUES FOUND:');
        report.issues.forEach(issue => console.log(`  - ${issue}`));
        console.log('\n💡 Run the migration script to fix these issues:');
        console.log('   psql -d flowticket -f backend-ex/database/migrations/009-schema-sync-migration.sql');
      } else {
        console.log('\n🎉 Database schema is fully synchronized!');
      }
      
    } catch (error) {
      console.error('❌ Verification failed:', error.message);
      process.exit(1);
    } finally {
      await this.disconnect();
    }
  }
}

// Run verification if this script is called directly
if (import.meta.url === `file://${process.argv[1]}`) {
  const verifier = new DatabaseVerifier();
  verifier.run();
}

export default DatabaseVerifier;
