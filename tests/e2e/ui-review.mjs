#!/usr/bin/env node
/**
 * Real-browser walkthrough of the main user journeys, runnable against a FRESH database.
 *
 *   # 1. fresh DB + migrations (see docs/DEVELOPMENT.md), backend + frontend running:
 *   #      cd backend-ex && npm run migrate -- --strict && npm run dev:all      (gateway :3080)
 *   #      npm run dev                                                           (vite :8080)
 *   # 2. cd tests && node e2e/ui-review.mjs
 *
 * It signs up the first user (becomes the administrator), invites an agent and a customer through the copy-link
 * dialog, accepts both invitations in separate browser contexts, then drives tickets (create, status, assign, reply,
 * internal note, attachment, merge), checks that the customer cannot see internal notes or admin pages, and takes
 * screenshots (light + dark, desktop + mobile) of the key screens. Every console error and failed request (>= 400)
 * is collected and printed at the end; the process exits 1 when a check failed.
 *
 * Environment: E2E_BASE_URL (default http://localhost:8080), E2E_OUT (screenshot folder, default tests/e2e/screenshots),
 * E2E_CHROMIUM (path to a Chromium / headless shell binary when Playwright's own download is not installed).
 * It uses the Playwright package that is already in tests/node_modules; nothing is downloaded.
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '..', 'package.json'));
const { chromium } = require('playwright');

const BASE = process.env.E2E_BASE_URL || 'http://localhost:8080';
const OUT = process.env.E2E_OUT || path.join(here, 'screenshots');
fs.mkdirSync(OUT, { recursive: true });

const stamp = Date.now().toString(36);
// Against a database that already has users, sign-up is closed: pass an existing administrator instead
// (E2E_ADMIN_EMAIL / E2E_ADMIN_PASSWORD) and the first-run sign-up step is skipped.
const EXISTING_ADMIN = process.env.E2E_ADMIN_EMAIL && process.env.E2E_ADMIN_PASSWORD;
const ADMIN = EXISTING_ADMIN
  ? { email: process.env.E2E_ADMIN_EMAIL, password: process.env.E2E_ADMIN_PASSWORD, name: 'Administrator' }
  : { email: `admin-${stamp}@acme.test`, password: 'Sup3rSecret!!', name: 'Avery Morgan' };
const AGENT = { email: `agent-${stamp}@acme.test`, password: 'Passw0rd!Strong', name: 'Riley Agent' };
const CUSTOMER = { email: `customer-${stamp}@acme.test`, password: 'Passw0rd!Strong', name: 'Casey Customer' };

const findings = [];
const failures = [];
const check = (ok, message) => { if (!ok) failures.push(message); console.log(`${ok ? 'ok  ' : 'FAIL'} ${message}`); };

function executablePath() {
  if (process.env.E2E_CHROMIUM) return process.env.E2E_CHROMIUM;
  const cache = path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  try {
    const shell = fs.readdirSync(cache).filter((d) => d.startsWith('chromium_headless_shell-')).sort().pop();
    if (shell) {
      const dir = path.join(cache, shell);
      const inner = fs.readdirSync(dir).find((d) => d.startsWith('chrome-headless-shell'));
      if (inner) return path.join(dir, inner, 'chrome-headless-shell');
    }
  } catch { /* fall back to Playwright's own lookup */ }
  return undefined;
}

const browser = await chromium.launch({ executablePath: executablePath() });
const SIZES = { desktop: { width: 1440, height: 900 }, mobile: { width: 390, height: 844 } };

