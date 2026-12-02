import { test, expect } from '@playwright/test';

test.describe('Full User Journey - Ticket Lifecycle', () => {
  test.beforeEach(async ({ page }) => {
    // Navigate to the application
    await page.goto('/');
    
    // Wait for the app to load
    await page.waitForLoadState('networkidle');
  });

  test('Complete ticket lifecycle from creation to resolution', async ({ page }) => {
    // Step 1: Login (using mock authentication)
    await expect(page.locator('[data-testid="app-header"]')).toBeVisible();
    
    // Step 2: Navigate to tickets page
    await page.click('[data-testid="nav-tickets"]');
    await expect(page.locator('[data-testid="tickets-page"]')).toBeVisible();
    
    // Step 3: Create a new ticket
    await page.click('[data-testid="create-ticket-button"]');
    await expect(page.locator('[data-testid="ticket-form"]')).toBeVisible();
    
    const ticketTitle = `E2E Test Ticket ${Date.now()}`;
    const ticketDescription = 'This is an automated test ticket created by E2E tests';
    
    await page.fill('[data-testid="ticket-title"]', ticketTitle);
    await page.fill('[data-testid="ticket-description"]', ticketDescription);
    await page.selectOption('[data-testid="ticket-priority"]', 'high');
    await page.selectOption('[data-testid="ticket-category"]', 'technical');
    
    await page.click('[data-testid="submit-ticket"]');
    
    // Step 4: Verify ticket was created
    await expect(page.locator('[data-testid="success-message"]')).toBeVisible();
    await expect(page.locator(`text=${ticketTitle}`)).toBeVisible();
    
    // Step 5: Open the created ticket
    await page.click(`[data-testid="ticket-row"]:has-text("${ticketTitle}")`);
    await expect(page.locator('[data-testid="ticket-details"]')).toBeVisible();
    
    // Step 6: Add a comment
    const commentText = 'Adding a test comment via E2E automation';
    await page.fill('[data-testid="comment-input"]', commentText);
    await page.click('[data-testid="add-comment-button"]');
    
    await expect(page.locator(`text=${commentText}`)).toBeVisible();
    
    // Step 7: Change ticket status
    await page.click('[data-testid="status-dropdown"]');
    await page.click('[data-testid="status-in-progress"]');
    
    await expect(page.locator('[data-testid="ticket-status"]')).toContainText('In Progress');
    
    // Step 8: Assign ticket
    await page.click('[data-testid="assignee-dropdown"]');
    await page.click('[data-testid="assignee-option"]:first-child');
    
    // Step 9: Add file attachment
    const fileInput = page.locator('[data-testid="file-upload"]');
    await fileInput.setInputFiles({
      name: 'test-file.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('This is a test file for E2E testing')
    });
    
    await expect(page.locator('[data-testid="attachment-list"]')).toContainText('test-file.txt');
    
    // Step 10: Update priority
    await page.click('[data-testid="priority-dropdown"]');
    await page.click('[data-testid="priority-urgent"]');
    
    await expect(page.locator('[data-testid="ticket-priority"]')).toContainText('Urgent');
    
    // Step 11: Resolve ticket
    await page.click('[data-testid="status-dropdown"]');
    await page.click('[data-testid="status-resolved"]');
    
    const resolutionNote = 'Ticket resolved via E2E test automation';
    await page.fill('[data-testid="resolution-note"]', resolutionNote);
    await page.click('[data-testid="confirm-resolution"]');
    
    await expect(page.locator('[data-testid="ticket-status"]')).toContainText('Resolved');
    
    // Step 12: Verify in tickets list
    await page.click('[data-testid="nav-tickets"]');
    await expect(page.locator(`[data-testid="ticket-row"]:has-text("${ticketTitle}") [data-testid="ticket-status"]`))
      .toContainText('Resolved');
    
    // Step 13: Test search functionality
    await page.fill('[data-testid="search-input"]', ticketTitle);
    await page.press('[data-testid="search-input"]', 'Enter');
    
    await expect(page.locator(`text=${ticketTitle}`)).toBeVisible();
    
    // Step 14: Test filters
    await page.click('[data-testid="filter-status"]');
    await page.click('[data-testid="filter-resolved"]');
    
    await expect(page.locator(`text=${ticketTitle}`)).toBeVisible();
    
    // Step 15: Close ticket
    await page.click(`[data-testid="ticket-row"]:has-text("${ticketTitle}")`);
    await page.click('[data-testid="status-dropdown"]');
    await page.click('[data-testid="status-closed"]');
    
    await expect(page.locator('[data-testid="ticket-status"]')).toContainText('Closed');
  });

  test('Workflow automation triggers correctly', async ({ page }) => {
    // Navigate to workflows
    await page.click('[data-testid="nav-workflows"]');
    await expect(page.locator('[data-testid="workflows-page"]')).toBeVisible();
    
    // Create a test workflow
    await page.click('[data-testid="create-workflow-button"]');
    
    const workflowName = `E2E Test Workflow ${Date.now()}`;
    await page.fill('[data-testid="workflow-name"]', workflowName);
    
    // Set trigger: When ticket is created
    await page.selectOption('[data-testid="trigger-type"]', 'ticket_created');
    
    // Set condition: Priority is high
    await page.click('[data-testid="add-condition"]');
    await page.selectOption('[data-testid="condition-field"]', 'priority');
    await page.selectOption('[data-testid="condition-operator"]', 'equals');
    await page.fill('[data-testid="condition-value"]', 'high');
    
    // Set action: Auto-assign to admin
    await page.click('[data-testid="add-action"]');
    await page.selectOption('[data-testid="action-type"]', 'assign_ticket');
    await page.selectOption('[data-testid="action-assignee"]', 'admin');
    
    await page.click('[data-testid="save-workflow"]');
    await expect(page.locator('[data-testid="success-message"]')).toBeVisible();
    
    // Test the workflow by creating a high priority ticket
    await page.click('[data-testid="nav-tickets"]');
    await page.click('[data-testid="create-ticket-button"]');
    
    const testTicketTitle = `Workflow Test Ticket ${Date.now()}`;
    await page.fill('[data-testid="ticket-title"]', testTicketTitle);
    await page.fill('[data-testid="ticket-description"]', 'Testing workflow automation');
    await page.selectOption('[data-testid="ticket-priority"]', 'high');
    
    await page.click('[data-testid="submit-ticket"]');
    
    // Verify workflow executed
    await page.click(`[data-testid="ticket-row"]:has-text("${testTicketTitle}")`);
    
    // Should be auto-assigned to admin
    await expect(page.locator('[data-testid="ticket-assignee"]')).toContainText('admin');
  });

  test('Knowledge base search and article creation', async ({ page }) => {
    // Navigate to knowledge base
    await page.click('[data-testid="nav-knowledge-base"]');
    await expect(page.locator('[data-testid="knowledge-base-page"]')).toBeVisible();
    
    // Create new article
    await page.click('[data-testid="create-article-button"]');
    
    const articleTitle = `E2E Test Article ${Date.now()}`;
    const articleContent = 'This is a comprehensive test article with detailed instructions for resolving common issues.';
    
    await page.fill('[data-testid="article-title"]', articleTitle);
    await page.fill('[data-testid="article-content"]', articleContent);
    await page.selectOption('[data-testid="article-category"]', 'troubleshooting');
    await page.fill('[data-testid="article-tags"]', 'test, automation, e2e');
    
    await page.click('[data-testid="save-article"]');
    await expect(page.locator('[data-testid="success-message"]')).toBeVisible();
    
    // Test search functionality
    await page.fill('[data-testid="knowledge-search"]', 'comprehensive test');
    await page.press('[data-testid="knowledge-search"]', 'Enter');
    
    await expect(page.locator(`text=${articleTitle}`)).toBeVisible();
    
    // Test article view
    await page.click(`[data-testid="article-link"]:has-text("${articleTitle}")`);
    await expect(page.locator('[data-testid="article-details"]')).toBeVisible();
    await expect(page.locator('[data-testid="article-content"]')).toContainText(articleContent);
  });

  test('Multi-tenant data isolation', async ({ page }) => {
    // This test should verify that users can only see data from their tenant
    
    // Check current tenant context
    await expect(page.locator('[data-testid="tenant-indicator"]')).toBeVisible();
    
    // Navigate to tickets and verify data isolation
    await page.click('[data-testid="nav-tickets"]');
    
    // Count initial tickets
    const initialTicketsCount = await page.locator('[data-testid="ticket-row"]').count();
    
    // Create tenant-specific ticket
    await page.click('[data-testid="create-ticket-button"]');
    
    const tenantTicketTitle = `Tenant Isolation Test ${Date.now()}`;
    await page.fill('[data-testid="ticket-title"]', tenantTicketTitle);
    await page.fill('[data-testid="ticket-description"]', 'Testing multi-tenant isolation');
    
    await page.click('[data-testid="submit-ticket"]');
    
    // Verify ticket appears in current tenant
    await expect(page.locator(`text=${tenantTicketTitle}`)).toBeVisible();
    
    // Verify count increased by 1
    const updatedTicketsCount = await page.locator('[data-testid="ticket-row"]').count();
    expect(updatedTicketsCount).toBe(initialTicketsCount + 1);
  });

  test('Real-time notifications via WebSocket', async ({ page }) => {
    // Navigate to dashboard
    await page.click('[data-testid="nav-dashboard"]');
    await expect(page.locator('[data-testid="dashboard-page"]')).toBeVisible();
    
    // Open notifications panel
    await page.click('[data-testid="notifications-button"]');
    await expect(page.locator('[data-testid="notifications-panel"]')).toBeVisible();
    
    const initialNotificationsCount = await page.locator('[data-testid="notification-item"]').count();
    
    // Create a new ticket in another tab to trigger notification
    const newPage = await page.context().newPage();
    await newPage.goto('/');
    await newPage.click('[data-testid="nav-tickets"]');
    await newPage.click('[data-testid="create-ticket-button"]');
    
    const notificationTestTitle = `Real-time Test ${Date.now()}`;
    await newPage.fill('[data-testid="ticket-title"]', notificationTestTitle);
    await newPage.fill('[data-testid="ticket-description"]', 'Testing real-time notifications');
    await newPage.click('[data-testid="submit-ticket"]');
    
    // Switch back to original page and check for notification
    await page.bringToFront();
    
    // Wait for WebSocket notification
    await page.waitForTimeout(2000);
    
    // Check if notification counter updated
    const notificationsBadge = page.locator('[data-testid="notifications-badge"]');
    await expect(notificationsBadge).toBeVisible();
    
    await newPage.close();
  });

  test('Mobile responsive design', async ({ page }) => {
    // Test mobile viewport
    await page.setViewportSize({ width: 390, height: 844 }); // iPhone 12 size
    
    // Verify mobile navigation
    await expect(page.locator('[data-testid="mobile-menu-button"]')).toBeVisible();
    await page.click('[data-testid="mobile-menu-button"]');
    await expect(page.locator('[data-testid="mobile-nav-menu"]')).toBeVisible();
    
    // Test mobile ticket creation
    await page.click('[data-testid="mobile-nav-tickets"]');
    await page.click('[data-testid="mobile-create-ticket"]');
    
    await expect(page.locator('[data-testid="mobile-ticket-form"]')).toBeVisible();
    
    // Test responsive form
    const mobileTicketTitle = `Mobile Test ${Date.now()}`;
    await page.fill('[data-testid="ticket-title"]', mobileTicketTitle);
    await page.fill('[data-testid="ticket-description"]', 'Testing mobile interface');
    
    await page.click('[data-testid="submit-ticket"]');
    await expect(page.locator('[data-testid="success-message"]')).toBeVisible();
    
    // Test mobile search
    await page.fill('[data-testid="mobile-search"]', 'mobile');
    await page.press('[data-testid="mobile-search"]', 'Enter');
    
    await expect(page.locator(`text=${mobileTicketTitle}`)).toBeVisible();
  });
});

