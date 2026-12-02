class SMSService {
    constructor() {
        this.provider = process.env.SMS_PROVIDER || 'twilio'; // 'twilio', 'aws-sns', 'nexmo'
        this.client = null;
        this.initializeProvider().catch(err => console.warn('SMS provider initialization failed:', err.message));
    }
    
    /**
     * Initialize SMS provider
     */
    async initializeProvider() {
        switch (this.provider) {
            case 'twilio':
                await this.initializeTwilio();
                break;
            case 'aws-sns':
                await this.initializeAWSSNS();
                break;
            default:
                console.warn('⚠️ No SMS provider configured, SMS notifications will be disabled');
                break;
        }
    }
    
    /**
     * Initialize Twilio
     */
    async initializeTwilio() {
        const accountSid = process.env.TWILIO_ACCOUNT_SID;
        const authToken = process.env.TWILIO_AUTH_TOKEN;
        const phoneNumber = process.env.TWILIO_PHONE_NUMBER;
        
        if (!accountSid || !authToken || !phoneNumber) {
            console.warn('⚠️ Twilio credentials not configured, SMS notifications will be disabled');
            return;
        }
        
        try {
            const { default: twilio } = await import('twilio');
            this.client = twilio(accountSid, authToken);
            this.fromNumber = phoneNumber;
            
            console.log(`✅ Twilio SMS service initialized (${phoneNumber})`);
        } catch (error) {
            console.warn('⚠️ Twilio initialization failed:', error.message);
        }
    }
    
    /**
     * Initialize AWS SNS
     */
    async initializeAWSSNS() {
        try {
            const { default: AWS } = await import('aws-sdk');
            
            AWS.config.update({
                accessKeyId: process.env.AWS_ACCESS_KEY_ID,
                secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
                region: process.env.AWS_REGION || 'us-east-1'
            });
            
            this.client = new AWS.SNS({ apiVersion: '2010-03-31' });
            this.provider = 'aws-sns';
            
            console.log('✅ AWS SNS SMS service initialized');
            
        } catch (error) {
            console.warn('⚠️ AWS SNS configuration failed:', error.message);
        }
    }
    
    /**
     * Send SMS
     * @param {object} options - SMS options
     * @returns {object} - Delivery result
     */
    async sendSMS(options) {
        const startTime = Date.now();
        
        try {
            const { to, message, notification_id } = options;
            
            if (!this.client) {
                throw new Error('SMS provider not configured');
            }
            
            if (!to || !message) {
                throw new Error('Missing required SMS parameters: to and message');
            }
            
            // Validate phone number format
            const cleanPhone = this.cleanPhoneNumber(to);
            if (!this.isValidPhoneNumber(cleanPhone)) {
                throw new Error(`Invalid phone number format: ${to}`);
            }
            
            // Optimize message for SMS (160 character limit for single SMS)
            const optimizedMessage = this.optimizeMessageForSMS(message);
            
            let result;
            
            switch (this.provider) {
                case 'twilio':
                    result = await this.sendViaTwilio(cleanPhone, optimizedMessage);
                    break;
                case 'aws-sns':
                    result = await this.sendViaAWSSNS(cleanPhone, optimizedMessage);
                    break;
                default:
                    throw new Error(`Unsupported SMS provider: ${this.provider}`);
            }
            
            const deliveryTime = Date.now() - startTime;
            
            console.log(`📱 SMS sent successfully to ${to} via ${this.provider} (${deliveryTime}ms)`);
            
            return {
                success: true,
                provider: this.provider,
                provider_message_id: result.sid || result.MessageId,
                delivery_time_ms: deliveryTime,
                response_data: result,
                message_length: optimizedMessage.length,
                segments: this.calculateSMSSegments(optimizedMessage)
            };
            
        } catch (error) {
            const deliveryTime = Date.now() - startTime;
            
            console.error(`❌ SMS delivery failed to ${options.to}:`, error);
            
            return {
                success: false,
                provider: this.provider,
                error: error.message,
                delivery_time_ms: deliveryTime,
                response_code: error.code || error.status,
                response_data: error.response || error
            };
        }
    }
    
    /**
     * Send SMS via Twilio
     * @param {string} to - Phone number
     * @param {string} message - Message content
     * @returns {object} - Twilio response
     */
    async sendViaTwilio(to, message) {
        return await this.client.messages.create({
            body: message,
            from: this.fromNumber,
            to: to
        });
    }
    
    /**
     * Send SMS via AWS SNS
     * @param {string} to - Phone number
     * @param {string} message - Message content
     * @returns {object} - AWS SNS response
     */
    async sendViaAWSSNS(to, message) {
        const params = {
            Message: message,
            PhoneNumber: to,
            MessageAttributes: {
                'AWS.SNS.SMS.SMSType': {
                    DataType: 'String',
                    StringValue: 'Transactional'
                }
            }
        };
        
        return await this.client.publish(params).promise();
    }
    
    /**
     * Clean phone number format
     * @param {string} phoneNumber - Raw phone number
     * @returns {string} - Cleaned phone number
     */
    cleanPhoneNumber(phoneNumber) {
        // Remove all non-digit characters except +
        let cleaned = phoneNumber.replace(/[^\d+]/g, '');
        
        // Add + if missing and number starts with country code
        if (!cleaned.startsWith('+') && cleaned.length > 10) {
            cleaned = '+' + cleaned;
        }
        
        // Add +1 for US numbers without country code
        if (!cleaned.startsWith('+') && cleaned.length === 10) {
            cleaned = '+1' + cleaned;
        }
        
        return cleaned;
    }
    
    /**
     * Validate phone number format
     * @param {string} phoneNumber - Phone number to validate
     * @returns {boolean} - Is valid
     */
    isValidPhoneNumber(phoneNumber) {
        // Basic international phone number validation
        const phoneRegex = /^\+[1-9]\d{1,14}$/;
        return phoneRegex.test(phoneNumber);
    }
    
    /**
     * Optimize message for SMS character limits
     * @param {string} message - Original message
     * @returns {string} - Optimized message
     */
    optimizeMessageForSMS(message) {
        // Remove extra whitespace
        let optimized = message.replace(/\s+/g, ' ').trim();
        
        // SMS character limits:
        // - 160 characters for GSM 7-bit
        // - 70 characters for UCS-2 (Unicode)
        const maxLength = this.containsUnicode(optimized) ? 70 : 160;
        
        if (optimized.length <= maxLength) {
            return optimized;
        }
        
        // Truncate with ellipsis
        const truncated = optimized.substring(0, maxLength - 3) + '...';
        
        // Try to break at word boundary
        const lastSpace = truncated.lastIndexOf(' ');
        if (lastSpace > maxLength * 0.8) { // Only if we're not losing too much
            return truncated.substring(0, lastSpace) + '...';
        }
        
        return truncated;
    }
    
    /**
     * Check if message contains Unicode characters
     * @param {string} message - Message to check
     * @returns {boolean} - Contains Unicode
     */
    containsUnicode(message) {
        // Check for characters outside GSM 7-bit character set
        const gsmChars = /^[@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&'()*+,\-.\/:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà]*$/;
        return !gsmChars.test(message);
    }
    
    /**
     * Calculate number of SMS segments
     * @param {string} message - Message content
     * @returns {number} - Number of segments
     */
    calculateSMSSegments(message) {
        const isUnicode = this.containsUnicode(message);
        const singleSMSLimit = isUnicode ? 70 : 160;
        const multiSMSLimit = isUnicode ? 67 : 153; // 3 characters reserved for UDH
        
        if (message.length <= singleSMSLimit) {
            return 1;
        }
        
        return Math.ceil(message.length / multiSMSLimit);
    }
    
    /**
     * Verify SMS configuration
     * @returns {object} - Verification result
     */
    async verifyConfiguration() {
        try {
            if (!this.client) {
                return {
                    success: false,
                    provider: this.provider,
                    error: 'SMS provider not configured'
                };
            }
            
            switch (this.provider) {
                case 'twilio':
                    // Test Twilio account
                    const account = await this.client.api.accounts(process.env.TWILIO_ACCOUNT_SID).fetch();
                    return {
                        success: true,
                        provider: 'twilio',
                        account_sid: account.sid,
                        account_name: account.friendlyName,
                        status: account.status
                    };
                    
                case 'aws-sns':
                    // Test AWS SNS
                    const snsAttributes = await this.client.getSMSAttributes().promise();
                    return {
                        success: true,
                        provider: 'aws-sns',
                        attributes: snsAttributes.attributes
                    };
                    
                default:
                    return {
                        success: false,
                        provider: this.provider,
                        error: 'Unknown SMS provider'
                    };
            }
            
        } catch (error) {
            return {
                success: false,
                provider: this.provider,
                error: error.message
            };
        }
    }
    
    /**
     * Send test SMS
     * @param {string} to - Recipient phone number
     * @returns {object} - Test result
     */
    async sendTestSMS(to) {
        const testMessage = `🧪 Flow Ticket Verse SMS Test\n\nProvider: ${this.provider}\nTime: ${new Date().toLocaleTimeString()}\n\nIf you received this, SMS notifications are working!`;
        
        return await this.sendSMS({
            to,
            message: testMessage
        });
    }
    
    /**
     * Get SMS delivery cost estimate
     * @param {string} to - Destination phone number
     * @param {string} message - Message content
     * @returns {object} - Cost estimate
     */
    estimateDeliveryCost(to, message) {
        const segments = this.calculateSMSSegments(message);
        const isInternational = !to.startsWith('+1'); // Assume US/Canada as domestic
        
        // Rough cost estimates (actual costs vary by provider and destination)
        const costPerSegment = {
            domestic: 0.0075, // $0.0075 per segment
            international: 0.05 // $0.05 per segment
        };
        
        const rate = isInternational ? costPerSegment.international : costPerSegment.domestic;
        const estimatedCost = segments * rate;
        
        return {
            segments,
            is_international: isInternational,
            cost_per_segment: rate,
            estimated_cost: estimatedCost,
            currency: 'USD'
        };
    }
}

export default SMSService;