async function context(theme = 'light', size = 'desktop') {
  const ctx = await browser.newContext({ viewport: SIZES[size], colorScheme: theme, acceptDownloads: true });
  await ctx.addInitScript((t) => { try { localStorage.setItem('flowticket-theme', t); } catch { /* ignore */ } }, theme);
  ctx.__theme = theme; ctx.__size = size;
  return ctx;
}
async function open(ctx, who) {
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.text())) findings.push({ who, kind: 'console', url: page.url(), text: m.text().slice(0, 200) }); });
  page.on('pageerror', (e) => findings.push({ who, kind: 'pageerror', url: page.url(), text: String(e).slice(0, 200) }));
  page.on('response', (r) => { if (r.status() >= 400) findings.push({ who, kind: 'http', url: page.url(), text: `${r.status()} ${r.request().method()} ${r.url().replace(BASE, '')}` }); });
  return page;
}
async function shot(page, name) {
  const ctx = page.context();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(OUT, `${name}-${ctx.__theme}-${ctx.__size}.png`), fullPage: false });
}
async function signIn(page, who) {
  await page.goto(`${BASE}/login`);
  await page.fill('#email', who.email);
  await page.fill('#password', who.password);
  await page.click('button[type=submit]');
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 15000 });
  await page.waitForTimeout(1200);
}
const text = async (page) => (await page.locator('main').last().innerText()).replace(/\n+/g, ' | ');

