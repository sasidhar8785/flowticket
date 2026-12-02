#!/usr/bin/env node

/**
 * Workflow Service Database Setup
 * Sets up the complete workflow system database schema
 */

import { Pool } from 'pg';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Database connection
const pool = new Pool({
  user: process.env.DB_USER || 'flowticket',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'flowticket',
  password: process.env.DB_PASSWORD || 'flowticket123',
  port: parseInt(process.env.DB_PORT) || 5434,
});

async function setupWorkflowTables() {
  console.log('🚀 Setting up Advanced Workflow System database schema...');
  
  try {
    // Read SQL file
    const sqlFile = path.join(__dirname, 'setup-workflow-tables.sql');
    const sql = fs.readFileSync(sqlFile, 'utf8');
    
    // Execute SQL
    await pool.query(sql);
    
    console.log('✅ Workflow database schema created successfully!');
    
    // Verify tables exist
    const result = await pool.query(`
      SELECT table_name 
      FROM information_schema.tables 
      WHERE table_schema = 'public' 
      AND table_name LIKE '%workflow%'
      ORDER BY table_name
    `);
    
    console.log('📊 Created workflow tables:');
    result.rows.forEach(row => {
      console.log(`   - ${row.table_name}`);
    });
    
    // Check sample data
    const templateCount = await pool.query('SELECT COUNT(*) FROM workflow_templates');
    console.log(`📋 Sample templates created: ${templateCount.rows[0].count}`);
    
    console.log('🎉 Workflow system database setup complete!');
    
  } catch (error) {
    console.error('❌ Error setting up workflow database:', error);
    throw error;
  } finally {
    await pool.end();
  }
}

// Run setup
setupWorkflowTables().catch(console.error);
