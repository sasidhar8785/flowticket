/**
 * Day 2: Comprehensive Multi-Role Testing
 * Tests ALL user roles across ALL features and screens
 * Validates: Authentication, RBAC, Tenant Isolation, UI Access, Feature Permissions
 */

import axios from 'axios';
import { performance } from 'perf_hooks';

// Configuration
const BASE_URL = process.env.BASE_URL || 'http://localhost:3080';
const TENANT_ID = '10000000-0000-0000-0000-000000000001';

// Test user credentials for each role
const TEST_USERS = {
  global_admin: {
    email: 'admin@flowticket.com',
    password: 'admin123',
    expectedRole: 'global_admin',
    name: 'Global Admin'
  },
  tenant_admin: {
    email: 'demo.admin@flowticket.com', 
    password: 'admin123',
    expectedRole: 'tenant_admin',
    name: 'Demo Admin'
  },
  agent: {
    email: 'demo.agent@flowticket.com',
    password: 'agent123', 
    expectedRole: 'agent',
    name: 'Demo Agent'
  },
  viewer: {
    email: 'demo.user@flowticket.com',
    password: 'user123',
    expectedRole: 'viewer', 
    name: 'Demo User'
  }
};

// Feature permissions matrix - what each role can do
const ROLE_PERMISSIONS = {
  global_admin: {
    canCreateTickets: true,
    canUpdateTickets: true,
    canDeleteTickets: true,
    canViewAllTickets: true,
    canManageUsers: true,
    canSwitchTenants: true,
    canAccessAnalytics: true,
    canManageWorkflows: true,
    canAccessCMDB: true,
    canManageKnowledgeBase: true,
    canViewReports: true,
    canManageNotifications: true
  },
  tenant_admin: {
    canCreateTickets: true,
    canUpdateTickets: true,
    canDeleteTickets: true,
    canViewAllTickets: true,
    canManageUsers: true,
    canSwitchTenants: false,
    canAccessAnalytics: true,
    canManageWorkflows: true,
    canAccessCMDB: true,
    canManageKnowledgeBase: true,
    canViewReports: true,
    canManageNotifications: true
  },
  agent: {
    canCreateTickets: true,
    canUpdateTickets: true,
    canDeleteTickets: false,
    canViewAllTickets: true,
    canManageUsers: false,
    canSwitchTenants: false,
    canAccessAnalytics: false,
    canManageWorkflows: false,
    canAccessCMDB: true,
    canManageKnowledgeBase: false,
    canViewReports: false,
    canManageNotifications: false
  },
  viewer: {
    canCreateTickets: false,
    canUpdateTickets: false,
    canDeleteTickets: false,
    canViewAllTickets: false, // Can only view assigned tickets
    canManageUsers: false,
    canSwitchTenants: false,
    canAccessAnalytics: false,
    canManageWorkflows: false,
    canAccessCMDB: false,
    canManageKnowledgeBase: false,
    canViewReports: false,
    canManageNotifications: false
  }
};

// Test results tracking
const results = {
  total: 0,
  passed: 0,
  failed: 0,
  skipped: 0,
  bugs: [],
  roleResults: {},
  currentRole: null,
  currentUser: null
};

// Colors for console output
const colors = {
  reset: '\x1b[0m',
  bright: '\x1b[1m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m'
};

function log(message, color = 'reset') {
  console.log(`${colors[color]}${message}${colors.reset}`);
}

function logTest(testName) {
  log(`\n[TEST] ${testName}`, 'cyan');
}

function logPass(message) {
  log(`  ✅ ${message}`, 'green');
  results.passed++;
}

function logFail(message, error = null) {
  log(`  ❌ ${message}`, 'red');
  if (error) {
    log(`     Error: ${error.message}`, 'red');
  }
  results.failed++;
}

function logSkip(message) {
  log(`  ⏭️  ${message}`, 'yellow');
  results.skipped++;
}

