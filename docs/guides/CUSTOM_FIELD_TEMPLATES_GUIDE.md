# Custom Field Templates - Feature Guide & Implementation

## 📋 What are Custom Field Templates?

Custom Field Templates are **pre-configured field sets** that allow organizations to quickly set up common custom field configurations for specific use cases or industries. Instead of manually creating fields one by one, users can apply a template to instantly create multiple related fields.

### 🎯 **Key Benefits:**
- **Quick Setup**: Apply entire field sets with one click
- **Best Practices**: Templates follow industry standards and best practices
- **Consistency**: Ensures uniform field configurations across teams
- **Time Saving**: Reduces setup time from hours to minutes
- **Industry-Specific**: Templates tailored for specific industries and use cases

## Implementation status

Templates, dynamic fields, field analytics, JSON import/export and name validation are served by the **ticket service**
(which owns custom field definitions) and reach the UI through the gateway's `/api/custom-fields/*` rule.

| Endpoint | Purpose | Access |
| --- | --- | --- |
| `GET /api/custom-fields/templates[?category=]` | Built-in field sets, with how many of their fields the tenant already has | any user |
| `POST /api/custom-fields/templates/:id/apply` | Creates the missing fields of a set (existing name + category are skipped, never overwritten). Body: `{ "categoryOverride": "..." }` | tenant admin |
| `GET /api/custom-fields/validate-name?name=&category=&excludeId=` | `{ isUnique, suggestion? }` | any user |
| `GET /api/custom-fields/export/json[?category=]` | Portable JSON (`format: flowticket.custom-fields`), no ids, tenant ids or data source links | any user |
| `POST /api/custom-fields/import/json` | `{ fields, mode: "skip" \| "update", dryRun }` -> `{ fieldsCreated, fieldsUpdated, skipped, errors }`; invalid entries are reported and left out | tenant admin |
| `GET/POST/PUT/DELETE /api/custom-fields/dynamic[/:id]` | Fields in the shape the settings UI uses (field type, options, validation, data source) | writes: tenant admin |
| `POST /api/custom-fields/dynamic/:id/validate` | Validates a candidate value against type, options and rules | any user |
| `GET /api/custom-fields/dynamic/:id/data?search=&limit=` | Selectable values (static options or the cached data source) | any user |
| `GET /api/custom-fields/analytics[?fieldId=]` | Per field: usage count, completion rate, unique values, most common values | any user |

Built-in templates (IT incident, Hardware and assets, Access request, Employee onboarding, Customer support, Change request)
live in `backend-ex/microservices/ticket-service/custom-field-templates.js`; add a set by adding an entry there.
Import and export use JSON only (there is no Excel support).

## 📊 **Template Structure**

Each template contains:
```typescript
interface FieldTemplate {
  id: string;                    // Unique identifier
  name: string;                  // Display name
  description: string;           // Template description
  category: string;              // Category (technical, general, etc.)
  fields: DynamicCustomField[];  // Array of field definitions
  isGlobal: boolean;            // Available to all tenants
  industry?: string;            // Target industry
  alreadyApplied: number;       // How many of its fields this tenant already has
}
```

### 🔧 **Example Templates**

#### IT Support Template
- **Asset ID** (Searchable select field)
- **Operating System** (Dropdown with Windows, macOS, Linux options)
- **Issue Category** (Technical categorization)
- **Priority Level** (Critical, High, Medium, Low)

#### Customer Service Template
- **Customer Priority** (VIP, Premium, Standard, Basic)
- **Issue Category** (Billing, Technical, Account, General)
- **Contact Method** (Phone, Email, Chat, In-person)
- **Resolution SLA** (Based on priority level)

## 🔧 **How to Set Up Templates (Complete Implementation)**

### Step 1: Database Schema Creation

First, create the database tables for storing templates:

