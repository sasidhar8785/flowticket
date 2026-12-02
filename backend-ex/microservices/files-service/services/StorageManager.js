const LocalStorageProvider = require('../providers/LocalStorageProvider');
const AWSStorageProvider = require('../providers/AWSStorageProvider');
const AzureStorageProvider = require('../providers/AzureStorageProvider');
const policy = require('../../../shared/upload-policy.cjs');

// The allow-list lives in shared/upload-policy.cjs; this is the last line of defence for anything that reaches the provider.
const POLICY_MIME_TYPES = [...new Set(policy.FILE_TYPES.map((t) => t.mime))];
const DEFAULT_MAX_FILE_SIZE = policy.DEFAULTS.maxFileBytes;

class StorageManager {
    constructor() {
        this.provider = null;
        this.config = null;
        this.initialized = false;
    }

    async initialize(config) {
        try {
            this.config = config;
            
            // Validate configuration
            this.validateConfig(config);
            
            switch (config.provider) {
                case 'local':
                    this.provider = new LocalStorageProvider(config.local || {});
                    break;
                    
                case 'aws':
                    if (!config.aws) {
                        throw new Error('AWS configuration is required when using AWS provider');
                    }
                    this.provider = new AWSStorageProvider(config.aws);
                    break;
                    
                case 'azure':
                    if (!config.azure) {
                        throw new Error('Azure configuration is required when using Azure provider');
                    }
                    this.provider = new AzureStorageProvider(config.azure);
                    break;
                    
                default:
                    throw new Error(`Unsupported storage provider: ${config.provider}`);
            }
            
            // Cloud adapters create their SDK clients here (never in constructors / at import time)
            if (typeof this.provider.init === 'function') {
                await this.provider.init();
            }

            // Test the connection
            const testResult = await this.provider.testConnection();
            if (!testResult.success) {
                throw new Error(`Storage provider test failed: ${testResult.error}`);
            }
            
            this.initialized = true;
            console.log(`📁 Storage Manager initialized with provider: ${config.provider}`);
            
            return {
                success: true,
                provider: config.provider,
                testResult
            };
        } catch (error) {
            console.error('Storage Manager initialization error:', error);
            this.initialized = false;
            throw error;
        }
    }

    validateConfig(config) {
        if (!config || !config.provider) {
            throw new Error('Storage provider must be specified');
        }

        const validProviders = ['local', 'aws', 'azure'];
        if (!validProviders.includes(config.provider)) {
            throw new Error(`Invalid storage provider. Must be one of: ${validProviders.join(', ')}`);
        }

        // Validate AWS config: bucket + region are required; keys are optional (IAM role / default chain)
        if (config.provider === 'aws' && config.aws) {
            for (const field of ['region', 'bucket']) {
                if (!config.aws[field]) {
                    throw new Error(`AWS configuration missing required field: ${field}`);
                }
            }
            if (Boolean(config.aws.accessKeyId) !== Boolean(config.aws.secretAccessKey)) {
                throw new Error('AWS configuration needs both accessKeyId and secretAccessKey, or neither');
            }
        }

        // Validate Azure config
        if (config.provider === 'azure' && config.azure) {
            const hasKey = config.azure.accountName && config.azure.accountKey;
            if (!config.azure.connectionString && !hasKey) {
                throw new Error('Azure configuration needs connectionString, or accountName and accountKey');
            }
        }
    }

    async upload(file, metadata) {
        this.ensureInitialized();
        
        // Validate file before upload
        this.validateFile(file);
        
        try {
            const result = await this.provider.upload(file, metadata);
            console.log(`📤 File uploaded: ${file.originalname} (${result.fileId})`);
            return result;
        } catch (error) {
            console.error('Storage upload error:', error);
            throw error;
        }
    }

    async download(fileId) {
        this.ensureInitialized();
        
        try {
            const result = await this.provider.download(fileId);
            console.log(`📥 File downloaded: ${fileId}`);
            return result;
        } catch (error) {
            console.error('Storage download error:', error);
            throw error;
        }
    }

    async delete(fileId) {
        this.ensureInitialized();
        
        try {
            await this.provider.delete(fileId);
            console.log(`🗑️ File deleted: ${fileId}`);
        } catch (error) {
            console.error('Storage delete error:', error);
            throw error;
        }
    }

    async getUrl(fileId, expiresIn = 3600) {
        this.ensureInitialized();
        
        try {
            const url = await this.provider.getUrl(fileId, expiresIn);
            return url;
        } catch (error) {
            console.error('Storage getUrl error:', error);
            throw error;
        }
    }

