-- AI Service Database Schema
-- Supporting tables for AI-powered features with proper tenant isolation

-- Drop existing tables if they exist (for clean reinstall)
DROP TABLE IF EXISTS ai_request_logs CASCADE;
DROP TABLE IF EXISTS ai_training_data CASCADE;
DROP TABLE IF EXISTS ai_tenant_config CASCADE;
DROP TABLE IF EXISTS ai_model_metrics CASCADE;
DROP TABLE IF EXISTS ai_feedback CASCADE;
DROP TABLE IF EXISTS ai_ticket_analysis CASCADE;

-- AI Ticket Analysis Storage
CREATE TABLE ai_ticket_analysis (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ticket_id VARCHAR NOT NULL,
    tenant_id UUID NOT NULL,
    analysis_data JSONB NOT NULL,
    routing_suggestion JSONB,
    confidence_score DECIMAL(3,2) CHECK (confidence_score >= 0 AND confidence_score <= 1),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    
    -- Foreign key constraints
    CONSTRAINT fk_ai_analysis_ticket FOREIGN KEY (ticket_id) REFERENCES tickets(id) ON DELETE CASCADE,
    CONSTRAINT fk_ai_analysis_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

-- AI Feedback Storage (for learning and improvement)
CREATE TABLE ai_feedback (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    prediction_id UUID NOT NULL,
    tenant_id UUID NOT NULL,
    user_id UUID NOT NULL,
    feedback_type VARCHAR(50) NOT NULL CHECK (feedback_type IN ('routing', 'sentiment', 'sla', 'categorization', 'reply')),
    was_accurate BOOLEAN NOT NULL,
    comments TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    
    -- Foreign key constraints
    CONSTRAINT fk_ai_feedback_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    CONSTRAINT fk_ai_feedback_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

-- AI Model Performance Metrics (tenant-specific)
CREATE TABLE ai_model_metrics (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    model_type VARCHAR(50) NOT NULL,
    accuracy_score DECIMAL(5,4),
    precision_score DECIMAL(5,4),
    recall_score DECIMAL(5,4),
    f1_score DECIMAL(5,4),
    total_predictions INTEGER DEFAULT 0,
    correct_predictions INTEGER DEFAULT 0,
    measurement_period DATERANGE NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    
    -- Foreign key constraints
    CONSTRAINT fk_ai_metrics_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

-- AI Configuration per tenant
CREATE TABLE ai_tenant_config (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL UNIQUE,
    openai_enabled BOOLEAN DEFAULT false,
    anthropic_enabled BOOLEAN DEFAULT false,
    auto_routing_enabled BOOLEAN DEFAULT false,
    sentiment_analysis_enabled BOOLEAN DEFAULT true,
    sla_prediction_enabled BOOLEAN DEFAULT true,
    smart_replies_enabled BOOLEAN DEFAULT false,
    auto_categorization_enabled BOOLEAN DEFAULT true,
    confidence_threshold DECIMAL(3,2) DEFAULT 0.7 CHECK (confidence_threshold >= 0 AND confidence_threshold <= 1),
    max_ai_requests_per_hour INTEGER DEFAULT 100,
    ai_model_preferences JSONB DEFAULT '{}',
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    
    -- Foreign key constraints
    CONSTRAINT fk_ai_config_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
);

-- AI Training Data (for tenant-specific model improvement)
CREATE TABLE ai_training_data (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    data_type VARCHAR(50) NOT NULL CHECK (data_type IN ('ticket_routing', 'sentiment', 'categorization', 'sla_prediction')),
    input_data JSONB NOT NULL,
    expected_output JSONB NOT NULL,
    validation_status VARCHAR(20) DEFAULT 'pending' CHECK (validation_status IN ('pending', 'validated', 'rejected')),
    validated_by UUID,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    
    -- Foreign key constraints
    CONSTRAINT fk_ai_training_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT fk_ai_training_validator FOREIGN KEY (validated_by) REFERENCES users(id) ON DELETE SET NULL
);

-- AI Request Logs (for monitoring and rate limiting)
CREATE TABLE ai_request_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL,
    user_id UUID,
    endpoint VARCHAR(100) NOT NULL,
    request_data JSONB,
    response_data JSONB,
    processing_time_ms INTEGER,
    success BOOLEAN NOT NULL,
    error_message TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    
    -- Foreign key constraints
    CONSTRAINT fk_ai_logs_tenant FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
    CONSTRAINT fk_ai_logs_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
);

-- Indexes for performance optimization
CREATE INDEX IF NOT EXISTS idx_ai_analysis_tenant_ticket ON ai_ticket_analysis(tenant_id, ticket_id);
CREATE INDEX IF NOT EXISTS idx_ai_analysis_created ON ai_ticket_analysis(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_feedback_tenant_type ON ai_feedback(tenant_id, feedback_type);
CREATE INDEX IF NOT EXISTS idx_ai_feedback_created ON ai_feedback(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_metrics_tenant_type ON ai_model_metrics(tenant_id, model_type);
CREATE INDEX IF NOT EXISTS idx_ai_logs_tenant_endpoint ON ai_request_logs(tenant_id, endpoint);
CREATE INDEX IF NOT EXISTS idx_ai_logs_created ON ai_request_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_training_tenant_type ON ai_training_data(tenant_id, data_type);

-- Row Level Security (RLS) for tenant isolation
ALTER TABLE ai_ticket_analysis ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_model_metrics ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_tenant_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_training_data ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_request_logs ENABLE ROW LEVEL SECURITY;

-- RLS Policies
CREATE POLICY ai_analysis_tenant_isolation ON ai_ticket_analysis
    FOR ALL TO PUBLIC
    USING (tenant_id = current_setting('app.current_tenant_id', true)::UUID);

CREATE POLICY ai_feedback_tenant_isolation ON ai_feedback
    FOR ALL TO PUBLIC
    USING (tenant_id = current_setting('app.current_tenant_id', true)::UUID);

CREATE POLICY ai_metrics_tenant_isolation ON ai_model_metrics
    FOR ALL TO PUBLIC
    USING (tenant_id = current_setting('app.current_tenant_id', true)::UUID);

CREATE POLICY ai_config_tenant_isolation ON ai_tenant_config
    FOR ALL TO PUBLIC
    USING (tenant_id = current_setting('app.current_tenant_id', true)::UUID);

CREATE POLICY ai_training_tenant_isolation ON ai_training_data
    FOR ALL TO PUBLIC
    USING (tenant_id = current_setting('app.current_tenant_id', true)::UUID);

CREATE POLICY ai_logs_tenant_isolation ON ai_request_logs
    FOR ALL TO PUBLIC
    USING (tenant_id = current_setting('app.current_tenant_id', true)::UUID);

-- Default AI configuration for existing tenants
INSERT INTO ai_tenant_config (tenant_id, sentiment_analysis_enabled, sla_prediction_enabled, auto_categorization_enabled)
SELECT id, true, true, true
FROM tenants
WHERE id NOT IN (SELECT tenant_id FROM ai_tenant_config)
ON CONFLICT (tenant_id) DO NOTHING;

-- Update timestamps trigger function
CREATE OR REPLACE FUNCTION update_ai_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Apply update trigger to relevant tables
CREATE TRIGGER ai_analysis_updated_at
    BEFORE UPDATE ON ai_ticket_analysis
    FOR EACH ROW
    EXECUTE FUNCTION update_ai_updated_at();

CREATE TRIGGER ai_config_updated_at
    BEFORE UPDATE ON ai_tenant_config
    FOR EACH ROW
    EXECUTE FUNCTION update_ai_updated_at();

-- Sample data for testing (will only affect default tenant)
DO $$
DECLARE
    default_tenant_id UUID;
    sample_ticket_id UUID;
BEGIN
    -- Get default tenant
    SELECT id INTO default_tenant_id FROM tenants WHERE name = 'Default Organization' LIMIT 1;
    
    IF default_tenant_id IS NOT NULL THEN
        -- Get a sample ticket
        SELECT id INTO sample_ticket_id FROM tickets WHERE tenant_id = default_tenant_id LIMIT 1;
        
        IF sample_ticket_id IS NOT NULL THEN
            -- Insert sample AI analysis
            INSERT INTO ai_ticket_analysis (ticket_id, tenant_id, analysis_data, routing_suggestion, confidence_score)
            VALUES (
                sample_ticket_id,
                default_tenant_id,
                '{"sentiment": {"score": 0.2, "label": "positive"}, "urgency": 0.3, "complexity": 0.4, "keywords": ["login", "issue", "help"]}',
                '{"suggested_agent_id": null, "suggested_team": "support", "confidence": 0.75, "reasoning": "General support issue"}',
                0.75
            ) ON CONFLICT DO NOTHING;
        END IF;
        
        -- Update AI config for default tenant
        UPDATE ai_tenant_config 
        SET 
            sentiment_analysis_enabled = true,
            sla_prediction_enabled = true,
            auto_categorization_enabled = true,
            confidence_threshold = 0.7,
            max_ai_requests_per_hour = 100
        WHERE tenant_id = default_tenant_id;
    END IF;
END $$;

-- Analytics views for AI performance
CREATE OR REPLACE VIEW ai_performance_summary AS
SELECT 
    t.name as tenant_name,
    af.feedback_type,
    COUNT(*) as total_feedback,
    AVG(CASE WHEN af.was_accurate THEN 1.0 ELSE 0.0 END) as accuracy_rate,
    COUNT(CASE WHEN af.was_accurate THEN 1 END) as correct_predictions,
    COUNT(CASE WHEN NOT af.was_accurate THEN 1 END) as incorrect_predictions
FROM ai_feedback af
JOIN tenants t ON af.tenant_id = t.id
WHERE af.created_at >= NOW() - INTERVAL '30 days'
GROUP BY t.name, af.feedback_type
ORDER BY t.name, af.feedback_type;

CREATE OR REPLACE VIEW ai_usage_stats AS
SELECT 
    t.name as tenant_name,
    arl.endpoint,
    COUNT(*) as total_requests,
    AVG(arl.processing_time_ms) as avg_processing_time,
    COUNT(CASE WHEN arl.success THEN 1 END) as successful_requests,
    COUNT(CASE WHEN NOT arl.success THEN 1 END) as failed_requests,
    (COUNT(CASE WHEN arl.success THEN 1 END) * 100.0 / COUNT(*)) as success_rate
FROM ai_request_logs arl
JOIN tenants t ON arl.tenant_id = t.id
WHERE arl.created_at >= NOW() - INTERVAL '7 days'
GROUP BY t.name, arl.endpoint
ORDER BY t.name, total_requests DESC;

COMMENT ON TABLE ai_ticket_analysis IS 'Stores AI analysis results for tickets with tenant isolation';
COMMENT ON TABLE ai_feedback IS 'User feedback on AI predictions for continuous learning';
COMMENT ON TABLE ai_model_metrics IS 'Performance metrics for AI models per tenant';
COMMENT ON TABLE ai_tenant_config IS 'AI feature configuration per tenant';
COMMENT ON TABLE ai_training_data IS 'Training data for tenant-specific AI improvement';
COMMENT ON TABLE ai_request_logs IS 'Request logs for AI endpoints monitoring';