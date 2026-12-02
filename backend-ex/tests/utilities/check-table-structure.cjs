const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL || `postgresql://${process.env.DB_USER || 'flowticket'}:${process.env.DB_PASSWORD ?? 'flowticket123'}@${process.env.DB_HOST || 'localhost'}:${process.env.DB_PORT || 5434}/${process.env.DB_NAME || 'flowticket'}`
});

async function checkDatabaseStructure() {
  try {
    console.log('🔍 Checking workflow_executions table structure...');
    
    const result = await pool.query(`
      SELECT column_name, data_type, is_nullable 
      FROM information_schema.columns 
      WHERE table_name = 'workflow_executions' 
      ORDER BY ordinal_position;
    `);
    
    console.log('📋 workflow_executions columns:');
    result.rows.forEach(row => {
      console.log(`  - ${row.column_name}: ${row.data_type} (nullable: ${row.is_nullable})`);
    });
    
    console.log('\n🔍 Checking workflows table structure...');
    
    const workflowResult = await pool.query(`
      SELECT column_name, data_type, is_nullable 
      FROM information_schema.columns 
      WHERE table_name = 'workflows' 
      ORDER BY ordinal_position;
    `);
    
    console.log('📋 workflows columns:');
    workflowResult.rows.forEach(row => {
      console.log(`  - ${row.column_name}: ${row.data_type} (nullable: ${row.is_nullable})`);
    });
    
  } catch (error) {
    console.error('❌ Error:', error);
  } finally {
    await pool.end();
  }
}

checkDatabaseStructure();
