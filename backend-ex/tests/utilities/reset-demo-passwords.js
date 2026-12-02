// Reset demo user passwords to known values for testing
import bcryptjs from 'bcryptjs';
import pkg from 'pg';
const { Pool } = pkg;

const pool = new Pool({
  user: process.env.DB_USER || 'flowticket',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'flowticket',
  password: process.env.DB_PASSWORD ?? 'flowticket123', // dev default; override via DB_PASSWORD
  port: 5434,
});

async function resetDemoPasswords() {
  console.log('🔄 Resetting demo user passwords...');
  
  try {
    // Hash new passwords
    const adminHash = await bcryptjs.hash('admin123', 10);
    const agentHash = await bcryptjs.hash('agent123', 10);
    const userHash = await bcryptjs.hash('user123', 10);
    
    // Update passwords in database
    await pool.query(
      `UPDATE users SET password_hash = $1 WHERE email = 'demo.admin@flowticket.com'`,
      [adminHash]
    );
    console.log('✅ Updated demo.admin@flowticket.com password to: admin123');
    
    await pool.query(
      `UPDATE users SET password_hash = $1 WHERE email = 'demo.agent@flowticket.com'`,
      [agentHash]
    );
    console.log('✅ Updated demo.agent@flowticket.com password to: agent123');
    
    await pool.query(
      `UPDATE users SET password_hash = $1 WHERE email = 'demo.user@flowticket.com'`,
      [userHash]
    );
    console.log('✅ Updated demo.user@flowticket.com password to: user123');
    
    console.log('\n🎉 All demo passwords reset successfully!');
    console.log('Credentials:');
    console.log('  demo.admin@flowticket.com : admin123');
    console.log('  demo.agent@flowticket.com : agent123');
    console.log('  demo.user@flowticket.com  : user123');
    
  } catch (error) {
    console.error('❌ Error resetting passwords:', error);
  } finally {
    await pool.end();
  }
}

resetDemoPasswords();