test.describe('Advanced Search Functionality', () => {
  test('MeiliSearch integration works correctly', async ({ page }) => {
    await page.goto('/');
    
    // Navigate to advanced search
    await page.click('[data-testid="nav-search"]');
    await expect(page.locator('[data-testid="advanced-search-page"]')).toBeVisible();
    
    // Test basic search
    await page.fill('[data-testid="search-query"]', 'test');
    await page.selectOption('[data-testid="search-entity-type"]', 'tickets');
    await page.click('[data-testid="search-button"]');
    
    // Verify search results
    await expect(page.locator('[data-testid="search-results"]')).toBeVisible();
    
    // Test faceted search
    await page.click('[data-testid="facet-status"]');
    await page.click('[data-testid="facet-value-open"]');
    
    // Verify filtered results
    await expect(page.locator('[data-testid="search-results-count"]')).toBeVisible();
    
    // Test saved searches
    await page.click('[data-testid="save-search-button"]');
    await page.fill('[data-testid="saved-search-name"]', 'E2E Test Search');
    await page.click('[data-testid="confirm-save-search"]');
    
    await expect(page.locator('[data-testid="success-message"]')).toBeVisible();
  });
});

test.describe('Performance and Load Testing', () => {
  test('Application loads within acceptable time', async ({ page }) => {
    const startTime = Date.now();
    
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    
    const loadTime = Date.now() - startTime;
    expect(loadTime).toBeLessThan(3000); // Should load within 3 seconds
    
    // Test Core Web Vitals
    const performanceMetrics = await page.evaluate(() => {
      return new Promise(resolve => {
        new PerformanceObserver(list => {
          const entries = list.getEntries();
          resolve(entries);
        }).observe({ entryTypes: ['paint', 'navigation'] });
      });
    });
    
    console.log('Performance metrics:', performanceMetrics);
  });

  test('Large dataset handling', async ({ page }) => {
    await page.goto('/');
    await page.click('[data-testid="nav-tickets"]');
    
    // Test pagination with large dataset
    await expect(page.locator('[data-testid="pagination"]')).toBeVisible();
    
    // Test virtual scrolling if implemented
    const ticketRows = page.locator('[data-testid="ticket-row"]');
    const initialCount = await ticketRows.count();
    
    // Scroll to load more
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForTimeout(1000);
    
    // Should handle scrolling smoothly
    expect(await page.locator('[data-testid="tickets-container"]').isVisible()).toBe(true);
  });
});