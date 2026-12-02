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
