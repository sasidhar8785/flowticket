import handlebars from 'handlebars';
import moment from 'moment';

class TemplateEngine {
    constructor() {
        this.setupHelpers();
    }
    
    setupHelpers() {
        // Date formatting helper
        handlebars.registerHelper('formatDate', function(date, format) {
            if (!date) return '';
            return moment(date).format(format || 'YYYY-MM-DD HH:mm:ss');
        });
        
        // Relative time helper
        handlebars.registerHelper('timeAgo', function(date) {
            if (!date) return '';
            return moment(date).fromNow();
        });
        
        // Priority formatting helper
        handlebars.registerHelper('priorityLabel', function(priority) {
            const labels = {
                1: 'Critical',
                2: 'High', 
                3: 'Medium',
                4: 'Low'
            };
            return labels[priority] || 'Unknown';
        });
        
        // Priority color helper
        handlebars.registerHelper('priorityColor', function(priority) {
            const colors = {
                1: '#dc3545', // Red
                2: '#fd7e14', // Orange
                3: '#ffc107', // Yellow
                4: '#28a745'  // Green
            };
            return colors[priority] || '#6c757d';
        });
        
        // Status formatting helper
        handlebars.registerHelper('statusLabel', function(status) {
            return status ? status.replace(/_/g, ' ').toUpperCase() : '';
        });
        
        // Truncate text helper
        handlebars.registerHelper('truncate', function(text, length) {
            if (!text) return '';
            if (text.length <= length) return text;
            return text.substring(0, length) + '...';
        });
        
        // Conditional helpers
        handlebars.registerHelper('eq', function(a, b) {
            return a === b;
        });
        
        handlebars.registerHelper('ne', function(a, b) {
            return a !== b;
        });
        
        handlebars.registerHelper('gt', function(a, b) {
            return a > b;
        });
        
        handlebars.registerHelper('lt', function(a, b) {
            return a < b;
        });
        
        // Currency helper
        handlebars.registerHelper('currency', function(amount, currency = 'USD') {
            if (!amount) return '$0.00';
            return new Intl.NumberFormat('en-US', {
                style: 'currency',
                currency: currency
            }).format(amount);
        });
        
        // Pluralize helper
        handlebars.registerHelper('pluralize', function(count, singular, plural) {
            if (!plural) plural = singular + 's';
            return count === 1 ? singular : plural;
        });
        
        // Capitalize helper
        handlebars.registerHelper('capitalize', function(text) {
            if (!text) return '';
            return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase();
        });
        
        // Join array helper
        handlebars.registerHelper('join', function(array, separator = ', ') {
            if (!Array.isArray(array)) return '';
            return array.join(separator);
        });
        
        // URL helper
        handlebars.registerHelper('ticketUrl', function(ticketId, baseUrl) {
            const base = baseUrl || process.env.FRONTEND_BASE_URL || 'http://localhost:8081';
            return `${base}/tickets/${ticketId}`;
        });
        
        // HTML escape helper (for safety)
        handlebars.registerHelper('escape', function(text) {
            if (!text) return '';
            return handlebars.Utils.escapeExpression(text);
        });
        
        // Time remaining helper
        handlebars.registerHelper('timeRemaining', function(futureDate) {
            if (!futureDate) return 'Unknown';
            
            const now = moment();
            const future = moment(futureDate);
            const diff = future.diff(now);
            
            if (diff <= 0) {
                return 'Overdue';
            }
            
            const duration = moment.duration(diff);
            
            if (duration.asHours() < 1) {
                return `${Math.floor(duration.asMinutes())} minutes`;
            } else if (duration.asDays() < 1) {
                return `${Math.floor(duration.asHours())} hours`;
            } else {
                return `${Math.floor(duration.asDays())} days`;
            }
        });
        
        // Urgency indicator helper
        handlebars.registerHelper('urgencyIndicator', function(priority, timeRemaining) {
            const priorityLevel = parseInt(priority) || 3;
            const minutes = parseInt(timeRemaining) || 0;
            
            if (priorityLevel === 1 && minutes < 60) return '🚨'; // Critical with < 1 hour
            if (priorityLevel === 1) return '🔥'; // Critical
            if (priorityLevel === 2 && minutes < 120) return '⚡'; // High with < 2 hours
            if (priorityLevel === 2) return '⚠️'; // High
            if (minutes < 30) return '⏰'; // Any priority with < 30 minutes
            
            return '📋'; // Normal
        });
    }
    
