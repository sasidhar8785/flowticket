# 🚀 Quick SIEM Integration - 5 Minute Setup

## Add Security Monitoring to Auth Service (Example)

### **Step 1: Add SIEM to auth-service (2 minutes)**

```javascript
// backend-ex/microservices/auth-service/server.cjs

// ADD THIS AT THE TOP (with other requires)
const { 
  trackAuthAttempt, 
  securityMiddleware,
  logSecurityEvent,
  SECURITY_EVENTS 
} = require('../../shared/siem');
const { setupSIEM } = require('../../shared/siem');

// INITIALIZE SIEM (after logger setup)
setupSIEM({ logger });

// ADD SECURITY MIDDLEWARE (before routes)
app.use(securityMiddleware());

// REPLACE YOUR LOGIN ENDPOINT
app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const ip = req.ip || req.headers['x-forwarded-for'];
    
    // Validate credentials
    const user = await pool.query(
      'SELECT * FROM users WHERE email = $1',
      [email]
    );
    
    if (user.rows.length === 0 || !await bcrypt.compare(password, user.rows[0].password_hash)) {
      // ⭐ TRACK FAILED ATTEMPT
      const result = await trackAuthAttempt(email, false, ip, {
        reason: 'Invalid credentials',
        userAgent: req.headers['user-agent']
      });
      
      // ⭐ BRUTE FORCE DETECTION
      if (result.blocked) {
        return res.status(429).json({
          success: false,
          message: 'Too many failed attempts. Please try again in 15 minutes.',
          securityEvent: 'BRUTE_FORCE_DETECTED'
        });
      }
      
      return res.status(401).json({ 
        success: false, 
        message: 'Invalid credentials' 
      });
    }
    
    // ⭐ TRACK SUCCESSFUL LOGIN
    await trackAuthAttempt(email, true, ip, {
      userId: user.rows[0].id,
      tenantId: user.rows[0].tenant_id,
      userAgent: req.headers['user-agent']
    });
    
    // Generate token
    const token = jwt.sign(
      { userId: user.rows[0].id, email, tenantId: user.rows[0].tenant_id },
      JWT_SECRET,
      { expiresIn: '24h' }
    );
    
    res.json({ success: true, token, user: { id: user.rows[0].id, email } });
    
  } catch (error) {
    logger.error('Login error', { error: error.message });
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ADD LOGOUT TRACKING
app.post('/api/auth/logout', authenticateToken, async (req, res) => {
  try {
    // ⭐ TRACK LOGOUT
    logSecurityEvent(SECURITY_EVENTS.LOGOUT, {
      userId: req.user.userId,
      email: req.user.email,
      tenantId: req.user.tenantId
    }, req);
    
    res.json({ success: true, message: 'Logged out successfully' });
  } catch (error) {
    logger.error('Logout error', { error: error.message });
    res.status(500).json({ success: false });
  }
});

// TRACK PASSWORD CHANGES
app.post('/api/auth/change-password', authenticateToken, async (req, res) => {
  try {
    const { oldPassword, newPassword } = req.body;
    const userId = req.user.userId;
    
    // Validate old password
    const user = await pool.query('SELECT * FROM users WHERE id = $1', [userId]);
    
    if (!await bcrypt.compare(oldPassword, user.rows[0].password_hash)) {
      // ⭐ TRACK FAILED PASSWORD CHANGE
      logSecurityEvent(SECURITY_EVENTS.PASSWORD_CHANGE_FAILED, {
        userId,
        reason: 'Invalid old password'
      }, req);
      
      return res.status(401).json({ success: false, message: 'Invalid password' });
    }
    
    // Update password
    const hashedPassword = await bcrypt.hash(newPassword, 10);
    await pool.query(
      'UPDATE users SET password_hash = $1 WHERE id = $2',
      [hashedPassword, userId]
    );
    
    // ⭐ TRACK SUCCESSFUL PASSWORD CHANGE
    logSecurityEvent(SECURITY_EVENTS.PASSWORD_CHANGED, {
      userId,
      email: req.user.email
    }, req, 'MEDIUM');
    
    res.json({ success: true, message: 'Password changed successfully' });
    
  } catch (error) {
    logger.error('Password change error', { error: error.message });
    res.status(500).json({ success: false });
  }
});
```

### **Step 2: Test It (1 minute)**