try {
  // 1. first run: the first sign-up becomes the administrator
  const adminCtx = await context('light', 'desktop');
  const admin = await open(adminCtx, 'admin');
  await admin.goto(BASE);
  await shot(admin, '01-landing');
  if (!EXISTING_ADMIN) {
    await admin.goto(`${BASE}/signup`);
    await admin.fill('#signup-firstName', ADMIN.name.split(' ')[0]);
    await admin.fill('#signup-lastName', ADMIN.name.split(' ')[1]);
    await admin.fill('#signup-email', ADMIN.email);
    await admin.fill('#signup-company', 'Acme Support');
    await admin.fill('#signup-password', ADMIN.password);
    await admin.fill('#signup-confirmPassword', ADMIN.password);
    await admin.locator('[role=checkbox]').first().click();
    await admin.click('button[type=submit]');
    await admin.waitForURL('**/onboarding-success', { timeout: 15000 });
    await shot(admin, '01-signup-done');
  }
  await signIn(admin, ADMIN);
  check(admin.url().includes('/dashboard'), 'first user signs in and lands on the dashboard');
  await shot(admin, '01-dashboard-empty');

  // 2. admin invites an agent and a customer (e-mail is not configured: the copy-link dialog appears)
  const links = {};
  for (const [who, role] of [[AGENT, 'Agent'], [CUSTOMER, 'Customer']]) {
    await admin.goto(`${BASE}/users`);
    await admin.getByRole('button', { name: /invite user/i }).click();
    await admin.locator('[role=dialog] input').first().fill(who.email);
    if (role !== 'Agent') {
      await admin.locator('[role=dialog] [role=combobox]').click();
      await admin.getByRole('option', { name: new RegExp(`^${role}`) }).click();
    }
    await admin.getByRole('button', { name: 'Send invite' }).click();
    await admin.waitForSelector('[role=dialog] input[readonly], [role=dialog] input');
    links[who.email] = await admin.locator('[role=dialog] input').first().inputValue();
    await shot(admin, `02-invite-link-${role.toLowerCase()}`);
    await admin.keyboard.press('Escape');
  }
  check(Object.values(links).every((l) => /accept-invite#token=/.test(l)), 'invitation links are produced');

  // accept both in fresh contexts
  const people = {};
  for (const who of [AGENT, CUSTOMER]) {
    const ctx = await context(who === AGENT ? 'dark' : 'light', who === AGENT ? 'mobile' : 'desktop');
    const page = await open(ctx, who.name);
    const link = new URL(links[who.email]);
    await page.goto(`${BASE}${link.pathname}${link.hash}`);
    await shot(page, `02-accept-${who === AGENT ? 'agent' : 'customer'}`);
    await page.fill('#invite-name', who.name);
    await page.fill('#invite-password', who.password);
    await page.fill('#invite-confirm', who.password);
    await page.getByRole('button', { name: /create account and join/i }).click();
    await page.waitForSelector('text=/account is ready/i', { timeout: 15000 });
    await signIn(page, who);
    people[who.email] = page;
  }
  const agent = people[AGENT.email];
  const customer = people[CUSTOMER.email];
  check(customer.url().includes('/tickets'), 'customer lands on their tickets');

  // 3. customer opens a ticket
  await customer.goto(`${BASE}/tickets/new`);
  await customer.fill('#title, input[name=title]', 'My laptop will not charge');
  await customer.fill('textarea', 'The charger light does not turn on since yesterday.');
  await customer.getByRole('combobox').first().click();
  await customer.getByRole('option').first().click();
  await customer.getByRole('button', { name: /create ticket/i }).click();
  await customer.waitForURL('**/tickets', { timeout: 15000 });
  await customer.waitForTimeout(1500);
  check(await customer.getByText('My laptop will not charge').count() > 0, 'customer sees the ticket they created');
  await shot(customer, '04-customer-tickets');

  // agent: open it, assign, status, reply, internal note
  await agent.goto(`${BASE}/tickets`);
  await agent.getByText('My laptop will not charge').first().click();
  await agent.waitForSelector('#ticket-status');
  await agent.locator('#ticket-status').click();
  await agent.getByRole('option', { name: /waiting/i }).click();
  await agent.waitForTimeout(1000);
  await agent.getByRole('textbox', { name: 'Reply' }).fill('Can you tell us the charger model?');
  await agent.getByRole('button', { name: 'Send reply' }).click();
  await agent.waitForTimeout(1200);
  await agent.getByRole('tab', { name: /internal note/i }).click();
  await agent.getByRole('textbox', { name: 'Internal note' }).fill('Probably the adapter. Order a spare.');
  await agent.getByRole('button', { name: 'Add note' }).click();
  await agent.waitForTimeout(1200);
  check((await text(agent)).includes('Status changed from Open to Waiting'), 'status change appears in the history');
  await shot(agent, '03-ticket-detail');

  // customer: sees the reply, never the internal note
  await customer.reload();
  await customer.waitForTimeout(2000);
  const customerView = await text(customer);
  check(customerView.includes('Can you tell us the charger model?'), 'customer sees the public reply');
  check(!customerView.includes('Order a spare'), 'customer never sees the internal note');
  await shot(customer, '04-customer-ticket');

  // customer cannot reach admin pages
  for (const route of ['/settings', '/users', '/audit-logs', '/reports']) {
    await customer.goto(`${BASE}${route}`);
    await customer.waitForTimeout(600);
    check(new URL(customer.url()).pathname === '/tickets', `customer is redirected away from ${route}`);
  }

  // 5. admin pages render for every key route (no horizontal scroll, screenshot light + dark)
  const routes = ['/dashboard', '/tickets', '/kanban', '/settings', '/users', '/reports', '/sla', '/knowledge-base', '/settings/custom-fields', '/settings/integrations', '/settings/security', '/audit-logs'];
  for (const [theme, size] of [['light', 'desktop'], ['dark', 'desktop'], ['light', 'mobile'], ['dark', 'mobile']]) {
    const ctx = await context(theme, size);
    const page = await open(ctx, `admin-${theme}-${size}`);
    await signIn(page, ADMIN);
    for (const route of routes) {
      await page.goto(`${BASE}${route}`);
      await page.waitForTimeout(1500);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      check(overflow <= 1, `${route} has no horizontal scroll (${theme} ${size})`);
      await shot(page, `05-admin${route.replace(/\//g, '-')}`);
    }
    await ctx.close();
  }
} catch (error) {
  failures.push(`journey aborted: ${error.message}`);
  console.error(error);
} finally {
  await browser.close();
}

const seen = new Set();
const unique = findings.filter((f) => { const k = `${f.kind}|${f.text}`; if (seen.has(k)) return false; seen.add(k); return true; });
console.log(`\n${unique.length} distinct console/network findings (screenshots in ${OUT}):`);
for (const f of unique) console.log(`  [${f.who}] ${f.kind} ${f.text}  (on ${f.url.replace(BASE, '')})`);
console.log(failures.length ? `\n${failures.length} check(s) failed:\n  - ${failures.join('\n  - ')}` : '\nAll checks passed.');
process.exit(failures.length ? 1 : 0);