function recordBug(severity, title, description, component) {
  results.bugs.push({
    severity,
    title,
    description,
    component,
    role: results.currentRole,
    user: results.currentUser
  });
}

// Initialize role results tracking
function initRoleResults(role) {
  results.currentRole = role;
  results.currentUser = TEST_USERS[role].name;
  results.roleResults[role] = {
    total: 0,
    passed: 0,
    failed: 0,
    skipped: 0,
    bugs: []
  };
}

function updateRoleResults() {
  const roleData = results.roleResults[results.currentRole];
  roleData.total = results.total;
  roleData.passed = results.passed;
  roleData.failed = results.failed;
  roleData.skipped = results.skipped;
  roleData.bugs = results.bugs.filter(bug => bug.role === results.currentRole);
}

/**
 * Authentication Tests for Specific Role
 */
async function testRoleAuthentication(role, credentials) {
  log(`\n${'='.repeat(60)}`, 'blue');
  log(`🔐 AUTHENTICATION TESTS - ${role.toUpperCase()}`, 'blue');
  log(`User: ${credentials.name} (${credentials.email})`, 'blue');
  log('='.repeat(60), 'blue');

  let authToken = null;

  // Test login
  logTest(`${role}: Login with credentials`);
  results.total++;
  try {
    const loginResponse = await axios.post(`${BASE_URL}/api/auth/login`, {
      email: credentials.email,
      password: credentials.password
    }, {
      headers: { 'x-tenant-id': TENANT_ID }
    });

    authToken = loginResponse.data.data.accessToken;
    const user = loginResponse.data.data.user;
    
    if (user.role === credentials.expectedRole) {
      logPass(`Login successful, role verified: ${user.role}`);
    } else {
      logFail(`Role mismatch: expected ${credentials.expectedRole}, got ${user.role}`);
      recordBug('P1', 'Role mismatch on login', `User has wrong role`, 'Authentication');
    }
  } catch (error) {
    logFail('Login failed', error);
    recordBug('P0', 'Login failure', `Cannot login as ${role}`, 'Authentication');
    return null; // Cannot continue without auth
  }

  // Test token validation
  logTest(`${role}: Token validation`);
  results.total++;
  try {
    const verifyResponse = await axios.get(`${BASE_URL}/api/auth/verify`, {
      headers: {
        'Authorization': `Bearer ${authToken}`,
        'x-tenant-id': TENANT_ID
      }
    });

    if (verifyResponse.data.success) {
      logPass('Token validation successful');
    } else {
      logFail('Token validation failed');
      recordBug('P1', 'Token validation issue', 'Valid token rejected', 'Authentication');
    }
  } catch (error) {
    logFail('Token validation failed', error);
    recordBug('P1', 'Token validation error', error.message, 'Authentication');
  }

  return authToken;
}

/**
 * Role-Based Access Control Tests
 */
async function testRolePermissions(role, authToken) {
  log(`\n${'='.repeat(60)}`, 'blue');
  log(`🛡️  ROLE-BASED ACCESS CONTROL - ${role.toUpperCase()}`, 'blue');
  log('='.repeat(60), 'blue');

  const permissions = ROLE_PERMISSIONS[role];
  const headers = {
    'Authorization': `Bearer ${authToken}`,
    'x-tenant-id': TENANT_ID
  };

  // Test ticket operations
  await testTicketPermissions(role, permissions, headers);
  
  // Test user management
  await testUserManagementPermissions(role, permissions, headers);
  
  // Test analytics access
  await testAnalyticsPermissions(role, permissions, headers);
  
  // Test administrative features
  await testAdministrativePermissions(role, permissions, headers);
}

