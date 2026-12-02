/**
 * Abstract Storage Provider Interface
 * Base class for all storage providers (Local, AWS S3, Azure Blob)
 */

class StorageProvider {
    constructor(config) {
        this.config = config;
    }

    /**
     * Upload a file to storage
     * @param {Object} file - File object with buffer, originalname, mimetype, size
     * @param {Object} metadata - Additional metadata (tenantId, ticketId, uploadedBy)
     * @returns {Object} Upload result with fileId, url, etc.
     */
    async upload(file, metadata) {
        throw new Error('upload method must be implemented by storage provider');
    }

    /**
     * Download a file from storage
     * @param {string} fileId - Unique file identifier
     * @returns {Object} Download result with buffer, fileName, mimeType
     */
    async download(fileId) {
        throw new Error('download method must be implemented by storage provider');
    }

    /**
     * Delete a file from storage
     * @param {string} fileId - Unique file identifier
     */
    async delete(fileId) {
        throw new Error('delete method must be implemented by storage provider');
    }

    /**
     * Get a temporary URL for file access
     * @param {string} fileId - Unique file identifier
     * @param {number} expiresIn - URL expiration time in seconds
     * @returns {string} Temporary access URL
     */
    async getUrl(fileId, expiresIn = 3600) {
        throw new Error('getUrl method must be implemented by storage provider');
    }

    /**
     * Check if a file exists in storage
     * @param {string} fileId - Unique file identifier
     * @returns {boolean} True if file exists
     */
    async exists(fileId) {
        throw new Error('exists method must be implemented by storage provider');
    }

    /**
     * Get file metadata
     * @param {string} fileId - Unique file identifier
     * @returns {Object} File metadata
     */
    async getMetadata(fileId) {
        throw new Error('getMetadata method must be implemented by storage provider');
    }

    /**
     * Test storage connection and configuration
     * @returns {Object} Test result with success status and details
     */
    async testConnection() {
        throw new Error('testConnection method must be implemented by storage provider');
    }
}

module.exports = StorageProvider;