```sql
-- Field Templates Table
CREATE TABLE field_templates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name VARCHAR(255) NOT NULL,
    description TEXT,
    category VARCHAR(100) NOT NULL,
    industry VARCHAR(100),
    is_global BOOLEAN DEFAULT false,
    usage_count INTEGER DEFAULT 0,
    is_active BOOLEAN DEFAULT true,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    created_by UUID REFERENCES users(id)
);

-- Template Fields Junction Table
CREATE TABLE template_fields (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    template_id UUID REFERENCES field_templates(id) ON DELETE CASCADE,
    field_name VARCHAR(255) NOT NULL,
    field_key VARCHAR(255) NOT NULL,
    field_type VARCHAR(50) NOT NULL,
    category VARCHAR(100),
    is_required BOOLEAN DEFAULT false,
    display_order INTEGER DEFAULT 0,
    static_options JSONB,
    validation_rules JSONB,
    display_config JSONB,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Template Usage Tracking
CREATE TABLE template_usage (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    template_id UUID REFERENCES field_templates(id),
    tenant_id UUID NOT NULL,
    applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    applied_by UUID REFERENCES users(id),
    fields_created INTEGER DEFAULT 0
);

-- Indexes for performance
CREATE INDEX idx_field_templates_category ON field_templates(category);
CREATE INDEX idx_field_templates_industry ON field_templates(industry);
CREATE INDEX idx_template_fields_template_id ON template_fields(template_id);
CREATE INDEX idx_template_usage_template_id ON template_usage(template_id);
CREATE INDEX idx_template_usage_tenant_id ON template_usage(tenant_id);
```

### Step 2: Backend API Implementation

Add the following endpoints to the configuration service:

```javascript
// GET /api/custom-fields/templates - Get all templates
app.get('/api/custom-fields/templates', authenticateToken, async (req, res) => {
  try {
    const { category, industry } = req.query;
    
    let query = `
      SELECT 
        ft.*,
        COUNT(tf.id) as field_count,
        COALESCE(tu.usage_count, 0) as actual_usage_count
      FROM field_templates ft
      LEFT JOIN template_fields tf ON ft.id = tf.template_id
      LEFT JOIN (
        SELECT template_id, COUNT(*) as usage_count 
        FROM template_usage 
        GROUP BY template_id
      ) tu ON ft.id = tu.template_id
      WHERE ft.is_active = true
    `;
    
    const params = [];
    
    if (category) {
      query += ` AND ft.category = $${params.length + 1}`;
      params.push(category);
    }
    
    if (industry) {
      query += ` AND ft.industry = $${params.length + 1}`;
      params.push(industry);
    }
    
    query += ` GROUP BY ft.id, tu.usage_count ORDER BY ft.name`;
    
    const templates = await pool.query(query, params);
    
    // Get fields for each template
    for (let template of templates.rows) {
      const fields = await pool.query(
        'SELECT * FROM template_fields WHERE template_id = $1 ORDER BY display_order',
        [template.id]
      );
      template.fields = fields.rows;
    }
    
    res.json(templates.rows);
  } catch (error) {
    console.error('Error fetching templates:', error);
    res.status(500).json({ error: 'Failed to fetch templates' });
  }
});

// POST /api/custom-fields/templates/:id/apply - Apply template
app.post('/api/custom-fields/templates/:id/apply', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  
  try {
    await client.query('BEGIN');
    
    const templateId = req.params.id;
    const tenantId = req.user.tenant_id;
    const userId = req.user.user_id;
    const { categoryOverride } = req.body;
    
    // Get template fields
    const templateFields = await client.query(
      'SELECT * FROM template_fields WHERE template_id = $1 ORDER BY display_order',
      [templateId]
    );
    
    if (templateFields.rows.length === 0) {
      return res.status(404).json({ error: 'Template not found' });
    }
    
    const createdFields = [];
    
    // Create each field
    for (let fieldTemplate of templateFields.rows) {
      const fieldData = {
        tenant_id: tenantId,
        name: fieldTemplate.field_name,
        field_key: fieldTemplate.field_key,
        field_type: fieldTemplate.field_type,
        category: categoryOverride || fieldTemplate.category,
        is_required: fieldTemplate.is_required,
        display_order: fieldTemplate.display_order,
        static_options: fieldTemplate.static_options,
        validation: fieldTemplate.validation_rules,
        display: fieldTemplate.display_config,
        created_by: userId
      };
      
      const result = await client.query(`
        INSERT INTO dynamic_custom_fields 
        (tenant_id, name, field_key, field_type, category, is_required, display_order, static_options, validation, display, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        RETURNING *
      `, [
        fieldData.tenant_id,
        fieldData.name,
        fieldData.field_key,
        fieldData.field_type,
        fieldData.category,
        fieldData.is_required,
        fieldData.display_order,
        fieldData.static_options,
        fieldData.validation,
        fieldData.display,
        fieldData.created_by
      ]);
      
      createdFields.push(result.rows[0]);
    }
    
    // Track template usage
    await client.query(`
      INSERT INTO template_usage (template_id, tenant_id, applied_by, fields_created)
      VALUES ($1, $2, $3, $4)
    `, [templateId, tenantId, userId, createdFields.length]);
    
    // Update usage count
    await client.query(`
      UPDATE field_templates 
      SET usage_count = usage_count + 1 
      WHERE id = $1
    `, [templateId]);
    
    await client.query('COMMIT');
    res.json(createdFields);
    
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error applying template:', error);
    res.status(500).json({ error: 'Failed to apply template' });
  } finally {
    client.release();
  }
});

// POST /api/custom-fields/templates - Create new template
app.post('/api/custom-fields/templates', authenticateToken, async (req, res) => {
  const client = await pool.connect();
  
  try {
    await client.query('BEGIN');
    
    const { name, description, category, industry, fields, isGlobal } = req.body;
    const userId = req.user.user_id;
    
    // Create template
    const template = await client.query(`
      INSERT INTO field_templates (name, description, category, industry, is_global, created_by)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING *
    `, [name, description, category, industry, isGlobal || false, userId]);
    
    const templateId = template.rows[0].id;
    
    // Create template fields
    for (let i = 0; i < fields.length; i++) {
      const field = fields[i];
      await client.query(`
        INSERT INTO template_fields 
        (template_id, field_name, field_key, field_type, category, is_required, display_order, static_options, validation_rules, display_config)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      `, [
        templateId,
        field.name,
        field.fieldKey,
        field.fieldType,
        field.category,
        field.isRequired,
        field.displayOrder || i,
        field.staticOptions,
        field.validation,
        field.display
      ]);
    }
    
    await client.query('COMMIT');
    res.json(template.rows[0]);
    
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('Error creating template:', error);
    res.status(500).json({ error: 'Failed to create template' });
  } finally {
    client.release();
  }
});
```

### Step 3: Seed Data (Initial Templates)

Create initial templates for common use cases:

```sql
-- Insert sample templates
INSERT INTO field_templates (id, name, description, category, industry, is_global, usage_count) VALUES
('550e8400-e29b-41d4-a716-446655440001', 'IT Support Template', 'Standard fields for IT support and helpdesk tickets', 'technical', 'technology', true, 45),
('550e8400-e29b-41d4-a716-446655440002', 'Customer Service Template', 'Essential fields for customer service and support', 'general', 'service', true, 32),
('550e8400-e29b-41d4-a716-446655440003', 'HR Request Template', 'Common fields for HR requests and employee support', 'hr', 'human_resources', true, 28),
('550e8400-e29b-41d4-a716-446655440004', 'Project Management Template', 'Fields for project-related tickets and requests', 'project', 'management', true, 15);

-- Insert template fields for IT Support
INSERT INTO template_fields (template_id, field_name, field_key, field_type, category, is_required, display_order, static_options) VALUES
('550e8400-e29b-41d4-a716-446655440001', 'Asset ID', 'asset_id', 'searchable_select', 'technical', true, 1, NULL),
('550e8400-e29b-41d4-a716-446655440001', 'Operating System', 'operating_system', 'select', 'technical', false, 2, '["Windows 10", "Windows 11", "macOS", "Linux", "iOS", "Android"]'),
('550e8400-e29b-41d4-a716-446655440001', 'Issue Type', 'issue_type', 'select', 'technical', true, 3, '["Hardware", "Software", "Network", "Security", "Other"]'),
('550e8400-e29b-41d4-a716-446655440001', 'Urgency Level', 'urgency_level', 'select', 'technical', true, 4, '["Critical", "High", "Medium", "Low"]');

-- Insert template fields for Customer Service
INSERT INTO template_fields (template_id, field_name, field_key, field_type, category, is_required, display_order, static_options) VALUES
('550e8400-e29b-41d4-a716-446655440002', 'Customer Priority', 'customer_priority', 'select', 'general', true, 1, '["VIP", "Premium", "Standard", "Basic"]'),
('550e8400-e29b-41d4-a716-446655440002', 'Issue Category', 'issue_category', 'select', 'general', true, 2, '["Billing", "Technical", "Account", "General Inquiry"]'),
('550e8400-e29b-41d4-a716-446655440002', 'Contact Method', 'contact_method', 'select', 'general', false, 3, '["Phone", "Email", "Chat", "In-person"]'),
('550e8400-e29b-41d4-a716-446655440002', 'Customer Satisfaction', 'customer_satisfaction', 'select', 'general', false, 4, '["Very Satisfied", "Satisfied", "Neutral", "Dissatisfied", "Very Dissatisfied"]');
```

## 🚀 **How Users Will Use Templates**

### Step 1: Browse Templates
1. Go to **Settings** → **Custom Fields**
2. Click on the **"Templates"** tab
3. Browse available templates by category
4. View template details (field count, usage statistics)

### Step 2: Apply Template
1. Click **"Apply Template"** on desired template
2. Choose target category (optional override)
3. Confirm application
4. Template fields are automatically created

### Step 3: Customize if Needed
1. Review created fields in the **"Fields"** tab
2. Modify field properties if needed
3. Add additional fields
4. Reorder fields as required

## 📊 **Template Categories & Use Cases**

### **Technical Templates**
- IT Support & Helpdesk
- Software Development
- Infrastructure Management
- Security Incidents

### **Business Templates**
- Customer Service
- Sales Inquiries
- Account Management
- Billing & Finance

### **HR Templates**
- Employee Requests
- Leave Management
- Training & Development
- Compliance Issues

### **Project Templates**
- Project Requests
- Resource Management
- Timeline Tracking
- Budget Approvals

## 🔧 **Integration with Data Sources**

Templates can include fields that use data sources:

```json
{
  "name": "Customer Account",
  "fieldKey": "customer_account",
  "fieldType": "searchable_select",
  "dataSourceId": "customer-api-source",
  "display": {
    "placeholder": "Search customer accounts...",
    "searchable": true
  }
}
```

This allows templates to create fields that automatically connect to:
- Customer databases
- Asset management systems
- User directories
- Product catalogs

## 🎯 **Benefits for Organizations**

### **Administrators**
- **Quick Setup**: Deploy standard field configurations instantly
- **Consistency**: Ensure uniform data collection across teams
- **Best Practices**: Templates follow industry standards
- **Maintenance**: Easy updates to field configurations

### **End Users**
- **Familiar Interface**: Consistent field layouts across ticket types
- **Guided Data Entry**: Pre-configured options and validation
- **Reduced Training**: Standard fields reduce learning curve
- **Better Data Quality**: Validated inputs improve reporting

### **IT Teams**
- **Standardization**: Consistent field naming and structure
- **Integration Ready**: Templates include data source connections
- **Scalable**: Easy to roll out across multiple departments
- **Maintainable**: Centralized template management

## 🔄 **Future Enhancements**

### **Phase 1 (Current)**
- Basic template application
- Pre-built industry templates
- Usage tracking

### **Phase 2 (Planned)**
- Custom template creation from existing fields
- Template sharing between tenants
- Template versioning and updates

### **Phase 3 (Future)**
- AI-suggested templates based on usage patterns
- Dynamic template recommendations
- Template marketplace

---

**Templates provide a powerful way to quickly deploy proven field configurations, reducing setup time and ensuring consistency across your organization. The combination of pre-built templates and the ability to create custom ones makes this feature both immediately useful and highly scalable.**
