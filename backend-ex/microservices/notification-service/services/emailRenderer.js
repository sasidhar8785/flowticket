/**
 * Renders the transactional e-mails in templates/email/*.hbs: one layout (base.hbs), small partials
 * (files starting with "_", e.g. _button.hbs -> {{> button}}) and one body template per message.
 *
 * Uses its own Handlebars environment (no global helpers, auto-escaping on) so a template can never call into
 * unrelated code, and user supplied text (ticket titles, comments, names) is always HTML-escaped.
 * Every template receives plain, ready-to-print strings; there is no formatting logic in the templates.
 */
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Handlebars from 'handlebars';

const TEMPLATE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '../templates/email');

let cache = null;

function load() {
  if (cache) return cache;
  const hbs = Handlebars.create();
  const base = readFileSync(path.join(TEMPLATE_DIR, 'base.hbs'), 'utf8');
  const templates = new Map();

  for (const file of readdirSync(TEMPLATE_DIR)) {
    if (!file.endsWith('.hbs') || file === 'base.hbs') continue;
    const source = readFileSync(path.join(TEMPLATE_DIR, file), 'utf8');
    const name = file.slice(0, -4);
    if (name.startsWith('_')) {
      const partial = name.slice(1).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      hbs.registerPartial(partial, source);
    } else {
      templates.set(name, source);
    }
  }
  const compiled = new Map();
  for (const [name, source] of templates) {
    compiled.set(name, hbs.compile(base.replace('{{> body}}', () => source)));
  }
  cache = compiled;
  return cache;
}

export function listEmailTemplates() {
  return Array.from(load().keys());
}

/** @returns {string} the full HTML document */
export function renderEmailHtml(templateName, context) {
  const template = load().get(templateName);
  if (!template) throw new Error(`Unknown email template: ${templateName}`);
  return template(context);
}

/** Drop the compiled cache (tests / template edits). */
export function resetEmailRendererCache() {
  cache = null;
}