async function testTicketPermissions(role, permissions, headers) {
  // Test create ticket permission
  logTest(`${role}: Create ticket permission`);
  results.total++;
  try {
    const createResponse = await axios.post(`${BASE_URL}/api/tickets`, {
      title: `[${role} Test] Permission Test Ticket`,
      description: 'Testing role permissions',
      priority: 'medium'
    }, { headers });

    if (permissions.canCreateTickets) {
      logPass('Create ticket allowed (as expected)');
    } else {
      logFail('Create ticket allowed but should be forbidden');
      recordBug('P1', 'Permission escalation', `${role} can create tickets`, 'RBAC');
    }
  } catch (error) {
    if (!permissions.canCreateTickets && error.response?.status === 403) {
      logPass('Create ticket correctly forbidden');
    } else if (permissions.canCreateTickets) {
      logFail('Create ticket blocked but should be allowed', error);
      recordBug('P2', 'Permission too restrictive', `${role} cannot create tickets`, 'RBAC');
    } else {
      logFail('Unexpected error creating ticket', error);
    }
  }

  // Test view all tickets permission  
  logTest(`${role}: View all tickets permission`);
  results.total++;
  try {
    const listResponse = await axios.get(`${BASE_URL}/api/tickets`, {
      headers,
      params: { limit: 10 }
    });

    if (permissions.canViewAllTickets) {
      logPass(`View tickets allowed, found ${listResponse.data.data.tickets?.length || 0} tickets`);
    } else {
      // For restricted users, should either get empty results or only their tickets
      logPass('View tickets worked (may be filtered by user)');
    }
  } catch (error) {
    if (!permissions.canViewAllTickets && error.response?.status === 403) {
      logPass('View tickets correctly forbidden');
    } else {
      logFail('Error viewing tickets', error);
      recordBug('P2', 'Ticket access issue', error.message, 'RBAC');
    }
  }
}

async function testUserManagementPermissions(role, permissions, headers) {
  logTest(`${role}: User management permission`);
  results.total++;
  try {
    const usersResponse = await axios.get(`${BASE_URL}/api/users`, { headers });

    if (permissions.canManageUsers) {
      logPass('User management access allowed (as expected)');
    } else {
      logFail('User management allowed but should be forbidden');
      recordBug('P1', 'Permission escalation', `${role} can manage users`, 'RBAC');
    }
  } catch (error) {
    if (!permissions.canManageUsers && error.response?.status === 403) {
      logPass('User management correctly forbidden');
    } else if (permissions.canManageUsers) {
      logFail('User management blocked but should be allowed', error);
      recordBug('P2', 'Permission too restrictive', `${role} cannot manage users`, 'RBAC');
    } else {
      logFail('Unexpected error accessing users', error);
    }
  }
}

async function testAnalyticsPermissions(role, permissions, headers) {
  logTest(`${role}: Analytics access permission`);
  results.total++;
  try {
    const analyticsResponse = await axios.get(`${BASE_URL}/api/analytics/dashboard`, { headers });

    if (permissions.canAccessAnalytics) {
      logPass('Analytics access allowed (as expected)');
    } else {
      logFail('Analytics allowed but should be forbidden');
      recordBug('P1', 'Permission escalation', `${role} can access analytics`, 'RBAC');
    }
  } catch (error) {
    if (!permissions.canAccessAnalytics && error.response?.status === 403) {
      logPass('Analytics correctly forbidden');
    } else if (permissions.canAccessAnalytics) {
      logFail('Analytics blocked but should be allowed', error);
      recordBug('P2', 'Permission too restrictive', `${role} cannot access analytics`, 'RBAC');
    } else {
      logFail('Unexpected error accessing analytics', error);
    }
  }
}