    async exists(fileId) {
        this.ensureInitialized();
        
        try {
            return await this.provider.exists(fileId);
        } catch (error) {
            console.error('Storage exists error:', error);
            return false;
        }
    }

    async getMetadata(fileId) {
        this.ensureInitialized();
        
        try {
            return await this.provider.getMetadata(fileId);
        } catch (error) {
            console.error('Storage getMetadata error:', error);
            throw error;
        }
    }

    async testConnection() {
        this.ensureInitialized();
        
        try {
            return await this.provider.testConnection();
        } catch (error) {
            console.error('Storage test connection error:', error);
            return {
                success: false,
                message: 'Connection test failed',
                error: error.message
            };
        }
    }

    async uploadFile(file, metadata = {}) {
        if (!this.initialized) {
            throw new Error('Storage manager not initialized');
        }

        // Validate file first
        const validation = this.validateFile(file);
        if (!validation.valid) {
            throw new Error(validation.error);
        }

        try {
            // Generate unique filename
            const { v4: uuidv4 } = require('uuid');
            const fileId = uuidv4();

            // Upload using the provider
            const result = await this.provider.upload(file, {
                fileId,
                originalName: file.originalname,
                mimeType: file.mimetype,
                size: file.size,
                ...metadata
            });

            return {
                fileId,
                filename: result.fileName || result.filename,
                originalName: file.originalname,
                path: result.filePath || result.path,
                url: result.url,
                provider: this.config.provider,
                size: file.size,
                mimeType: file.mimetype
            };

        } catch (error) {
            console.error('💥 Upload error:', error);
            throw error;
        }
    }

    async downloadFile(fileId, filename) {
        if (!this.initialized) {
            throw new Error('Storage manager not initialized');
        }

        try {
            return await this.provider.download(filename);
        } catch (error) {
            console.error('💥 Download error:', error);
            throw error;
        }
    }

    async deleteFile(fileId, filename) {
        if (!this.initialized) {
            throw new Error('Storage manager not initialized');
        }

        try {
            return await this.provider.delete(filename);
        } catch (error) {
            console.error('💥 Delete error:', error);
            throw error;
        }
    }

    async getFileUrl(fileId, filename) {
        if (!this.initialized) {
            throw new Error('Storage manager not initialized');
        }

        try {
            return await this.provider.getUrl(filename);
        } catch (error) {
            console.error('💥 Get URL error:', error);
            throw error;
        }
    }

    async testConnection() {
        if (!this.initialized) {
            return {
                success: false,
                message: 'Storage manager not initialized'
            };
        }

        try {
            return await this.provider.testConnection();
        } catch (error) {
            return {
                success: false,
                message: 'Connection test failed',
                error: error.message
            };
        }
    }

    validateFile(file) {
        try {
            const maxSize = this.config.maxFileSize || DEFAULT_MAX_FILE_SIZE;
            const allowedTypes = this.config.allowedTypes || POLICY_MIME_TYPES;

            if (file.size > maxSize) {
                return {
                    valid: false,
                    error: `File size exceeds maximum allowed size of ${Math.round(maxSize / 1024 / 1024)}MB`
                };
            }

            if (!allowedTypes.includes(file.mimetype)) {
                return {
                    valid: false,
                    error: `File type ${file.mimetype} is not allowed. Allowed types: ${allowedTypes.join(', ')}`
                };
            }

            // Check for potentially dangerous file extensions
            const fileExtension = policy.extensionOf(file.originalname);

            if (policy.BLOCKED_EXTENSIONS.has(fileExtension) || policy.blockedInnerExtensions(file.originalname).length > 0) {
                return {
                    valid: false,
                    error: `File extension .${fileExtension} is not allowed for security reasons`
                };
            }

            return { valid: true };
            
        } catch (error) {
            return {
                valid: false,
                error: error.message
            };
        }
    }

    getConfiguration() {
        return {
            provider: this.config?.provider || 'local',
            maxFileSize: this.config?.maxFileSize || DEFAULT_MAX_FILE_SIZE,
            allowedTypes: this.config?.allowedTypes || [],
            isInitialized: this.initialized,
            providerConfig: this.getProviderConfig()
        };
    }

    getProviderConfig() {
        if (!this.config) return {};
        
        switch (this.config.provider) {
            case 'local':
                return {
                    uploadDir: this.config.local?.uploadDir || './uploads',
                    baseUrl: this.config.local?.baseUrl || (process.env.FILES_PUBLIC_URL || 'http://localhost:3010/files')
                };
            case 'aws':
                return {
                    region: this.config.aws?.region,
                    bucket: this.config.aws?.bucket,
                    endpoint: this.config.aws?.endpoint || null
                };
            case 'azure':
                return {
                    containerName: this.config.azure?.containerName || 'ticket-attachments'
                };
            default:
                return {};
        }
    }

