const { Pool } = require('pg');

// Database configuration
const pool = new Pool({
    host: process.env.DB_HOST || 'localhost',
    port: process.env.DB_PORT || 5434,
    database: process.env.DB_NAME || 'flowticket',
    user: process.env.DB_USER || 'flowticket',
    password: process.env.DB_PASSWORD || 'flowticket123',
});

async function checkDatabase() {
    try {
        console.log('🔍 Checking existing database structure...');
        
        // Check existing tables
        const tablesResult = await pool.query(`
            SELECT table_name 
            FROM information_schema.tables 
            WHERE table_schema = 'public'
            ORDER BY table_name
        `);
        
        console.log('📋 Existing tables:');
        tablesResult.rows.forEach(row => {
            console.log(`  - ${row.table_name}`);
        });
        
        // Check if tenant_settings exists
        const tenantSettingsExists = tablesResult.rows.some(row => row.table_name === 'tenant_settings');
        
        if (tenantSettingsExists) {
            console.log('\n🔍 tenant_settings table structure:');
            const columnsResult = await pool.query(`
                SELECT column_name, data_type, is_nullable
                FROM information_schema.columns
                WHERE table_name = 'tenant_settings'
                ORDER BY ordinal_position
            `);
            
            columnsResult.rows.forEach(row => {
                console.log(`  - ${row.column_name}: ${row.data_type} (nullable: ${row.is_nullable})`);
            });
        }
        
        // Check if ticket_attachments exists
        const attachmentsExists = tablesResult.rows.some(row => row.table_name === 'ticket_attachments');
        console.log(`\n📎 ticket_attachments exists: ${attachmentsExists}`);
        
    } catch (error) {
        console.error('❌ Database check failed:', error);
    } finally {
        await pool.end();
    }
}

checkDatabase();