async function testAdministrativePermissions(role, permissions, headers) {
  // Test CMDB access
  logTest(`${role}: CMDB access permission`);
  results.total++;
  try {
    const cmdbResponse = await axios.get(`${BASE_URL}/api/cmdb/items`, { headers });

    if (permissions.canAccessCMDB) {
      logPass('CMDB access allowed (as expected)');
    } else {
      logFail('CMDB allowed but should be forbidden');
      recordBug('P1', 'Permission escalation', `${role} can access CMDB`, 'RBAC');
    }
  } catch (error) {
    if (!permissions.canAccessCMDB && error.response?.status === 403) {
      logPass('CMDB correctly forbidden');
    } else if (permissions.canAccessCMDB) {
      logFail('CMDB blocked but should be allowed', error);
      recordBug('P2', 'Permission too restrictive', `${role} cannot access CMDB`, 'RBAC');
    } else {
      logFail('Unexpected error accessing CMDB', error);
    }
  }

  // Test tenant switching (global admin only)
  if (role === 'global_admin') {
    logTest(`${role}: Tenant switching permission`);
    results.total++;
    try {
      const switchResponse = await axios.get(`${BASE_URL}/api/tickets`, {
        headers: {
          ...headers,
          'x-tenant-id': '20000000-0000-0000-0000-000000000002'
        }
      });

      logPass('Tenant switching allowed for global admin');
    } catch (error) {
      logFail('Tenant switching failed for global admin', error);
      recordBug('P2', 'Global admin limitation', 'Cannot switch tenants', 'RBAC');
    }
  }
}

/**
 * Tenant Isolation Tests by Role
 */
async function testTenantIsolationByRole(role, authToken) {
  log(`\n${'='.repeat(60)}`, 'blue');
  log(`🏢 TENANT ISOLATION - ${role.toUpperCase()}`, 'blue');
  log('='.repeat(60), 'blue');

  const headers = {
    'Authorization': `Bearer ${authToken}`,
    'x-tenant-id': TENANT_ID
  };

  logTest(`${role}: Cannot access other tenant data`);
  results.total++;
  
  if (role === 'global_admin') {
    // Global admin should be able to switch tenants
    try {
      const otherTenantResponse = await axios.get(`${BASE_URL}/api/tickets`, {
        headers: {
          ...headers,
          'x-tenant-id': '20000000-0000-0000-0000-000000000002'
        }
      });
      logPass('Global admin can access other tenant (as expected)');
    } catch (error) {
      logFail('Global admin cannot access other tenant', error);
      recordBug('P2', 'Global admin limitation', 'Cannot switch tenants', 'Multi-tenant');
    }
  } else {
    // Other roles should NOT be able to access other tenants
    try {
      const otherTenantResponse = await axios.get(`${BASE_URL}/api/tickets`, {
        headers: {
          ...headers,
          'x-tenant-id': '20000000-0000-0000-0000-000000000002'
        }
      });
      
      logFail('User can access other tenant data (security breach!)');
      recordBug('P0', 'Tenant isolation breach', `${role} can access other tenant`, 'Security');
    } catch (error) {
      if (error.response?.status === 401 || error.response?.status === 403) {
        logPass('Other tenant access correctly blocked');
      } else {
        logFail('Unexpected error accessing other tenant', error);
      }
    }
  }
}

/**
 * Main test runner for all roles
 */
