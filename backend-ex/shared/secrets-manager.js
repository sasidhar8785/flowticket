/**
 * P2: Secrets Management
 * 
 * Centralized secrets management with support for multiple backends:
 * - Environment variables (default, development)
 * - AWS Secrets Manager
 * - Azure Key Vault
 * - HashiCorp Vault
 * - Kubernetes Secrets
 * 
 * Features:
 * - Secret rotation support
 * - Caching with configurable TTL
 * - Fallback chain
 * - Audit logging
 * 
 * Usage:
 *   import { getSecret, secretsManager } from './shared/secrets-manager.js';
 *   
 *   const dbPassword = await getSecret('DATABASE_PASSWORD');
 */

// Configuration
const CONFIG = {
  provider: process.env.SECRETS_PROVIDER || 'env', // env, aws, azure, vault, k8s
  cacheTTL: parseInt(process.env.SECRETS_CACHE_TTL) || 300, // 5 minutes
  rotationInterval: parseInt(process.env.SECRETS_ROTATION_INTERVAL) || 86400, // 24 hours
  audit: process.env.SECRETS_AUDIT === 'true'
};

// In-memory cache for secrets
const secretsCache = new Map();

/**
 * Base Secrets Provider interface
 */
class SecretsProvider {
  async getSecret(key) {
    throw new Error('getSecret must be implemented');
  }
  
  async setSecret(key, value) {
    throw new Error('setSecret not supported by this provider');
  }
  
  async deleteSecret(key) {
    throw new Error('deleteSecret not supported by this provider');
  }
  
  async listSecrets() {
    return [];
  }
}

/**
 * Environment Variables Provider (Default)
 */
class EnvSecretsProvider extends SecretsProvider {
  async getSecret(key) {
    return process.env[key];
  }
  
  async listSecrets() {
    return Object.keys(process.env).filter(key => 
      key.includes('SECRET') || 
      key.includes('KEY') || 
      key.includes('PASSWORD') ||
      key.includes('TOKEN')
    );
  }
}

/**
 * AWS Secrets Manager Provider
 */
class AWSSecretsProvider extends SecretsProvider {
  constructor() {
    super();
    this.client = null;
    this.region = process.env.AWS_REGION || 'us-east-1';
  }

  async init() {
    if (!this.client) {
      try {
        const { SecretsManagerClient, GetSecretValueCommand } = await import('@aws-sdk/client-secrets-manager');
        this.client = new SecretsManagerClient({ region: this.region });
        this.GetSecretValueCommand = GetSecretValueCommand;
      } catch (error) {
        console.warn('AWS SDK not available:', error.message);
      }
    }
  }

  async getSecret(key) {
    await this.init();
    if (!this.client) return process.env[key]; // Fallback to env
    
    try {
      const command = new this.GetSecretValueCommand({ SecretId: key });
      const response = await this.client.send(command);
      
      if (response.SecretString) {
        // Try to parse as JSON first
        try {
          const parsed = JSON.parse(response.SecretString);
          return parsed.value || parsed[key] || response.SecretString;
        } catch {
          return response.SecretString;
        }
      }
      return null;
    } catch (error) {
      console.error(`AWS Secrets Manager error for ${key}:`, error.message);
      return process.env[key]; // Fallback to env
    }
  }
}

/**
 * Azure Key Vault Provider
 */
class AzureKeyVaultProvider extends SecretsProvider {
  constructor() {
    super();
    this.client = null;
    this.vaultUrl = process.env.AZURE_KEY_VAULT_URL;
  }

  async init() {
    if (!this.client && this.vaultUrl) {
      try {
        const { SecretClient } = await import('@azure/keyvault-secrets');
        const { DefaultAzureCredential } = await import('@azure/identity');
        this.client = new SecretClient(this.vaultUrl, new DefaultAzureCredential());
      } catch (error) {
        console.warn('Azure SDK not available:', error.message);
      }
    }
  }

  async getSecret(key) {
    await this.init();
    if (!this.client) return process.env[key]; // Fallback to env

    try {
      // Convert environment variable style to Azure Key Vault style
      const azureKey = key.replace(/_/g, '-').toLowerCase();
      const secret = await this.client.getSecret(azureKey);
      return secret.value;
    } catch (error) {
      console.error(`Azure Key Vault error for ${key}:`, error.message);
      return process.env[key]; // Fallback to env
    }
  }
}

/**
 * HashiCorp Vault Provider
 */
class VaultSecretsProvider extends SecretsProvider {
  constructor() {
    super();
    this.vaultAddr = process.env.VAULT_ADDR;
    this.vaultToken = process.env.VAULT_TOKEN;
    this.secretsPath = process.env.VAULT_SECRETS_PATH || 'secret/data/flowticket';
  }

