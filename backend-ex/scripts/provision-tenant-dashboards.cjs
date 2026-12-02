/**
 * Provision Default Dashboards for Tenant
 * 
 * This script creates default dashboards for a tenant by copying from templates.
 * Can be run manually or called programmatically when a new tenant is created.
 * 
 * Usage: 
 *   node scripts/provision-tenant-dashboards.cjs <tenant_id> [user_id]
 * 
 * Environment Variables:
 *   DB_HOST, DB_PORT, DB_NAME, DB_USER, DB_PASSWORD
 */

const { Pool } = require('pg');

const pool = new Pool({
  host: process.env.DB_HOST || 'localhost',
  port: parseInt(process.env.DB_PORT || '5434'),
  database: process.env.DB_NAME || 'flowticket',
  user: process.env.DB_USER || 'flowticket',
  password: process.env.DB_PASSWORD || 'flowticket123'
});

/**
 * Provision default dashboards for a tenant
 * @param {string} tenantId - The tenant's UUID
 * @param {string} createdBy - The user ID who owns the dashboards (optional)
 * @param {object} options - Additional options
 * @param {boolean} options.skipExisting - Don't create if dashboard with same name exists
 * @param {string[]} options.templateNames - Specific templates to provision (default: all system templates)
 * @returns {Promise<{success: boolean, dashboards: object[], errors: string[]}>}
 */
async function provisionTenantDashboards(tenantId, createdBy = null, options = {}) {
  const { skipExisting = true, templateNames = null } = options;
  const results = { success: true, dashboards: [], errors: [] };

  try {
    // Validate tenant exists
    const tenantCheck = await pool.query(
      'SELECT id FROM tenants WHERE id = $1',
      [tenantId]
    );
    if (tenantCheck.rows.length === 0) {
      results.success = false;
      results.errors.push(`Tenant ${tenantId} not found`);
      return results;
    }

    // Get user ID if not provided - use first admin or any user of tenant
    if (!createdBy) {
      const userResult = await pool.query(
        `SELECT u.id FROM users u
         JOIN tenant_memberships tm ON u.id = tm.user_id
         WHERE tm.tenant_id = $1
         ORDER BY CASE WHEN tm.role = 'tenant_admin' THEN 0 ELSE 1 END
         LIMIT 1`,
        [tenantId]
      );
      if (userResult.rows.length > 0) {
        createdBy = userResult.rows[0].id;
      }
    }

    if (!createdBy) {
      results.success = false;
      results.errors.push('No user found for tenant and no user_id provided');
      return results;
    }

    // Get templates
    let templateQuery = 'SELECT * FROM dashboard_templates WHERE is_system_template = true';
    const queryParams = [];
    
    if (templateNames && templateNames.length > 0) {
      queryParams.push(templateNames);
      templateQuery += ' AND name = ANY($1)';
    }
    
    templateQuery += ' ORDER BY name';
    
    const templates = await pool.query(templateQuery, queryParams);
    
    if (templates.rows.length === 0) {
      results.errors.push('No dashboard templates found');
      return results;
    }

    console.log(`Found ${templates.rows.length} templates to provision for tenant ${tenantId}`);

    // Check existing dashboards if skipExisting
    let existingNames = [];
    if (skipExisting) {
      const existing = await pool.query(
        'SELECT name FROM dashboards WHERE tenant_id = $1',
        [tenantId]
      );
      existingNames = existing.rows.map(r => r.name);
    }

    // Create dashboards from templates
    for (const template of templates.rows) {
      if (skipExisting && existingNames.includes(template.name)) {
        console.log(`  Skipping "${template.name}" - already exists`);
        continue;
      }

      try {
        const insertResult = await pool.query(
          `INSERT INTO dashboards (
            name, description, tenant_id, created_by, panels, 
            global_filters, time_range, tags, is_template
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
          RETURNING id, name`,
          [
            template.name,
            template.description,
            tenantId,
            createdBy,
            JSON.stringify(template.panels || []),
            JSON.stringify(template.global_filters || {}),
            template.time_range || '24h',
            template.tags || [],
            false
          ]
        );

        const newDashboard = insertResult.rows[0];
        results.dashboards.push({
          id: newDashboard.id,
          name: newDashboard.name,
          templateId: template.id
        });
        
        console.log(`  ✅ Created dashboard: "${template.name}" (${newDashboard.id})`);

        // Increment template usage count
        await pool.query(
          'UPDATE dashboard_templates SET usage_count = usage_count + 1 WHERE id = $1',
          [template.id]
        );

      } catch (err) {
        results.errors.push(`Failed to create "${template.name}": ${err.message}`);
        console.error(`  ❌ Failed to create "${template.name}":`, err.message);
      }
    }

    if (results.errors.length > 0) {
      results.success = results.dashboards.length > 0; // Partial success
    }

    return results;

  } catch (error) {
    results.success = false;
    results.errors.push(error.message);
    return results;
  }
}