```bash
# Start your auth service
pm2 restart auth-service

# Test failed login (should track)
curl -X POST http://localhost:3001/api/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"test@example.com","password":"wrongpassword"}'

# Check security logs
tail -f backend-ex/logs/combined.log | grep "LOGIN_FAILURE"

# Test brute force detection (try 5+ times)
for i in {1..6}; do
  curl -X POST http://localhost:3001/api/auth/login \
    -H "Content-Type: application/json" \
    -d '{"email":"admin@example.com","password":"wrong"}';
  sleep 1;
done

# After 5 attempts, you'll see:
# - BRUTE_FORCE_DETECTED in logs
# - 429 response (account blocked)

# Check security events
tail -f backend-ex/logs/combined.log | grep "SECURITY_EVENT"
```

### **Step 3: View Security Events (2 minutes)**

```bash
# All security events today
grep "SECURITY_EVENT" backend-ex/logs/combined.log | grep "$(date +%Y-%m-%d)"

# Failed logins only
grep "LOGIN_FAILURE" backend-ex/logs/combined.log

# Brute force attempts
grep "BRUTE_FORCE_DETECTED" backend-ex/logs/combined.log

# Group by IP
grep "LOGIN_FAILURE" backend-ex/logs/combined.log | grep -o '"ip":"[^"]*"' | sort | uniq -c

# Example output:
# {
#   "level": "warn",
#   "timestamp": "2026-01-02T10:30:15.123Z",
#   "message": "SECURITY_EVENT",
#   "event": "auth.login_failure",
#   "severity": "medium",
#   "details": {
#     "email": "admin@example.com",
#     "ip": "127.0.0.1",
#     "reason": "Invalid credentials",
#     "userAgent": "curl/7.64.1"
#   }
# }
```

---

## 🎯 That's It! You Now Have:

✅ **Brute force detection** - Automatic account blocking after 5 failed attempts  
✅ **Failed login tracking** - Know who's trying to break in  
✅ **Successful login tracking** - Complete audit trail  
✅ **Password change monitoring** - Track security-sensitive operations  
✅ **Security event logging** - All events in structured format  
✅ **Real-time monitoring** - View events as they happen  

---

## 📊 Next: Add to Other Services

Copy the same pattern to:

1. **ticket-service** → Track data operations (create, update, delete)
2. **user-service** → Track permission changes
3. **reports-service** → Track data exports (GDPR)
4. **tenant-service** → Track tenant operations

**Same 3 steps:**
1. Add SIEM imports and middleware
2. Use `trackAuthAttempt()` or `auditDataOperation()`
3. Test and view logs

See [SIEM_INTEGRATION_GUIDE.md](../docs/guides/SIEM_INTEGRATION_GUIDE.md) for complete examples!

---

## 🚨 Security Events You'll See

```json
// Login failure
{
  "event": "auth.login_failure",
  "severity": "medium",
  "email": "user@example.com",
  "ip": "192.168.1.100"
}

// Brute force detected
{
  "event": "threat.brute_force",
  "severity": "critical",
  "email": "admin@example.com",
  "failedAttempts": 5,
  "action": "Account temporarily blocked"
}

// Password changed
{
  "event": "auth.password_changed",
  "severity": "medium",
  "userId": "user123",
  "email": "user@example.com"
}

// Permission changed
{
  "event": "auth.permission_changed",
  "severity": "high",
  "targetUserId": "user456",
  "oldRole": "viewer",
  "newRole": "admin",
  "changedBy": "admin@example.com"
}
```

---

## 🎓 Pro Tips

1. **Monitor security logs regularly:**
   ```bash
   # Create alias in ~/.zshrc
   alias security-logs='tail -f backend-ex/logs/combined.log | grep SECURITY_EVENT'
   
   # Then just run:
   security-logs
   ```

2. **Set up alerts in production:**
   - BRUTE_FORCE_DETECTED → Immediate Slack/email
   - SQL_INJECTION_ATTEMPT → Critical alert
   - PERMISSION_CHANGED to admin → Review required

3. **Weekly security review:**
   ```bash
   # Generate weekly report
   grep "SECURITY_EVENT" backend-ex/logs/combined.log | \
   grep "$(date -v-7d +%Y-%m-%d)" | \
   jq -r '.event' | sort | uniq -c
   ```

4. **Compliance reporting:**
   - Keep logs for 90 days (configurable in logger.js)
   - Export to SIEM platform (Splunk, ELK) if needed
   - Generate GDPR reports on demand

---

**You're now protected! 🔐**

Every authentication attempt is tracked, brute force attacks are blocked automatically, and you have complete audit trails for compliance.

**Total setup time: 5 minutes**  
**Security improvement: Infinite** 🎉