  async getSecret(key) {
    if (!this.vaultAddr || !this.vaultToken) {
      return process.env[key];
    }

    try {
      const response = await fetch(`${this.vaultAddr}/v1/${this.secretsPath}`, {
        headers: {
          'X-Vault-Token': this.vaultToken
        }
      });

      if (!response.ok) {
        throw new Error(`Vault returned ${response.status}`);
      }

      const data = await response.json();
      return data.data?.data?.[key] || data.data?.[key];
    } catch (error) {
      console.error(`Vault error for ${key}:`, error.message);
      return process.env[key]; // Fallback to env
    }
  }
}

/**
 * Kubernetes Secrets Provider
 * Reads from mounted secret files in /var/run/secrets/
 */
class K8sSecretsProvider extends SecretsProvider {
  constructor() {
    super();
    this.secretsPath = process.env.K8S_SECRETS_PATH || '/var/run/secrets/flowticket';
  }

  async getSecret(key) {
    const fs = await import('fs/promises');
    const path = await import('path');
    
    try {
      const secretFile = path.join(this.secretsPath, key);
      const value = await fs.readFile(secretFile, 'utf-8');
      return value.trim();
    } catch (error) {
      // File not found, fallback to env
      return process.env[key];
    }
  }
}

/**
 * Secrets Manager - Main class
 */
class SecretsManager {
  constructor() {
    this.provider = this.createProvider();
    this.cache = secretsCache;
    this.accessLog = [];
  }

  createProvider() {
    switch (CONFIG.provider) {
      case 'aws':
        return new AWSSecretsProvider();
      case 'azure':
        return new AzureKeyVaultProvider();
      case 'vault':
        return new VaultSecretsProvider();
      case 'k8s':
        return new K8sSecretsProvider();
      case 'env':
      default:
        return new EnvSecretsProvider();
    }
  }

  /**
   * Get a secret with caching
   */
  async getSecret(key, options = {}) {
    const { skipCache = false, defaultValue = undefined } = options;

    // Check cache first
    if (!skipCache) {
      const cached = this.cache.get(key);
      if (cached && cached.expiry > Date.now()) {
        this.logAccess(key, 'cache-hit');
        return cached.value;
      }
    }

    // Fetch from provider
    const value = await this.provider.getSecret(key);
    
    if (value !== undefined && value !== null) {
      // Cache the value
      this.cache.set(key, {
        value,
        expiry: Date.now() + (CONFIG.cacheTTL * 1000),
        fetchedAt: new Date().toISOString()
      });
      
      this.logAccess(key, 'provider-fetch');
      return value;
    }

    this.logAccess(key, 'not-found');
    return defaultValue;
  }

  /**
   * Get multiple secrets at once
   */
  async getSecrets(keys) {
    const results = {};
    await Promise.all(keys.map(async (key) => {
      results[key] = await this.getSecret(key);
    }));
    return results;
  }

  /**
   * Clear cache for a specific key or all keys
   */
  clearCache(key = null) {
    if (key) {
      this.cache.delete(key);
    } else {
      this.cache.clear();
    }
  }

  /**
   * Log secret access for audit
   */
  logAccess(key, action) {
    if (!CONFIG.audit) return;

    const logEntry = {
      timestamp: new Date().toISOString(),
      key: key.replace(/./g, (c, i) => i < 3 ? c : '*'), // Mask key
      action,
      provider: CONFIG.provider
    };

    this.accessLog.push(logEntry);
    
    // Keep only last 1000 entries
    if (this.accessLog.length > 1000) {
      this.accessLog = this.accessLog.slice(-1000);
    }

    console.log(`[SECRETS] ${action}: ${logEntry.key}`);
  }

  /**
   * Get audit log
   */
  getAuditLog() {
    return this.accessLog;
  }

  /**
   * Get status information
   */
  getStatus() {
    return {
      provider: CONFIG.provider,
      cacheTTL: CONFIG.cacheTTL,
      cachedSecrets: this.cache.size,
      auditEnabled: CONFIG.audit,
      recentAccess: this.accessLog.slice(-10)
    };
  }

  /**
   * Required secrets validation
   */
  async validateRequiredSecrets(requiredKeys) {
    const missing = [];
    const found = [];

    for (const key of requiredKeys) {
      const value = await this.getSecret(key);
      if (value === undefined || value === null || value === '') {
        missing.push(key);
      } else {
        found.push(key);
      }
    }

    return {
      valid: missing.length === 0,
      found,
      missing
    };
  }
}

// Singleton instance
export const secretsManager = new SecretsManager();

// Convenience function
export async function getSecret(key, options) {
  return secretsManager.getSecret(key, options);
}

// Validate required secrets at startup
export async function validateEnvironment() {
  const requiredSecrets = [
    'JWT_SECRET',
    'DATABASE_URL',
    // Add other required secrets here
  ];

  const result = await secretsManager.validateRequiredSecrets(requiredSecrets);
  
  if (!result.valid) {
    console.error('❌ Missing required secrets:', result.missing.join(', '));
    throw new Error(`Missing required secrets: ${result.missing.join(', ')}`);
  }

  console.log('✅ All required secrets validated');
  return result;
}

export default secretsManager;