    async updateConfiguration(newConfig) {
        try {
            const result = await this.initialize(newConfig);
            console.log('📁 Storage configuration updated successfully');
            return result;
        } catch (error) {
            console.error('Failed to update storage configuration:', error);
            throw error;
        }
    }

    ensureInitialized() {
        if (!this.initialized || !this.provider) {
            throw new Error('Storage Manager not initialized. Call initialize() first.');
        }
    }

    // Static method to get default configuration
    static getDefaultConfig() {
        return {
            provider: 'local',
            maxFileSize: DEFAULT_MAX_FILE_SIZE,
            allowedTypes: POLICY_MIME_TYPES,
            local: {
                uploadDir: './uploads',
                baseUrl: (process.env.FILES_PUBLIC_URL || 'http://localhost:3010/files')
            }
        };
    }

    // Static method to validate configuration without initializing
    static validateConfiguration(config) {
        try {
            const manager = new StorageManager();
            manager.validateConfig(config);
            return { valid: true };
        } catch (error) {
            return { valid: false, error: error.message };
        }
    }
}

/**
 * Build the storage configuration from environment variables.
 *
 *   STORAGE_PROVIDER=local|aws|azure   (default local)
 *   S3:    AWS_S3_BUCKET, AWS_REGION, AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY (optional: IAM role),
 *          AWS_S3_ENDPOINT + AWS_S3_FORCE_PATH_STYLE=true (S3-compatible stores), AWS_S3_SSE (e.g. AES256)
 *   Azure: AZURE_STORAGE_CONNECTION_STRING (or AZURE_STORAGE_ACCOUNT + AZURE_STORAGE_KEY), AZURE_STORAGE_CONTAINER
 *   STORAGE_KEY_PREFIX                 object key prefix for cloud providers (default "attachments/")
 *
 * If a cloud provider is requested but its settings are incomplete the service does NOT crash: it falls
 * back to local storage and returns a one-line `warning` for the caller to log.
 * @returns {{config: object, warning: string|null}}
 */
function configFromEnv(env = process.env, base = {}) {
    const requested = (env.STORAGE_PROVIDER || 'local').toLowerCase();
    const keyPrefix = env.STORAGE_KEY_PREFIX;
    const local = { provider: 'local', ...base };

    if (requested === 'aws') {
        if (!env.AWS_S3_BUCKET || !env.AWS_REGION) {
            return { config: local, warning: 'STORAGE_PROVIDER=aws but AWS_S3_BUCKET / AWS_REGION are not set; using local storage' };
        }
        return {
            config: {
                ...base,
                provider: 'aws',
                aws: {
                    bucket: env.AWS_S3_BUCKET,
                    region: env.AWS_REGION,
                    accessKeyId: env.AWS_ACCESS_KEY_ID || undefined,
                    secretAccessKey: env.AWS_SECRET_ACCESS_KEY || undefined,
                    endpoint: env.AWS_S3_ENDPOINT || undefined,
                    forcePathStyle: env.AWS_S3_FORCE_PATH_STYLE === 'true',
                    serverSideEncryption: env.AWS_S3_SSE || undefined,
                    keyPrefix
                }
            },
            warning: null
        };
    }

    if (requested === 'azure') {
        const connectionString = env.AZURE_STORAGE_CONNECTION_STRING;
        const accountName = env.AZURE_STORAGE_ACCOUNT;
        const accountKey = env.AZURE_STORAGE_KEY;
        if (!connectionString && !(accountName && accountKey)) {
            return { config: local, warning: 'STORAGE_PROVIDER=azure but AZURE_STORAGE_CONNECTION_STRING is not set; using local storage' };
        }
        return {
            config: {
                ...base,
                provider: 'azure',
                azure: { connectionString, accountName, accountKey, containerName: env.AZURE_STORAGE_CONTAINER || undefined, keyPrefix }
            },
            warning: null
        };
    }

    if (requested !== 'local') {
        return { config: local, warning: `Unknown STORAGE_PROVIDER "${requested}"; using local storage` };
    }
    return { config: local, warning: null };
}

// Export singleton instance (class and env helper attached for tests / server start-up)
const instance = new StorageManager();
instance.StorageManager = StorageManager;
instance.configFromEnv = configFromEnv;
module.exports = instance;
