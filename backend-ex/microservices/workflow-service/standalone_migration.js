/**
 * Standalone Migration Runner for Enhanced Custom Fields Workflow
 */

import { readFileSync } from 'fs';
import pkg from 'pg';
const { Pool } = pkg;

// Database configuration
const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: process.env.DB_PORT || 5434,
  database: process.env.DB_NAME || 'flowticket',
  user: process.env.DB_USER || 'flowticket',
  password: process.env.DB_PASSWORD || 'flowticket123',
});

async function runMigration() {
  console.log('🔧 Running Enhanced Custom Fields Workflow Migration...');
  
  try {
    // Read migration file
    const migrationSQL = readFileSync('migrations/006_enhanced_custom_fields_support.sql', 'utf8');
    
    // Split into individual statements respecting dollar-quoted strings
    const statements = [];
    let currentStatement = '';
    let inDollarQuote = false;
    let dollarTag = '';
    
    const lines = migrationSQL.split('\n');
    
    for (const line of lines) {
      // Skip empty lines and comments
      if (line.trim() === '' || line.trim().startsWith('--')) {
        continue;
      }
      
      currentStatement += line + '\n';
      
      // Check for dollar quotes
      const dollarQuoteRegex = /\$([^$]*)\$/g;
      let match;
      
      while ((match = dollarQuoteRegex.exec(line)) !== null) {
        if (!inDollarQuote) {
          inDollarQuote = true;
          dollarTag = match[1];
        } else if (match[1] === dollarTag) {
          inDollarQuote = false;
          dollarTag = '';
        }
      }
      
      // If we're not in a dollar quote and line ends with semicolon, it's end of statement
      if (!inDollarQuote && line.trim().endsWith(';')) {
        const statement = currentStatement.trim();
        if (statement) {
          statements.push(statement);
        }
        currentStatement = '';
      }
    }
    
    // Add any remaining statement
    if (currentStatement.trim()) {
      statements.push(currentStatement.trim());
    }
    
    console.log(`📄 Found ${statements.length} SQL statements to execute`);
    
    // Execute each statement
    for (let i = 0; i < statements.length; i++) {
      const statement = statements[i];
      
      if (statement.trim()) {
        console.log(`⚡ Executing statement ${i + 1}/${statements.length}...`);
        
        try {
          await pool.query(statement);
          console.log(`✅ Statement ${i + 1} executed successfully`);
        } catch (error) {
          console.error(`❌ Error executing statement ${i + 1}:`, error.message);
          console.error(`📜 Statement: ${statement.substring(0, 100)}...`);
          
          // Continue with other statements unless it's a critical error
          if (error.message.includes('already exists')) {
            console.log('⚠️  Object already exists, continuing...');
          } else {
            throw error;
          }
        }
      }
    }
    
    console.log('✅ Migration completed successfully!');
    
  } catch (error) {
    console.error('❌ Migration failed:', error);
    throw error;
  } finally {
    await pool.end();
  }
}

// Run migration
runMigration()
  .then(() => {
    console.log('🎉 Migration process completed!');
    process.exit(0);
  })
  .catch((error) => {
    console.error('💥 Migration process failed:', error);
    process.exit(1);
  });