/**
 * Provision dashboards for all tenants that don't have them
 */
async function provisionAllTenants() {
  console.log('🚀 Provisioning default dashboards for all tenants...\n');
  
  const tenants = await pool.query('SELECT id, name FROM tenants ORDER BY name');
  
  let totalCreated = 0;
  let totalSkipped = 0;
  
  for (const tenant of tenants.rows) {
    console.log(`\n📁 Tenant: ${tenant.name} (${tenant.id})`);
    
    const result = await provisionTenantDashboards(tenant.id);
    
    totalCreated += result.dashboards.length;
    
    if (result.errors.length > 0) {
      console.log(`   Errors: ${result.errors.join(', ')}`);
    }
  }
  
  console.log(`\n✨ Done! Created ${totalCreated} dashboards across ${tenants.rows.length} tenants`);
}

// CLI execution
async function main() {
  const args = process.argv.slice(2);
  
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    console.log(`
Usage: node provision-tenant-dashboards.cjs [options]

Options:
  --all                    Provision for all tenants
  --tenant <tenant_id>     Provision for specific tenant
  --user <user_id>         User ID to own the dashboards (optional)
  --template <name>        Only provision specific template (can repeat)
  --force                  Overwrite existing dashboards with same name

Examples:
  node provision-tenant-dashboards.cjs --all
  node provision-tenant-dashboards.cjs --tenant 10000000-0000-0000-0000-000000000001
  node provision-tenant-dashboards.cjs --tenant tenant_1 --template "Executive Overview"
`);
    process.exit(0);
  }

  try {
    if (args.includes('--all')) {
      await provisionAllTenants();
    } else {
      const tenantIdx = args.indexOf('--tenant');
      if (tenantIdx === -1 || !args[tenantIdx + 1]) {
        console.error('Error: --tenant <tenant_id> is required');
        process.exit(1);
      }
      
      const tenantId = args[tenantIdx + 1];
      
      // Parse optional user
      const userIdx = args.indexOf('--user');
      const userId = userIdx !== -1 ? args[userIdx + 1] : null;
      
      // Parse template filter
      const templateNames = [];
      args.forEach((arg, i) => {
        if (arg === '--template' && args[i + 1]) {
          templateNames.push(args[i + 1]);
        }
      });
      
      const skipExisting = !args.includes('--force');
      
      console.log(`🚀 Provisioning dashboards for tenant: ${tenantId}`);
      console.log(`   User: ${userId || '(auto-detect)'}`);
      console.log(`   Templates: ${templateNames.length > 0 ? templateNames.join(', ') : 'all'}`);
      console.log(`   Skip existing: ${skipExisting}\n`);
      
      const result = await provisionTenantDashboards(tenantId, userId, {
        skipExisting,
        templateNames: templateNames.length > 0 ? templateNames : null
      });
      
      console.log('\n📊 Results:');
      console.log(`   Success: ${result.success}`);
      console.log(`   Dashboards created: ${result.dashboards.length}`);
      if (result.errors.length > 0) {
        console.log(`   Errors: ${result.errors.join(', ')}`);
      }
    }
  } catch (error) {
    console.error('Fatal error:', error);
    process.exit(1);
  } finally {
    await pool.end();
  }
}

// Export for programmatic use
module.exports = { provisionTenantDashboards, provisionAllTenants };

// Run if called directly
if (require.main === module) {
  main();
}
