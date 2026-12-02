#!/usr/bin/env node

/**
 * Workflow Service Database Setup - Step by Step
 * Sets up the workflow system database schema with better error handling
 */

import { Pool } from 'pg';

// Database connection
const pool = new Pool({
  user: process.env.DB_USER || 'flowticket',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'flowticket',
  password: process.env.DB_PASSWORD || 'flowticket123',
  port: parseInt(process.env.DB_PORT) || 5434,
});

async function executeSQL(sql, description) {
  try {
    await pool.query(sql);
    console.log(`✅ ${description}`);
  } catch (error) {
    console.error(`❌ Error ${description}:`, error.message);
    // Continue with other operations
  }
}

async function setupWorkflowTables() {
  console.log('🚀 Setting up Advanced Workflow System database schema...');
  
  try {
    // 1. Create workflows table
    await executeSQL(`
      CREATE TABLE IF NOT EXISTS workflows (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          tenant_id UUID NOT NULL,
          name VARCHAR(255) NOT NULL,
          description TEXT,
          definition JSONB NOT NULL,
          status VARCHAR(50) DEFAULT 'draft',
          version INTEGER DEFAULT 1,
          tags TEXT[],
          created_by VARCHAR(255) NOT NULL,
          updated_by VARCHAR(255),
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `, 'Creating workflows table');

    // 2. Create workflow executions table
    await executeSQL(`
      CREATE TABLE IF NOT EXISTS workflow_executions (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          workflow_id UUID NOT NULL,
          tenant_id UUID NOT NULL,
          trigger_type VARCHAR(100) NOT NULL,
          trigger_data JSONB,
          status VARCHAR(50) DEFAULT 'running',
          input_data JSONB,
          output_data JSONB,
          current_node_id VARCHAR(255),
          execution_path TEXT[],
          error_message TEXT,
          retry_count INTEGER DEFAULT 0,
          max_retries INTEGER DEFAULT 3,
          started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          completed_at TIMESTAMP,
          duration_ms INTEGER
      );
    `, 'Creating workflow_executions table');

    // 3. Create execution logs table
    await executeSQL(`
      CREATE TABLE IF NOT EXISTS workflow_execution_logs (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          execution_id UUID NOT NULL,
          node_id VARCHAR(255) NOT NULL,
          node_type VARCHAR(100) NOT NULL,
          status VARCHAR(50) NOT NULL,
          input_data JSONB,
          output_data JSONB,
          error_message TEXT,
          duration_ms INTEGER,
          timestamp TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `, 'Creating workflow_execution_logs table');

    // 4. Create workflow triggers table
    await executeSQL(`
      CREATE TABLE IF NOT EXISTS workflow_triggers (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          workflow_id UUID NOT NULL,
          tenant_id UUID NOT NULL,
          trigger_type VARCHAR(100) NOT NULL,
          trigger_name VARCHAR(255) NOT NULL,
          configuration JSONB NOT NULL,
          status VARCHAR(50) DEFAULT 'active',
          last_triggered TIMESTAMP,
          next_trigger TIMESTAMP,
          trigger_count INTEGER DEFAULT 0,
          error_count INTEGER DEFAULT 0,
          last_error TEXT,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `, 'Creating workflow_triggers table');

    // 5. Create workflow variables table
    await executeSQL(`
      CREATE TABLE IF NOT EXISTS workflow_variables (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          workflow_id UUID NOT NULL,
          tenant_id UUID NOT NULL,
          variable_name VARCHAR(255) NOT NULL,
          variable_type VARCHAR(50) NOT NULL,
          default_value JSONB,
          description TEXT,
          is_required BOOLEAN DEFAULT FALSE,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `, 'Creating workflow_variables table');

    // 6. Create workflow templates table
    await executeSQL(`
      CREATE TABLE IF NOT EXISTS workflow_templates (
          id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
          name VARCHAR(255) NOT NULL,
          description TEXT,
          category VARCHAR(100),
          template_definition JSONB NOT NULL,
          is_global BOOLEAN DEFAULT FALSE,
          created_by VARCHAR(255) NOT NULL,
          usage_count INTEGER DEFAULT 0,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      );
    `, 'Creating workflow_templates table');

    // 7. Create basic indexes
    await executeSQL('CREATE INDEX IF NOT EXISTS idx_workflows_tenant ON workflows(tenant_id);', 'Creating workflows tenant index');
    await executeSQL('CREATE INDEX IF NOT EXISTS idx_executions_workflow ON workflow_executions(workflow_id);', 'Creating executions workflow index');
    await executeSQL('CREATE INDEX IF NOT EXISTS idx_logs_execution ON workflow_execution_logs(execution_id);', 'Creating logs execution index');
    await executeSQL('CREATE INDEX IF NOT EXISTS idx_triggers_workflow ON workflow_triggers(workflow_id);', 'Creating triggers workflow index');

    // 8. Add foreign key constraints (if they don't exist)
    await executeSQL(`
      DO $$ 
      BEGIN 
          IF NOT EXISTS (SELECT 1 FROM information_schema.table_constraints 
                        WHERE constraint_name = 'fk_executions_workflow' 
                        AND table_name = 'workflow_executions') THEN
              ALTER TABLE workflow_executions ADD CONSTRAINT fk_executions_workflow 
              FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE;
          END IF;
      END $$;
    `, 'Adding workflow executions foreign key');

    // 9. Insert sample workflow templates
    await executeSQL(`
      INSERT INTO workflow_templates (name, description, category, template_definition, is_global, created_by)
      VALUES 
      (
          'Simple Email Notification',
          'Basic email notification workflow template',
          'notification',
          '{
              "nodes": [
                  {
                      "id": "start",
                      "type": "start",
                      "position": {"x": 100, "y": 100},
                      "data": {"label": "Start"}
                  },
                  {
                      "id": "email",
                      "type": "action",
                      "position": {"x": 100, "y": 200},
                      "data": {
                          "label": "Send Email",
                          "actionType": "email",
                          "configuration": {
                              "to": "user@example.com",
                              "subject": "Notification",
                              "body": "This is a test notification"
                          }
                      }
                  }
              ],
              "edges": [
                  {"id": "e1", "source": "start", "target": "email"}
              ]
          }',
          true,
          'system'
      )
      ON CONFLICT DO NOTHING;
    `, 'Inserting sample workflow template');

    // Verify setup
    const result = await pool.query(`
      SELECT table_name 
      FROM information_schema.tables 
      WHERE table_schema = 'public' 
      AND table_name LIKE '%workflow%'
      ORDER BY table_name
    `);
    
    console.log('\n📊 Workflow tables created:');
    result.rows.forEach(row => {
      console.log(`   - ${row.table_name}`);
    });
    
    console.log('\n🎉 Workflow system database setup complete!');
    
  } catch (error) {
    console.error('❌ Critical error during setup:', error);
    throw error;
  } finally {
    await pool.end();
  }
}

// Run setup
setupWorkflowTables().catch(console.error);