    /**
     * Render a template with data
     * @param {string} template - The template string
     * @param {object} data - The data to render with
     * @returns {string} - The rendered template
     */
    render(template, data) {
        try {
            if (!template) {
                throw new Error('Template is required');
            }
            
            if (!data) {
                data = {};
            }
            
            // Add global helpers to data context
            data._helpers = {
                currentDate: new Date().toISOString(),
                currentYear: new Date().getFullYear(),
                systemName: 'Flow Ticket Verse'
            };
            
            const compiledTemplate = handlebars.compile(template);
            return compiledTemplate(data);
            
        } catch (error) {
            console.error('Template rendering error:', error);
            throw new Error(`Template rendering failed: ${error.message}`);
        }
    }
    
    /**
     * Validate template syntax
     * @param {string} template - The template to validate
     * @throws {Error} - If template is invalid
     */
    validateTemplate(template) {
        try {
            if (!template || typeof template !== 'string') {
                throw new Error('Template must be a non-empty string');
            }
            
            // Try to compile the template
            handlebars.compile(template);
            
            // Check for common issues
            this.checkTemplateIssues(template);
            
            return true;
            
        } catch (error) {
            throw new Error(`Template validation failed: ${error.message}`);
        }
    }
    
    /**
     * Check for common template issues
     * @param {string} template - The template to check
     */
    checkTemplateIssues(template) {
        // Check for unmatched braces
        const openBraces = (template.match(/\{\{/g) || []).length;
        const closeBraces = (template.match(/\}\}/g) || []).length;
        
        if (openBraces !== closeBraces) {
            throw new Error('Unmatched handlebars braces');
        }
        
        // Check for potentially dangerous expressions
        const dangerousPatterns = [
            /\{\{\{.*\}\}\}/g, // Triple braces (unescaped HTML)
            /\{\{>.*\}\}/g,   // Partials
            /\{\{#.*\}\}/g    // Block helpers without closing
        ];
        
        for (const pattern of dangerousPatterns) {
            if (pattern.test(template)) {
                console.warn('Template contains potentially unsafe expressions');
            }
        }
        
        // Check for block helpers without closing tags
        const blockHelpers = template.match(/\{\{#(\w+)/g);
        if (blockHelpers) {
            for (const helper of blockHelpers) {
                const helperName = helper.match(/\{\{#(\w+)/)[1];
                const closeTag = `{{/${helperName}}}`;
                if (!template.includes(closeTag)) {
                    throw new Error(`Block helper ${helperName} is not properly closed`);
                }
            }
        }
    }
    
    /**
     * Get available variables from template
     * @param {string} template - The template to analyze
     * @returns {array} - Array of variable names used in template
     */
    getTemplateVariables(template) {
        try {
            const variables = [];
            const regex = /\{\{([^{}]+)\}\}/g;
            let match;
            
            while ((match = regex.exec(template)) !== null) {
                const variable = match[1].trim();
                
                // Skip helpers and special expressions
                if (!variable.startsWith('#') && 
                    !variable.startsWith('/') && 
                    !variable.startsWith('>') &&
                    !variable.startsWith('!')) {
                    
                    // Extract just the variable name (before any spaces or dots)
                    const varName = variable.split(/[\s.]/)[0];
                    
                    if (!variables.includes(varName) && varName !== 'this') {
                        variables.push(varName);
                    }
                }
            }
            
            return variables.sort();
            
        } catch (error) {
            console.error('Error extracting template variables:', error);
            return [];
        }
    }
    
    /**
     * Create sample data for template testing
     * @param {string} templateType - The type of template
     * @returns {object} - Sample data for testing
     */
    createSampleData(templateType) {
        const baseSampleData = {
            ticket: {
                id: 'TKT-12345',
                title: 'Server Performance Issue',
                description: 'The main application server is experiencing high CPU usage and slow response times.',
                priority: '2',
                status: 'in_progress',
                category: 'Infrastructure',
                createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(), // 2 hours ago
                dueDate: new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString(), // 4 hours from now
                slaDeadline: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString() // 2 hours from now
            },
            assignee: {
                name: 'John Smith',
                email: 'john.smith@company.com'
            },
            reporter: {
                name: 'Sarah Johnson',
                email: 'sarah.johnson@company.com'
            },
            customer: {
                name: 'Acme Corporation',
                email: 'support@acme.com'
            },
            manager: {
                name: 'Michael Davis',
                email: 'michael.davis@company.com'
            },
            ticketUrl: 'https://tickets.company.com/tickets/TKT-12345',
            timeRemaining: '45',
            escalationLevel: 1,
            escalationReason: 'SLA breach approaching',
            comment: 'Updated status and assigned to senior engineer for immediate attention.',
            oldStatus: 'open',
            newStatus: 'in_progress',
            changedBy: {
                name: 'System Administrator',
                email: 'admin@company.com'
            }
        };
        
        // Customize based on template type
        switch (templateType) {
            case 'sla_breach':
                baseSampleData.ticket.priority = '1';
                baseSampleData.timeRemaining = '15';
                break;
                
            case 'ticket_assigned':
                baseSampleData.ticket.status = 'assigned';
                break;
                
            case 'ticket_created':
                baseSampleData.ticket.status = 'open';
                baseSampleData.ticket.createdAt = new Date().toISOString();
                break;
                
            case 'escalation':
                baseSampleData.ticket.priority = '1';
                baseSampleData.escalationLevel = 2;
                break;
        }
        
        return baseSampleData;
    }
    
    /**
     * Render template for specific channel with optimizations
     * @param {string} template - The template string
     * @param {object} data - The data to render with
     * @param {string} channel - The target channel (email, sms, in_app, webhook)
     * @returns {string} - The rendered template optimized for the channel
     */
    renderForChannel(template, data, channel) {
        let renderedContent = this.render(template, data);
        
        // Channel-specific optimizations
        switch (channel) {
            case 'sms':
                // Truncate for SMS character limits
                renderedContent = this.optimizeForSMS(renderedContent);
                break;
                
            case 'email':
                // Add email-specific formatting
                renderedContent = this.optimizeForEmail(renderedContent);
                break;
                
            case 'in_app':
                // Optimize for in-app display
                renderedContent = this.optimizeForInApp(renderedContent);
                break;
                
            case 'webhook':
                // Ensure JSON-safe content
                renderedContent = this.optimizeForWebhook(renderedContent);
                break;
        }
        
        return renderedContent;
    }
    
    /**
     * Optimize content for SMS
     * @param {string} content - The content to optimize
     * @returns {string} - SMS-optimized content
     */
    optimizeForSMS(content) {
        // Remove extra whitespace and newlines
        content = content.replace(/\s+/g, ' ').trim();
        
        // Truncate to SMS character limit (160 characters for single SMS)
        if (content.length > 160) {
            content = content.substring(0, 157) + '...';
        }
        
        return content;
    }
    
    /**
     * Optimize content for email
     * @param {string} content - The content to optimize
     * @returns {string} - Email-optimized content
     */
    optimizeForEmail(content) {
        // Convert line breaks to proper email format
        content = content.replace(/\n/g, '\r\n');
        
        // Add proper email formatting if not HTML
        if (!content.includes('<html>') && !content.includes('<body>')) {
            content = content.replace(/\n/g, '<br>\n');
        }
        
        return content;
    }
    
    /**
     * Optimize content for in-app notifications
     * @param {string} content - The content to optimize
     * @returns {string} - In-app optimized content
     */
    optimizeForInApp(content) {
        // Remove extra whitespace
        content = content.replace(/\s+/g, ' ').trim();
        
        // Strip HTML tags for plain text display
        content = content.replace(/<[^>]*>/g, '');
        
        // Limit length for notification display
        if (content.length > 200) {
            content = content.substring(0, 197) + '...';
        }
        
        return content;
    }
    
    /**
     * Optimize content for webhook
     * @param {string} content - The content to optimize
     * @returns {string} - Webhook-optimized content
     */
    optimizeForWebhook(content) {
        // Escape special characters for JSON
        content = content.replace(/\\/g, '\\\\')
                        .replace(/"/g, '\\"')
                        .replace(/\r?\n/g, '\\n')
                        .replace(/\t/g, '\\t');
        
        return content;
    }
}

const templateEngine = new TemplateEngine();
export default templateEngine;
