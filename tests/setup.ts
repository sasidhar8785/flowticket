// Test setup and global configuration
import 'jest';

// Mock localStorage for frontend tests
const localStorageMock = {
  getItem: jest.fn(),
  setItem: jest.fn(),
  removeItem: jest.fn(),
  clear: jest.fn(),
};
global.localStorage = localStorageMock;

// Mock fetch for API tests
global.fetch = jest.fn();

// Test database configuration
export const testDbConfig = {
  host: 'localhost',
  port: 5433,
  database: 'flowticket_test',
  user: 'flowticket',
  password: 'flowticket123',
};

// Test API endpoints
export const testApiConfig = {
  baseUrl: 'http://localhost:3080',
  searchServiceUrl: 'http://localhost:3019',
  authServiceUrl: 'http://localhost:3001',
  ticketServiceUrl: 'http://localhost:3002',
};

// Mock auth token for tests
export const mockAuthToken = 'mock_token_development_only';

// Test user data
export const testUsers = {
  admin: {
    id: 'test-admin-1',
    email: 'admin@test.com',
    name: 'Test Admin',
    role: 'admin',
    tenantId: 'test-tenant-1'
  },
  user: {
    id: 'test-user-1',
    email: 'user@test.com',
    name: 'Test User',
    role: 'user',
    tenantId: 'test-tenant-1'
  }
};

// Test tenant data
export const testTenant = {
  id: 'test-tenant-1',
  name: 'Test Tenant',
  domain: 'test.flowticket.com'
};

// Global test timeout
jest.setTimeout(30000);

// Cleanup after each test
afterEach(() => {
  jest.clearAllMocks();
});