#!/usr/bin/env node

import { Pool } from 'pg';

// Create database connection
const pool = new Pool({
  user: process.env.DB_USER || 'flowticket',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'flowticket',
  password: process.env.DB_PASSWORD,
  port: process.env.DB_PORT || 5432,
});

async function checkDatabaseSchema() {
  try {
    console.log('🔍 Checking database schema...\n');
    
    // Get all tables
    const tablesResult = await pool.query(`
      SELECT table_name, table_schema 
      FROM information_schema.tables 
      WHERE table_schema = 'public' 
      ORDER BY table_name;
    `);
    
    console.log('📋 Current Tables:');
    console.log('==================');
    tablesResult.rows.forEach(row => {
      console.log(`- ${row.table_name}`);
    });
    
    console.log(`\n📊 Total tables: ${tablesResult.rows.length}\n`);
    
    // Get all ENUM types
    const enumsResult = await pool.query(`
      SELECT t.typname, e.enumlabel
      FROM pg_type t 
      JOIN pg_enum e ON t.oid = e.enumtypid
      ORDER BY t.typname, e.enumsortorder;
    `);
    
    console.log('🏷️  Current ENUM Types:');
    console.log('=====================');
    const enums = {};
    enumsResult.rows.forEach(row => {
      if (!enums[row.typname]) {
        enums[row.typname] = [];
      }
      enums[row.typname].push(row.enumlabel);
    });
    
    Object.keys(enums).forEach(enumName => {
      console.log(`- ${enumName}: [${enums[enumName].join(', ')}]`);
    });
    
    console.log(`\n📊 Total ENUMs: ${Object.keys(enums).length}\n`);
    
    // Check for specific workflow table structure
    console.log('🔄 Workflow Tables Analysis:');
    console.log('===========================');
    
    const workflowTables = tablesResult.rows.filter(row => 
      row.table_name.includes('workflow') || 
      row.table_name.includes('tickets') ||
      row.table_name.includes('custom_field')
    );
    
    for (const table of workflowTables) {
      const columnsResult = await pool.query(`
        SELECT column_name, data_type, is_nullable, column_default
        FROM information_schema.columns 
        WHERE table_name = $1 AND table_schema = 'public'
        ORDER BY ordinal_position;
      `, [table.table_name]);
      
      console.log(`\n📄 ${table.table_name} (${columnsResult.rows.length} columns):`);
      columnsResult.rows.forEach(col => {
        const nullable = col.is_nullable === 'YES' ? 'NULL' : 'NOT NULL';
        const defaultVal = col.column_default ? ` DEFAULT ${col.column_default}` : '';
        console.log(`  - ${col.column_name}: ${col.data_type} ${nullable}${defaultVal}`);
      });
    }
    
  } catch (error) {
    console.error('❌ Error checking database schema:', error.message);
    console.error(error.stack);
  } finally {
    await pool.end();
  }
}

checkDatabaseSchema();
