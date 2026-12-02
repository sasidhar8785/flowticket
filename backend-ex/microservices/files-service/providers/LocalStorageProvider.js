const StorageProvider = require('./StorageProvider');
const fs = require('fs').promises;
const path = require('path');
const crypto = require('crypto');
const { resolveInside } = require('../safe-path');

class LocalStorageProvider extends StorageProvider {
    constructor(config) {
        super(config);
        this.uploadDir = config.uploadDir || './uploads';
        this.baseUrl = config.baseUrl || process.env.FILES_PUBLIC_URL || 'http://localhost:3010/files';
        this.ensureUploadDir();
    }

    async ensureUploadDir() {
        try {
            await fs.mkdir(this.uploadDir, { recursive: true });
            console.log(`📁 Local storage directory ensured: ${this.uploadDir}`);
        } catch (error) {
            console.error('Failed to create upload directory:', error);
        }
    }

    async upload(file, metadata) {
        try {
            const fileId = crypto.randomUUID();
            const sanitizedName = this.sanitizeFileName(file.originalname);
            const fileName = `${fileId}_${sanitizedName}`;
            const filePath = resolveInside(this.uploadDir, fileName);
            
            await fs.writeFile(filePath, file.buffer);
            
            return {
                fileId,
                fileName,
                filePath,
                url: `${this.baseUrl}/${fileName}`,
                size: file.size,
                mimeType: file.mimetype,
                provider: 'local'
            };
        } catch (error) {
            console.error('Local storage upload error:', error);
            throw new Error(`Failed to upload file: ${error.message}`);
        }
    }

    async download(fileName) {
        try {
            // If fileName is a full filename, use it directly
            // If fileName appears to be a UUID, search for files that start with it
            let filePath;
            
            if (fileName.includes('_') || fileName.includes('.')) {
                // This looks like a full filename
                filePath = resolveInside(this.uploadDir, fileName);
            } else {
                // This looks like a UUID, search for files that start with it
                const files = await fs.readdir(this.uploadDir);
                const foundFileName = files.find(f => f.startsWith(fileName));
                
                if (!foundFileName) {
                    throw new Error('File not found');
                }
                
                filePath = resolveInside(this.uploadDir, foundFileName);
                fileName = foundFileName;
            }
            
            // Check if file exists
            try {
                await fs.access(filePath);
            } catch {
                throw new Error('File not found');
            }
            
            const buffer = await fs.readFile(filePath);
            
            return {
                buffer,
                fileName: fileName.includes('_') ? fileName.substring(37) : fileName, // Remove UUID prefix if present
                mimeType: this.getMimeType(fileName)
            };
        } catch (error) {
            console.error('Local storage download error:', error);
            throw error;
        }
    }

    async delete(fileName) {
        try {
            let filePath;
            
            if (fileName.includes('_') || fileName.includes('.')) {
                // This looks like a full filename
                filePath = resolveInside(this.uploadDir, fileName);
            } else {
                // This looks like a UUID, search for files that start with it
                const files = await fs.readdir(this.uploadDir);
                const foundFileName = files.find(f => f.startsWith(fileName));
                
                if (foundFileName) {
                    filePath = resolveInside(this.uploadDir, foundFileName);
                    fileName = foundFileName;
                } else {
                    console.log(`🔍 File not found for deletion: ${fileName}`);
                    return;
                }
            }
            
            // Check if file exists before trying to delete
            try {
                await fs.access(filePath);
                await fs.unlink(filePath);
                console.log(`🗑️ Deleted file: ${fileName}`);
            } catch (error) {
                if (error.code === 'ENOENT') {
                    console.log(`🔍 File not found for deletion: ${fileName}`);
                } else {
                    throw error;
                }
            }
        } catch (error) {
            console.error('Local storage delete error:', error);
            throw error;
        }
    }

    async getUrl(fileId, expiresIn = 3600) {
        try {
            const files = await fs.readdir(this.uploadDir);
            const fileName = files.find(f => f.startsWith(fileId));
            
            if (!fileName) {
                throw new Error('File not found');
            }
            
            // For local storage, return direct URL (no expiration needed)
            return `${this.baseUrl}/${fileName}`;
        } catch (error) {
            console.error('Local storage getUrl error:', error);
            throw error;
        }
    }

    async exists(fileId) {
        try {
            const files = await fs.readdir(this.uploadDir);
            return files.some(f => f.startsWith(fileId));
        } catch (error) {
            console.error('Local storage exists error:', error);
            return false;
        }
    }

    async getMetadata(fileId) {
        try {
            const files = await fs.readdir(this.uploadDir);
            const fileName = files.find(f => f.startsWith(fileId));
            
            if (!fileName) {
                throw new Error('File not found');
            }
            
            const filePath = resolveInside(this.uploadDir, fileName);
            const stats = await fs.stat(filePath);
            
            return {
                fileName: fileName.substring(37), // Remove UUID prefix
                size: stats.size,
                mimeType: this.getMimeType(fileName),
                lastModified: stats.mtime,
                created: stats.birthtime
            };
        } catch (error) {
            console.error('Local storage getMetadata error:', error);
            throw error;
        }
    }

    async testConnection() {
        try {
            // Test by trying to create a temporary file
            const testDir = this.uploadDir;
            await fs.mkdir(testDir, { recursive: true });
            
            const testFile = path.join(testDir, 'connection-test.txt');
            await fs.writeFile(testFile, 'test');
            await fs.unlink(testFile);
            
            return {
                success: true,
                message: 'Local storage connection successful',
                details: {
                    uploadDir: this.uploadDir,
                    baseUrl: this.baseUrl,
                    writable: true
                }
            };
        } catch (error) {
            return {
                success: false,
                message: 'Local storage connection failed',
                error: error.message
            };
        }
    }

    sanitizeFileName(fileName) {
        // Remove dangerous characters and ensure filename is safe
        return fileName
            .replace(/[^a-zA-Z0-9.-]/g, '_')
            .replace(/_{2,}/g, '_')
            .substring(0, 200); // Limit length
    }

    getMimeType(fileName) {
        const ext = path.extname(fileName).toLowerCase();
        const mimeTypes = {
            '.jpg': 'image/jpeg',
            '.jpeg': 'image/jpeg',
            '.png': 'image/png',
            '.gif': 'image/gif',
            '.webp': 'image/webp',
            '.pdf': 'application/pdf',
            '.txt': 'text/plain',
            '.csv': 'text/csv',
            '.doc': 'application/msword',
            '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            '.xls': 'application/vnd.ms-excel',
            '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            '.zip': 'application/zip',
            '.json': 'application/json'
        };
        return mimeTypes[ext] || 'application/octet-stream';
    }
}

module.exports = LocalStorageProvider;
