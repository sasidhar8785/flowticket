#!/usr/bin/env node

/**
 * Seed Data Management Script
 * Safely loads and manages seed data for FlowTicket Enterprise
 */

import { Client } from 'pg';
import fs from 'fs';
import path from 'path';

const DB_CONFIG = {
  host: process.env.DB_HOST || 'localhost',
  port: process.env.DB_PORT || 5432,
  database: process.env.DB_NAME || 'flowticket',
  user: process.env.DB_USER || 'postgres',
  password: process.env.DB_PASSWORD
};

class SeedDataManager {
  constructor() {
    this.client = new Client(DB_CONFIG);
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

  async checkExistingData() {
    console.log('🔍 Checking for existing data...');
    
    const checks = [
      { table: 'users', description: 'Users' },
      { table: 'tenants', description: 'Tenants' },
      { table: 'tickets', description: 'Tickets' },
      { table: 'workflows', description: 'Workflows' },
      { table: 'custom_field_definitions', description: 'Custom Fields' }
    ];

    const results = {};
    
    for (const check of checks) {
      try {
        const result = await this.client.query(`SELECT COUNT(*) as count FROM ${check.table}`);
        const count = parseInt(result.rows[0].count);
        results[check.table] = count;
        
        if (count > 0) {
          console.log(`   📊 ${check.description}: ${count} records found`);
        } else {
          console.log(`   📄 ${check.description}: No records found`);
        }
      } catch (error) {
        console.log(`   ❌ ${check.description}: Table not found or error`);
        results[check.table] = -1;
      }
    }

    return results;
  }

  async loadSeedData(force = false) {
    const existingData = await this.checkExistingData();
    
    // Check if we have existing data
    const hasExistingData = Object.values(existingData).some(count => count > 0);
    
    if (hasExistingData && !force) {
      console.log('⚠️  Existing data detected!');
      console.log('   The database already contains data. Seed data loading will use');
      console.log('   ON CONFLICT clauses to avoid duplicates and preserve existing data.');
      console.log('');
      console.log('   Use --force flag to proceed anyway, or --reset to clear first.');
      return false;
    }

    console.log('📥 Loading comprehensive seed data...');
    
    try {
      // Read the comprehensive seed data file
      const seedFilePath = path.join(process.cwd(), 'backend-ex/database/seed/comprehensive-seed-data.sql');
      
      if (!fs.existsSync(seedFilePath)) {
        throw new Error(`Seed file not found: ${seedFilePath}`);
      }

      const seedSQL = fs.readFileSync(seedFilePath, 'utf8');
      
      // Execute the seed data
      await this.client.query(seedSQL);
      
      console.log('✅ Seed data loaded successfully!');
      
      // Verify the data was loaded
      await this.verifySeedData();
      
      return true;
    } catch (error) {
      console.error('❌ Failed to load seed data:', error.message);
      return false;
    }
  }

  async verifySeedData() {
    console.log('\n🔍 Verifying seed data...');
    
    const verifications = [
      {
        name: 'Demo Users',
        query: "SELECT COUNT(*) as count FROM users WHERE email LIKE '%demo.flowticket.com%'",
        expected: 5
      },
      {
        name: 'Demo Tenant',
        query: "SELECT COUNT(*) as count FROM tenants WHERE domain = 'demo.flowticket.com'",
        expected: 1
      },
      {
        name: 'Demo Tickets',
        query: "SELECT COUNT(*) as count FROM tickets WHERE id LIKE 'DEMO-%'",
        expected: 6
      },
      {
        name: 'Custom Fields',
        query: "SELECT COUNT(*) as count FROM custom_field_definitions WHERE tenant_id = '10000000-0000-0000-0000-000000000001'",
        expected: 8
      },
      {
        name: 'Demo Workflows',
        query: "SELECT COUNT(*) as count FROM workflows WHERE tenant_id = '10000000-0000-0000-0000-000000000001'",
        expected: 2
      }
    ];

    let allPassed = true;

    for (const verification of verifications) {
      try {
        const result = await this.client.query(verification.query);
        const count = parseInt(result.rows[0].count);
        
        if (count >= verification.expected) {
          console.log(`   ✅ ${verification.name}: ${count} records`);
        } else {
          console.log(`   ❌ ${verification.name}: ${count} records (expected ${verification.expected})`);
          allPassed = false;
        }
      } catch (error) {
        console.log(`   ❌ ${verification.name}: Error - ${error.message}`);
        allPassed = false;
      }
    }

    if (allPassed) {
      console.log('\n🎉 All seed data verification checks passed!');
    } else {
      console.log('\n⚠️  Some verification checks failed. Please review the output above.');
    }

    return allPassed;
  }

  async resetDemoData() {
    console.log('🗑️  Resetting demo data...');
    console.log('⚠️  This will remove all demo data but preserve your real data.');
    
    const deletionQueries = [
      // Delete in reverse dependency order to avoid foreign key conflicts
      "DELETE FROM ticket_activities WHERE ticket_id LIKE 'DEMO-%'",
      "DELETE FROM custom_field_values WHERE ticket_id LIKE 'DEMO-%'",
      "DELETE FROM workflow_executions WHERE ticket_id LIKE 'DEMO-%'",
      "DELETE FROM tickets WHERE id LIKE 'DEMO-%'",
      "DELETE FROM workflows WHERE tenant_id = '10000000-0000-0000-0000-000000000001'",
      "DELETE FROM custom_field_definitions WHERE tenant_id = '10000000-0000-0000-0000-000000000001'",
      "DELETE FROM custom_field_data_sources WHERE tenant_id = '10000000-0000-0000-0000-000000000001'",
      "DELETE FROM analytics_cache WHERE tenant_id = '10000000-0000-0000-0000-000000000001'",
      "DELETE FROM tenant_memberships WHERE tenant_id = '10000000-0000-0000-0000-000000000001'",
      "DELETE FROM tenant_settings WHERE tenant_id = '10000000-0000-0000-0000-000000000001'",
      "DELETE FROM tenants WHERE id = '10000000-0000-0000-0000-000000000001'",
      "DELETE FROM users WHERE email LIKE '%flowticket.com' OR email LIKE '%demo.flowticket.com'"
    ];

    try {
      await this.client.query('BEGIN');
      
      for (const query of deletionQueries) {
        const result = await this.client.query(query);
        if (result.rowCount > 0) {
          console.log(`   🗑️  Deleted ${result.rowCount} records: ${query.split(' ')[2]}`);
        }
      }
      
      await this.client.query('COMMIT');
      console.log('✅ Demo data reset completed');
      
    } catch (error) {
      await this.client.query('ROLLBACK');
      console.error('❌ Failed to reset demo data:', error.message);
      throw error;
    }
  }

  async showCredentials() {
    console.log('\n🔑 Demo Login Credentials:');
    console.log('=====================================');
    console.log('Global Admin:     admin@flowticket.com / admin123');
    console.log('Tenant Admin:     tenant.admin@demo.flowticket.com / admin123');
    console.log('Senior Agent:     agent1@demo.flowticket.com / admin123');
    console.log('Junior Agent:     agent2@demo.flowticket.com / admin123');
    console.log('Enterprise User:  customer1@demo.flowticket.com / admin123');
    console.log('Premium User:     customer2@demo.flowticket.com / admin123');
    console.log('');
    console.log('⚠️  Change these passwords in production!');
  }

  async run() {
    const args = process.argv.slice(2);
    const command = args[0] || 'load';
    const force = args.includes('--force');

    try {
      await this.connect();

      switch (command) {
        case 'load':
          const loaded = await this.loadSeedData(force);
          if (loaded) {
            await this.showCredentials();
          }
          break;

        case 'verify':
          await this.verifySeedData();
          break;

        case 'reset':
          await this.resetDemoData();
          break;

        case 'reload':
          await this.resetDemoData();
          await this.loadSeedData(true);
          await this.showCredentials();
          break;

        case 'credentials':
          await this.showCredentials();
          break;

        case 'check':
          await this.checkExistingData();
          break;

        default:
          this.showUsage();
      }

    } catch (error) {
      console.error('❌ Operation failed:', error.message);
      process.exit(1);
    } finally {
      await this.disconnect();
    }
  }

  showUsage() {
    console.log('\n📚 Seed Data Manager Usage:');
    console.log('=============================');
    console.log('node manage-seed-data.mjs [command] [options]');
    console.log('');
    console.log('Commands:');
    console.log('  load       Load seed data (default)');
    console.log('  verify     Verify seed data integrity');
    console.log('  reset      Remove all demo data');
    console.log('  reload     Reset and reload demo data');
    console.log('  check      Check existing data counts');
    console.log('  credentials Show demo login credentials');
    console.log('');
    console.log('Options:');
    console.log('  --force    Force operation even with existing data');
    console.log('');
    console.log('Examples:');
    console.log('  node manage-seed-data.mjs load');
    console.log('  node manage-seed-data.mjs verify');
    console.log('  node manage-seed-data.mjs reset');
    console.log('  node manage-seed-data.mjs load --force');
  }
}

// Run if called directly
if (import.meta.url === `file://${process.argv[1]}`) {
  const manager = new SeedDataManager();
  manager.run();
}

export default SeedDataManager;
