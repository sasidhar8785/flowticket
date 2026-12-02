import { Pool } from 'pg';

const pool = new Pool({
  user: process.env.DB_USER || 'flowticket',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'flowticket',
  password: process.env.DB_PASSWORD,
  port: Number(process.env.DB_PORT) || 5432
});

async function seedRelationships() {
  try {
    console.log('🔌 Connected to database...');
    
    // Get configuration items for the tenant that has audit data
    const tenantId = '10000000-0000-0000-0000-000000000001';
    
    const configItemsResult = await pool.query(
      'SELECT id, name, type FROM configuration_items WHERE tenant_id = $1',
      [tenantId]
    );
    
    const configItems = configItemsResult.rows;
    console.log(`📋 Found ${configItems.length} configuration items for tenant ${tenantId}:`);
    configItems.forEach(item => {
      console.log(`  - ${item.name} (${item.type}) - ${item.id}`);
    });
    
    if (configItems.length < 2) {
      console.log('❌ Need at least 2 configuration items to create relationships');
      return;
    }
    
    // Create relationships between the configuration items
    const relationships = [
      {
        source_id: configItems[0].id,
        target_id: configItems[1].id,
        relationship_type: 'depends_on'
      },
      {
        source_id: configItems[1].id,
        target_id: configItems[2] ? configItems[2].id : configItems[0].id,
        relationship_type: 'runs_on'
      }
    ];
    
    for (const rel of relationships) {
      // Check if relationship already exists
      const existingRel = await pool.query(
        'SELECT id FROM ci_relationships WHERE source_id = $1 AND target_id = $2',
        [rel.source_id, rel.target_id]
      );
      
      if (existingRel.rows.length === 0) {
        const result = await pool.query(
          `INSERT INTO ci_relationships (id, source_id, target_id, relationship_type, created_at, updated_at)
           VALUES (gen_random_uuid(), $1, $2, $3, NOW(), NOW())
           RETURNING id`,
          [rel.source_id, rel.target_id, rel.relationship_type]
        );
        
        console.log(`✅ Created relationship: ${rel.relationship_type} (${result.rows[0].id})`);
      } else {
        console.log(`⚠️  Relationship already exists: ${rel.relationship_type}`);
      }
    }
    
    // Verify relationships
    const allRels = await pool.query(`
      SELECT 
        r.*,
        s.name as source_name, s.type as source_type,
        t.name as target_name, t.type as target_type
      FROM ci_relationships r
      JOIN configuration_items s ON r.source_id = s.id
      JOIN configuration_items t ON r.target_id = t.id
      WHERE s.tenant_id = $1 OR t.tenant_id = $1
    `, [tenantId]);
    
    console.log(`\n📊 Total relationships for tenant: ${allRels.rows.length}`);
    allRels.rows.forEach(rel => {
      console.log(`  - ${rel.source_name} → ${rel.target_name} (${rel.relationship_type})`);
    });
    
    console.log('\n🎉 Relationships seed data completed successfully!');
    
  } catch (error) {
    console.error('❌ Error seeding relationships:', error);
    throw error;
  } finally {
    await pool.end();
  }
}

seedRelationships().catch(console.error);
