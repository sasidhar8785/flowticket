import { createDatabasePool } from '../shared/database.js';

async function addExecutionHistoryTables() {
  console.log('🔧 Adding Workflow Execution History Tables...');
  
  const pool = createDatabasePool();
  
  try {
    // Check if workflow_executions table has required columns
    console.log('1. Checking workflow_executions table...');
    const executionsCheck = await pool.query(`
      SELECT column_name, data_type 
      FROM information_schema.columns 
      WHERE table_name = 'workflow_executions'
    `);
    
    console.log('   Existing columns:', executionsCheck.rows.map(r => r.column_name));
    
    // Add missing columns to workflow_executions if needed
    const hasTriggeredBy = executionsCheck.rows.some(r => r.column_name === 'triggered_by');
    if (!hasTriggeredBy) {
      console.log('   Adding triggered_by column...');
      await pool.query(`
        ALTER TABLE workflow_executions 
        ADD COLUMN IF NOT EXISTS triggered_by VARCHAR(255) DEFAULT 'system'
      `);
    }
    
    // Create workflow_execution_steps table
    console.log('2. Creating workflow_execution_steps table...');
    await pool.query(`
      CREATE TABLE IF NOT EXISTS workflow_execution_steps (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        execution_id UUID NOT NULL REFERENCES workflow_executions(id) ON DELETE CASCADE,
        step_type VARCHAR(100) NOT NULL,
        step_name VARCHAR(255) NOT NULL,
        step_order INTEGER NOT NULL,
        status VARCHAR(50) DEFAULT 'pending',
        input_data JSONB,
        output_data JSONB,
        error_message TEXT,
        started_at TIMESTAMP,
        completed_at TIMESTAMP,
        duration_ms INTEGER,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        
        CONSTRAINT execution_steps_status_check CHECK (status IN ('pending', 'running', 'completed', 'failed', 'skipped'))
      )
    `);
    
    // Create workflow_execution_logs table (linked to steps)
    console.log('3. Creating workflow_execution_logs table...');
    await pool.query(`
      CREATE TABLE IF NOT EXISTS workflow_execution_logs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        step_id UUID NOT NULL REFERENCES workflow_execution_steps(id) ON DELETE CASCADE,
        level VARCHAR(20) NOT NULL,
        message TEXT NOT NULL,
        data JSONB,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        
        CONSTRAINT execution_logs_level_check CHECK (level IN ('info', 'warn', 'error', 'debug'))
      )
    `);
    
    // Create indexes for better performance
    console.log('4. Creating performance indexes...');
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_execution_steps_execution_id 
      ON workflow_execution_steps(execution_id)
    `);
    
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_execution_logs_step_id 
      ON workflow_execution_logs(step_id)
    `);
    
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_workflow_executions_status 
      ON workflow_executions(status)
    `);
    
    await pool.query(`
      CREATE INDEX IF NOT EXISTS idx_workflow_executions_started_at 
      ON workflow_executions(started_at)
    `);
    
    // Insert some sample execution data for testing
    console.log('5. Inserting sample execution data...');
    
    // First, get an existing workflow or create one
    const workflowResult = await pool.query(`
      SELECT id FROM workflows LIMIT 1
    `);
    
    let workflowId;
    if (workflowResult.rows.length > 0) {
      workflowId = workflowResult.rows[0].id;
    } else {
      // Create a sample workflow
      const newWorkflowResult = await pool.query(`
        INSERT INTO workflows (name, description, definition, status, created_by)
        VALUES ('Sample Workflow', 'Sample workflow for testing', '{"nodes": []}', 'active', 'system')
        RETURNING id
      `);
      workflowId = newWorkflowResult.rows[0].id;
    }
    
    // Insert sample execution
    const executionResult = await pool.query(`
      INSERT INTO workflow_executions (
        workflow_id, trigger_type, trigger_data, status, triggered_by, 
        started_at, completed_at, duration_ms
      ) VALUES (
        $1, 'manual', '{"test": true}', 'completed', 'test-user',
        NOW() - INTERVAL '1 hour', NOW() - INTERVAL '59 minutes', 60000
      ) RETURNING id
    `, [workflowId]);
    
    const executionId = executionResult.rows[0].id;
    
    // Insert sample execution steps
    const step1Result = await pool.query(`
      INSERT INTO workflow_execution_steps (
        execution_id, step_type, step_name, step_order, status,
        input_data, output_data, started_at, completed_at, duration_ms
      ) VALUES (
        $1, 'trigger', 'Test Trigger', 1, 'completed',
        '{"event": "test"}', '{"triggered": true}',
        NOW() - INTERVAL '1 hour', NOW() - INTERVAL '59 minutes 50 seconds', 10000
      ) RETURNING id
    `, [executionId]);
    
    const step2Result = await pool.query(`
      INSERT INTO workflow_execution_steps (
        execution_id, step_type, step_name, step_order, status,
        input_data, output_data, started_at, completed_at, duration_ms
      ) VALUES (
        $1, 'action', 'Test Action', 2, 'completed',
        '{"action": "test"}', '{"result": "success"}',
        NOW() - INTERVAL '59 minutes 50 seconds', NOW() - INTERVAL '59 minutes', 50000
      ) RETURNING id
    `, [executionId]);
    
    // Insert sample logs
    await pool.query(`
      INSERT INTO workflow_execution_logs (step_id, level, message, data)
      VALUES 
        ($1, 'info', 'Trigger started', '{"timestamp": "2025-08-30T10:00:00Z"}'),
        ($1, 'info', 'Trigger completed successfully', '{"duration": 10000}'),
        ($2, 'info', 'Action started', '{"timestamp": "2025-08-30T10:00:10Z"}'),
        ($2, 'info', 'Action completed successfully', '{"duration": 50000}')
    `, [step1Result.rows[0].id, step2Result.rows[0].id]);
    
    console.log('✅ Execution history tables created successfully!');
    console.log('📊 Sample data inserted for testing');
    
  } catch (error) {
    console.error('❌ Error setting up execution history tables:', error);
    throw error;
  } finally {
    await pool.end();
  }
}

// Run the setup
addExecutionHistoryTables().catch(console.error);
