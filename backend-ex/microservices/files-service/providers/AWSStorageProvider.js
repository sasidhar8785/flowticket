const StorageProvider = require('./StorageProvider');
const crypto = require('crypto');
const { sanitizeFileName, normalizePrefix, assertSafeName, buildObjectMetadata, originalNameFrom } = require('./_shared');

/**
 * Amazon S3 (and S3-compatible stores such as MinIO / Cloudflare R2) via AWS SDK v3.
 *
 * Config: { bucket, region, accessKeyId?, secretAccessKey?, endpoint?, forcePathStyle?, keyPrefix? }
 * Credentials are optional: when omitted the SDK default chain is used (IAM role, env, shared config).
 * Call `await provider.init()` before use (StorageManager does this).
 */
class AWSStorageProvider extends StorageProvider {
    constructor(config, deps = {}) {
        super(config);
        this.bucket = config.bucket;
        this.region = config.region;
        this.endpoint = config.endpoint || undefined;
        this.forcePathStyle = Boolean(config.forcePathStyle);
        this.keyPrefix = normalizePrefix(config.keyPrefix);
        this.deps = deps; // { s3, presigner } for tests
        this.client = null;
    }

    async init() {
        const s3 = this.deps.s3 || require('@aws-sdk/client-s3');
        this.sdk = s3;
        this.getSignedUrlFn = (this.deps.presigner || require('@aws-sdk/s3-request-presigner')).getSignedUrl;

        const clientConfig = { region: this.region };
        if (this.endpoint) clientConfig.endpoint = this.endpoint;
        if (this.forcePathStyle) clientConfig.forcePathStyle = true;
        if (this.config.accessKeyId && this.config.secretAccessKey) {
            clientConfig.credentials = {
                accessKeyId: this.config.accessKeyId,
                secretAccessKey: this.config.secretAccessKey
            };
        }
        this.client = new s3.S3Client(clientConfig);
    }

    keyFor(fileName) {
        return `${this.keyPrefix}${assertSafeName(fileName)}`;
    }

    async upload(file, metadata = {}) {
        const fileId = crypto.randomUUID();
        const fileName = `${fileId}_${sanitizeFileName(file.originalname)}`;
        const key = this.keyFor(fileName);
        try {
            await this.client.send(new this.sdk.PutObjectCommand({
                Bucket: this.bucket,
                Key: key,
                Body: file.buffer,
                ContentType: file.mimetype,
                ServerSideEncryption: this.config.serverSideEncryption || undefined,
                Metadata: buildObjectMetadata(file, metadata, fileId)
            }));

            let url = null;
            try { url = await this.getUrl(fileName); } catch (e) { /* url is optional */ }

            return {
                fileId,
                fileName,
                filePath: key,
                url,
                size: file.size,
                mimeType: file.mimetype,
                provider: 'aws'
            };
        } catch (error) {
            console.error('S3 upload error:', error.message);
            throw new Error(`Failed to upload to S3: ${error.message}`);
        }
    }

    async download(fileName) {
        const key = this.keyFor(fileName);
        const result = await this.client.send(new this.sdk.GetObjectCommand({ Bucket: this.bucket, Key: key }));
        const buffer = Buffer.from(await result.Body.transformToByteArray());
        return {
            buffer,
            fileName: originalNameFrom(fileName, result.Metadata),
            mimeType: result.ContentType
        };
    }

    async delete(fileName) {
        // S3 DeleteObject is idempotent: deleting a missing key succeeds.
        await this.client.send(new this.sdk.DeleteObjectCommand({ Bucket: this.bucket, Key: this.keyFor(fileName) }));
    }

    async getUrl(fileName, expiresIn = 3600) {
        const command = new this.sdk.GetObjectCommand({ Bucket: this.bucket, Key: this.keyFor(fileName) });
        return this.getSignedUrlFn(this.client, command, { expiresIn });
    }

    async exists(fileName) {
        try {
            await this.client.send(new this.sdk.HeadObjectCommand({ Bucket: this.bucket, Key: this.keyFor(fileName) }));
            return true;
        } catch (error) {
            if (error.name === 'NotFound' || (error.$metadata && error.$metadata.httpStatusCode === 404)) return false;
            throw error;
        }
    }

    async getMetadata(fileName) {
        const result = await this.client.send(new this.sdk.HeadObjectCommand({ Bucket: this.bucket, Key: this.keyFor(fileName) }));
        return {
            fileName: originalNameFrom(fileName, result.Metadata),
            size: result.ContentLength,
            mimeType: result.ContentType,
            lastModified: result.LastModified,
            etag: result.ETag
        };
    }

    /** Real round trip: HeadBucket proves the bucket exists and the credentials may access it. */
    async testConnection() {
        try {
            await this.client.send(new this.sdk.HeadBucketCommand({ Bucket: this.bucket }));
            return {
                success: true,
                message: 'AWS S3 connection successful',
                details: { bucket: this.bucket, region: this.region, endpoint: this.endpoint || null }
            };
        } catch (error) {
            return {
                success: false,
                message: 'AWS S3 connection failed',
                error: error.name === 'NotFound' ? `Bucket "${this.bucket}" was not found` : error.message
            };
        }
    }
}

module.exports = AWSStorageProvider;
