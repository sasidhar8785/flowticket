import { describe, it, expect, vi } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const AWSStorageProvider = require('../../microservices/files-service/providers/AWSStorageProvider.js');
const AzureStorageProvider = require('../../microservices/files-service/providers/AzureStorageProvider.js');
const storageManager = require('../../microservices/files-service/services/StorageManager.js');

const file = { originalname: '../../etc/pass wd?.pdf', mimetype: 'application/pdf', size: 3, buffer: Buffer.from('abc') };

// Minimal fake of @aws-sdk/client-s3: commands are plain objects tagged with their name.
const fakeS3 = () => {
  const sent = [];
  const cmd = (name) => class { constructor(input) { this.name = name; this.input = input; } };
  const handler = vi.fn(async (command) => {
    sent.push(command);
    if (command.name === 'GetObject') {
      return { Body: { transformToByteArray: async () => new Uint8Array([97, 98, 99]) }, ContentType: 'application/pdf', Metadata: { originalname: encodeURIComponent('my file.pdf') } };
    }
    if (command.name === 'HeadObject') {
      if (command.input.Key.endsWith('missing.txt')) throw Object.assign(new Error('nf'), { name: 'NotFound', $metadata: { httpStatusCode: 404 } });
      return { ContentLength: 3, ContentType: 'application/pdf', Metadata: {}, ETag: '"e"', LastModified: new Date(0) };
    }
    return {};
  });
  const S3Client = vi.fn().mockImplementation((cfg) => ({ cfg, send: handler }));
  return {
    sent,
    s3: { S3Client, PutObjectCommand: cmd('PutObject'), GetObjectCommand: cmd('GetObject'), DeleteObjectCommand: cmd('DeleteObject'), HeadObjectCommand: cmd('HeadObject'), HeadBucketCommand: cmd('HeadBucket') },
    presigner: { getSignedUrl: vi.fn(async (client, command, opts) => `https://signed.example/${command.input.Key}?exp=${opts.expiresIn}`) },
    S3Client
  };
};

describe('AWSStorageProvider (S3)', () => {
  const make = (extra = {}) => {
    const f = fakeS3();
    const p = new AWSStorageProvider({ bucket: 'b', region: 'eu-west-1', accessKeyId: 'AK', secretAccessKey: 'SK', ...extra }, { s3: f.s3, presigner: f.presigner });
    return { f, p };
  };

  it('does no work in the constructor and builds the client on init (endpoint / path style / creds)', async () => {
    const { f, p } = make({ endpoint: 'http://minio:9000', forcePathStyle: true });
    expect(f.S3Client).not.toHaveBeenCalled();
    await p.init();
    expect(f.S3Client.mock.calls[0][0]).toEqual({ region: 'eu-west-1', endpoint: 'http://minio:9000', forcePathStyle: true, credentials: { accessKeyId: 'AK', secretAccessKey: 'SK' } });
  });

  it('falls back to the default credential chain when no keys are given', async () => {
    const { f, p } = make({ accessKeyId: undefined, secretAccessKey: undefined });
    await p.init();
    expect(f.S3Client.mock.calls[0][0]).not.toHaveProperty('credentials');
  });

  it('uploads with a sanitized, prefixed key and returns the same shape as the local provider', async () => {
    const { f, p } = make();
    await p.init();
    const res = await p.upload(file, { tenantId: 't1', ticketId: 'k1', userId: 'u1' });
    const put = f.sent.find((c) => c.name === 'PutObject').input;
    expect(put.Key).toBe(`attachments/${res.fileName}`);
    expect(res.fileName).toMatch(/^[0-9a-f-]{36}_[A-Za-z0-9._-]+$/);
    expect(res.fileName).not.toContain('/');
    expect(put.Bucket).toBe('b');
    expect(put.Metadata).toMatchObject({ tenantid: 't1', ticketid: 'k1', uploadedby: 'u1' });
    expect(res).toMatchObject({ fileId: expect.any(String), filePath: put.Key, provider: 'aws', mimeType: 'application/pdf' });
    expect(res.url).toContain('https://signed.example/');
  });

  it('rejects names that could escape the key prefix', async () => {
    const { p } = make();
    await p.init();
    await expect(p.download('../secret')).rejects.toThrow(/Invalid file name/);
    await expect(p.delete('a/b')).rejects.toThrow(/Invalid file name/);
  });

  it('downloads, restores the original name, checks existence and signs URLs', async () => {
    const { p } = make();
    await p.init();
    const name = '11111111-1111-1111-1111-111111111111_x.pdf';
    const dl = await p.download(name);
    expect(dl.buffer.toString()).toBe('abc');
    expect(dl.fileName).toBe('my file.pdf');
    expect(await p.exists('missing.txt')).toBe(false);
    expect(await p.exists(name)).toBe(true);
    expect(await p.getUrl(name, 60)).toBe(`https://signed.example/attachments/${name}?exp=60`);
  });

  it('testConnection performs HeadBucket and reports real failures', async () => {
    const { f, p } = make();
    await p.init();
    expect((await p.testConnection()).success).toBe(true);
    expect(f.sent.at(-1).name).toBe('HeadBucket');
    f.s3.S3Client.mockImplementation(() => ({ send: async () => { throw Object.assign(new Error('Forbidden'), { name: 'Forbidden' }); } }));
    await p.init();
    expect(await p.testConnection()).toMatchObject({ success: false, error: 'Forbidden' });
  });
});