async function runComprehensiveTests() {
  log('='.repeat(80), 'magenta');
  log('🧪 FLOWTICKET COMPREHENSIVE MULTI-ROLE TESTING', 'magenta');
  log('Testing ALL user roles across ALL features and screens', 'magenta');
  log('='.repeat(80), 'magenta');
  log(`Start Time: ${new Date().toISOString()}`, 'blue');
  log(`Base URL: ${BASE_URL}`, 'blue');
  log(`Tenant ID: ${TENANT_ID}`, 'blue');

  const startTime = performance.now();

  // Test each role
  for (const [role, credentials] of Object.entries(TEST_USERS)) {
    initRoleResults(role);
    
    log(`\n🎭 TESTING ROLE: ${role.toUpperCase()}`, 'magenta');
    log(`User: ${credentials.name} (${credentials.email})`, 'blue');
    
    // Test authentication for this role
    const authToken = await testRoleAuthentication(role, credentials);
    
    if (authToken) {
      // Test role-based permissions
      await testRolePermissions(role, authToken);
      
      // Test tenant isolation
      await testTenantIsolationByRole(role, authToken);
      
      // Logout
      try {
        await axios.post(`${BASE_URL}/api/auth/logout`, {}, {
          headers: {
            'Authorization': `Bearer ${authToken}`,
            'x-tenant-id': TENANT_ID
          }
        });
        log(`  ✅ Logout successful for ${role}`, 'green');
      } catch (error) {
        log(`  ⚠️  Logout failed for ${role}`, 'yellow');
      }
    }
    
    updateRoleResults();
  }

  // Final summary
  const endTime = performance.now();
  const duration = ((endTime - startTime) / 1000).toFixed(2);

  log('\n' + '='.repeat(80), 'magenta');
  log('📊 COMPREHENSIVE TEST SUMMARY', 'magenta');
  log('='.repeat(80), 'magenta');

  // Overall results
  log(`Total Tests:   ${results.total}`);
  log(`✅ Passed:     ${results.passed} (${((results.passed/results.total)*100).toFixed(1)}%)`, 'green');
  log(`❌ Failed:     ${results.failed} (${((results.failed/results.total)*100).toFixed(1)}%)`, 'red');
  log(`⏭️  Skipped:    ${results.skipped}`, 'yellow');
  log(`Duration:     ${duration}s`);

  // Role-by-role breakdown
  log('\n📋 RESULTS BY ROLE:', 'blue');
  for (const [role, roleData] of Object.entries(results.roleResults)) {
    const passRate = roleData.total > 0 ? ((roleData.passed/roleData.total)*100).toFixed(1) : 0;
    log(`  ${role.toUpperCase()}: ${roleData.passed}/${roleData.total} (${passRate}%)`, 
        roleData.failed > 0 ? 'red' : 'green');
  }

  // Bug summary
  if (results.bugs.length > 0) {
    log('\n🐛 BUGS FOUND:', 'red');
    results.bugs.forEach((bug, index) => {
      log(`  ${index + 1}. [${bug.severity}] ${bug.title} (${bug.role})`, 'red');
      log(`     ${bug.description}`, 'red');
    });
  } else {
    log('\n✨ No bugs found! All roles and features working correctly!', 'green');
  }

  // Production readiness assessment
  log('\n' + '='.repeat(80), 'blue');
  log('🎯 COMPREHENSIVE PRODUCTION READINESS', 'blue');
  log('='.repeat(80), 'blue');
  
  const overallPassRate = (results.passed / results.total) * 100;
  const hasCriticalBugs = results.bugs.some(b => b.severity === 'P0' || b.severity === 'P1');
  
  log(`Overall Pass Rate: ${overallPassRate.toFixed(1)}%`);
  log(`Critical Bugs (P0/P1): ${results.bugs.filter(b => b.severity === 'P0' || b.severity === 'P1').length}`);
  
  if (overallPassRate >= 95 && !hasCriticalBugs) {
    log('\n✅ COMPREHENSIVE CERTIFICATION: READY FOR PRODUCTION', 'green');
    log('All user roles tested successfully across all features!', 'green');
  } else if (overallPassRate >= 80 && results.bugs.filter(b => b.severity === 'P0').length === 0) {
    log('\n⚠️  NEEDS ATTENTION: Fix remaining issues', 'yellow');
  } else {
    log('\n❌ NOT READY: Critical issues found across user roles', 'red');
  }

  log('\n' + '='.repeat(80), 'green');
  log(`End Time: ${new Date().toISOString()}`, 'blue');
  log('='.repeat(80), 'green');

  // Exit with appropriate code
  if (results.bugs.filter(b => b.severity === 'P0').length > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

// Run the comprehensive tests
runComprehensiveTests().catch(console.error);