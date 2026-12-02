const StorageProvider = require('./StorageProvider');
const crypto = require('crypto');
const { sanitizeFileName, normalizePrefix, assertSafeName, buildObjectMetadata, originalNameFrom } = require('./_shared');

/**
 * Azure Blob Storage.
 *
 * Config: { connectionString } or { accountName, accountKey }, plus { containerName?, keyPrefix? }.
 * Temporary read URLs (SAS) need shared-key credentials; with other credentials getUrl() throws a clear
 * error instead of returning a raw URL to a private container that would not work.
 * Call `await provider.init()` before use (StorageManager does this).
 */
class AzureStorageProvider extends StorageProvider {
    constructor(config, deps = {}) {
        super(config);
        this.containerName = config.containerName || 'ticket-attachments';
        this.keyPrefix = normalizePrefix(config.keyPrefix);
        this.deps = deps; // { sdk } for tests
        this.container = null;
    }

    async init() {
        const sdk = this.deps.sdk || require('@azure/storage-blob');
        this.sdk = sdk;
        let service;
        if (this.config.connectionString) {
            service = sdk.BlobServiceClient.fromConnectionString(this.config.connectionString);
        } else if (this.config.accountName && this.config.accountKey) {
            const credential = new sdk.StorageSharedKeyCredential(this.config.accountName, this.config.accountKey);
            service = new sdk.BlobServiceClient(`https://${this.config.accountName}.blob.core.windows.net`, credential);
        } else {
            throw new Error('Azure Blob Storage needs a connection string or an account name and key');
        }
        this.service = service;
        this.container = service.getContainerClient(this.containerName);
    }

    blobFor(fileName) {
        return this.container.getBlockBlobClient(`${this.keyPrefix}${assertSafeName(fileName)}`);
    }

    async upload(file, metadata = {}) {
        const fileId = crypto.randomUUID();
        const fileName = `${fileId}_${sanitizeFileName(file.originalname)}`;
        const blob = this.blobFor(fileName);
        try {
            await blob.uploadData(file.buffer, {
                blobHTTPHeaders: { blobContentType: file.mimetype },
                metadata: buildObjectMetadata(file, metadata, fileId)
            });

            let url = null;
            try { url = await this.getUrl(fileName); } catch (e) { /* url is optional */ }

            return {
                fileId,
                fileName,
                filePath: `${this.keyPrefix}${fileName}`,
                url,
                size: file.size,
                mimeType: file.mimetype,
                provider: 'azure'
            };
        } catch (error) {
            console.error('Azure Blob upload error:', error.message);
            throw new Error(`Failed to upload to Azure: ${error.message}`);
        }
    }

    async download(fileName) {
        const blob = this.blobFor(fileName);
        const [buffer, props] = await Promise.all([blob.downloadToBuffer(), blob.getProperties()]);
        return {
            buffer,
            fileName: originalNameFrom(fileName, props.metadata),
            mimeType: props.contentType
        };
    }

    async delete(fileName) {
        await this.blobFor(fileName).deleteIfExists();
    }

    async getUrl(fileName, expiresIn = 3600) {
        const blob = this.blobFor(fileName);
        try {
            return await blob.generateSasUrl({
                permissions: this.sdk.BlobSASPermissions.parse('r'),
                expiresOn: new Date(Date.now() + expiresIn * 1000)
            });
        } catch (error) {
            throw new Error('Cannot create a temporary Azure URL: shared-key credentials (connection string with AccountKey) are required');
        }
    }

    async exists(fileName) {
        return this.blobFor(fileName).exists();
    }

    async getMetadata(fileName) {
        const props = await this.blobFor(fileName).getProperties();
        return {
            fileName: originalNameFrom(fileName, props.metadata),
            size: props.contentLength,
            mimeType: props.contentType,
            lastModified: props.lastModified,
            etag: props.etag
        };
    }

    /** Real round trip: ensures the container exists (creating a private one when missing) and reads its properties. */
    async testConnection() {
        try {
            await this.container.createIfNotExists();
            await this.container.getProperties();
            return {
                success: true,
                message: 'Azure Blob Storage connection successful',
                details: { containerName: this.containerName, accountName: this.service.accountName }
            };
        } catch (error) {
            return {
                success: false,
                message: 'Azure Blob Storage connection failed',
                error: error.message
            };
        }
    }
}

module.exports = AzureStorageProvider;
