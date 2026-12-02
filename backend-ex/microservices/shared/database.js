import { Pool } from 'pg';
import { createRequire } from 'node:module';

// Every pool made here is exported to Prometheus (db_pool_connections, db_queries_total, ...): see shared/business-metrics.cjs
const { instrumentPool } = createRequire(import.meta.url)('../../shared/business-metrics.cjs');

// Database connection pool shared across microservices
const createDatabasePool = () => instrumentPool(buildDatabasePool());

const buildDatabasePool = () => {
  // If DATABASE_URL is provided, use it directly
  if (process.env.DATABASE_URL) {
    console.log('🔧 Using DATABASE_URL for connection');
    return new Pool({
      connectionString: process.env.DATABASE_URL,
      max: 20,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 2000,
    });
  }
  
  // Individual environment variables. There is NO built-in default password in any environment:
  // set DATABASE_URL or DB_PASSWORD (for local development copy .env.example -> .env).
  if (!process.env.DB_PASSWORD) {
    throw new Error('[config] DB_PASSWORD (or DATABASE_URL) is not set. Refusing to connect with a default database password.');
  }
  console.log('🔧 Using individual DB env vars for connection');
  return new Pool({
    user: process.env.DB_USER || 'flowticket',
    host: process.env.DB_HOST || 'localhost',
    database: process.env.DB_NAME || 'flowticket',
    password: process.env.DB_PASSWORD,
    port: process.env.DB_PORT || 5434,
    max: 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 2000,
  });
};

// Test database connection
const testConnection = async (pool) => {
  try {
    const client = await pool.connect();
    console.log('✅ Database connected successfully');
    
    const result = await client.query('SELECT NOW() as current_time, version() as pg_version');
    console.log('🕐 Database time:', result.rows[0].current_time);
    console.log('🗄️  PostgreSQL version:', result.rows[0].pg_version.split(',')[0]);
    
    client.release();
    return true;
  } catch (err) {
    console.error('💥 Database connection error:', err.message);
    console.error('🔧 Please check database configuration and ensure PostgreSQL is running');
    return false;
  }
};

// Create default pool instance
export const pool = createDatabasePool();

// Export functions that services expect
export { createDatabasePool, testConnection };

// Initialize database on import
export async function initializeDatabase() {
  return await testConnection(pool);
}

export default pool;
