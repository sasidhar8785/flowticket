const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');

// Database configuration
const pool = new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: process.env.DB_PORT || 5434,
    database: process.env.DB_NAME || 'flowticket',
    user: process.env.DB_USER || 'flowticket',
    password: process.env.DB_PASSWORD || 'flowticket123',
});

async function runMigration() {
    try {
        console.log('🔄 Running file attachments migration...');
        
        // Read the migration file
        const migrationPath = path.join(__dirname, 'migrations', '002_create_file_attachments_fixed.sql');
        const migrationSQL = fs.readFileSync(migrationPath, 'utf8');
        
        // Execute the migration
        await pool.query(migrationSQL);
        
        console.log('✅ File attachments migration completed successfully');
        
        // Test the tables were created
        const result = await pool.query(`
            SELECT table_name 
            FROM information_schema.tables 
            WHERE table_schema = 'public' 
            AND table_name IN ('ticket_attachments', 'tenant_settings')
        `);
        
        console.log('📋 Created tables:', result.rows.map(row => row.table_name));
        
    } catch (error) {
        console.error('❌ Migration failed:', error);
        throw error;
    } finally {
        await pool.end();
    }
}

// Run migration if this file is executed directly
if (require.main === module) {
    runMigration()
        .then(() => {
            console.log('🎉 Migration process completed');
            process.exit(0);
        })
        .catch((error) => {
            console.error('💥 Migration process failed:', error);
            process.exit(1);
        });
}

module.exports = { runMigration };