describe('AzureStorageProvider', () => {
  const fakeSdk = () => {
    const blob = {
      uploadData: vi.fn().mockResolvedValue({}),
      downloadToBuffer: vi.fn().mockResolvedValue(Buffer.from('abc')),
      getProperties: vi.fn().mockResolvedValue({ contentType: 'application/pdf', contentLength: 3, metadata: { originalname: 'doc.pdf' } }),
      deleteIfExists: vi.fn().mockResolvedValue({}),
      exists: vi.fn().mockResolvedValue(true),
      generateSasUrl: vi.fn().mockResolvedValue('https://acct.blob.core.windows.net/c/x?sig=1')
    };
    const container = { getBlockBlobClient: vi.fn(() => blob), createIfNotExists: vi.fn().mockResolvedValue({}), getProperties: vi.fn().mockResolvedValue({}) };
    const service = { accountName: 'acct', getContainerClient: vi.fn(() => container) };
    const BlobServiceClient = Object.assign(vi.fn().mockImplementation(() => service), { fromConnectionString: vi.fn(() => service) });
    return { blob, container, service, sdk: { BlobServiceClient, StorageSharedKeyCredential: vi.fn(), BlobSASPermissions: { parse: (p) => p } } };
  };

  it('requires credentials, and builds the container client on init', async () => {
    const f = fakeSdk();
    await expect(new AzureStorageProvider({}, { sdk: f.sdk }).init()).rejects.toThrow(/connection string/);
    const p = new AzureStorageProvider({ connectionString: 'UseDevelopmentStorage=true', containerName: 'files' }, { sdk: f.sdk });
    await p.init();
    expect(f.sdk.BlobServiceClient.fromConnectionString).toHaveBeenCalledWith('UseDevelopmentStorage=true');
    expect(f.service.getContainerClient).toHaveBeenCalledWith('files');
  });

  it('uploads with content type + metadata and blocks traversal on download', async () => {
    const f = fakeSdk();
    const p = new AzureStorageProvider({ connectionString: 'x' }, { sdk: f.sdk });
    await p.init();
    const res = await p.upload(file, { tenantId: 't1' });
    const [buf, opts] = f.blob.uploadData.mock.calls[0];
    expect(buf).toEqual(file.buffer);
    expect(opts.blobHTTPHeaders.blobContentType).toBe('application/pdf');
    expect(opts.metadata.tenantid).toBe('t1');
    expect(f.container.getBlockBlobClient.mock.calls[0][0]).toBe(`attachments/${res.fileName}`);
    expect(res.provider).toBe('azure');
    await expect(p.download('../x')).rejects.toThrow(/Invalid file name/);
    expect((await p.download('11111111-1111-1111-1111-111111111111_doc.pdf')).fileName).toBe('doc.pdf');
  });

  it('getUrl fails loudly instead of returning an unusable raw URL when SAS cannot be created', async () => {
    const f = fakeSdk();
    f.blob.generateSasUrl.mockRejectedValue(new Error('Can only generate the SAS when the client is initialized with a shared key credential'));
    const p = new AzureStorageProvider({ connectionString: 'x' }, { sdk: f.sdk });
    await p.init();
    await expect(p.getUrl('a.txt')).rejects.toThrow(/shared-key/);
  });

  it('testConnection ensures the container and reports failures', async () => {
    const f = fakeSdk();
    const p = new AzureStorageProvider({ connectionString: 'x' }, { sdk: f.sdk });
    await p.init();
    expect((await p.testConnection()).success).toBe(true);
    f.container.getProperties.mockRejectedValue(new Error('AuthorizationFailure'));
    expect(await p.testConnection()).toMatchObject({ success: false, error: 'AuthorizationFailure' });
  });
});

describe('StorageManager.configFromEnv', () => {
  const { configFromEnv } = storageManager;

  it('defaults to local', () => {
    expect(configFromEnv({}, { maxFileSize: 1 })).toEqual({ config: { provider: 'local', maxFileSize: 1 }, warning: null });
  });

  it('builds S3 config from env, with optional keys / endpoint', () => {
    const { config, warning } = configFromEnv({ STORAGE_PROVIDER: 'aws', AWS_S3_BUCKET: 'b', AWS_REGION: 'us-east-2', AWS_S3_ENDPOINT: 'http://minio:9000', AWS_S3_FORCE_PATH_STYLE: 'true' });
    expect(warning).toBeNull();
    expect(config.provider).toBe('aws');
    expect(config.aws).toMatchObject({ bucket: 'b', region: 'us-east-2', endpoint: 'http://minio:9000', forcePathStyle: true, accessKeyId: undefined });
  });

  it('degrades to local with a warning when cloud settings are missing (no crash)', () => {
    expect(configFromEnv({ STORAGE_PROVIDER: 'aws' })).toMatchObject({ config: { provider: 'local' }, warning: expect.stringContaining('AWS_S3_BUCKET') });
    expect(configFromEnv({ STORAGE_PROVIDER: 'azure' })).toMatchObject({ config: { provider: 'local' }, warning: expect.stringContaining('AZURE_STORAGE_CONNECTION_STRING') });
    expect(configFromEnv({ STORAGE_PROVIDER: 'gcs' }).warning).toMatch(/Unknown/);
  });

  it('builds Azure config from a connection string', () => {
    const { config } = configFromEnv({ STORAGE_PROVIDER: 'azure', AZURE_STORAGE_CONNECTION_STRING: 'cs', AZURE_STORAGE_CONTAINER: 'c' });
    expect(config.azure).toMatchObject({ connectionString: 'cs', containerName: 'c' });
  });

  it('initialize() calls the adapter init() before testing the connection, and validates config', async () => {
    const order = [];
    const mgr = new storageManager.StorageManager();
    const fake = { init: async () => order.push('init'), testConnection: async () => (order.push('test'), { success: true }) };
    vi.spyOn(AWSStorageProvider.prototype, 'init').mockImplementation(fake.init);
    vi.spyOn(AWSStorageProvider.prototype, 'testConnection').mockImplementation(fake.testConnection);
    await mgr.initialize({ provider: 'aws', aws: { bucket: 'b', region: 'r' } });
    expect(order).toEqual(['init', 'test']);
    await expect(mgr.initialize({ provider: 'aws', aws: { bucket: 'b', region: 'r', accessKeyId: 'only' } })).rejects.toThrow(/both accessKeyId/);
  });
});
