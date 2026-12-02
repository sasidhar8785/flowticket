/**
 * data_validation condition: check ticket / workflow values against simple rules.
 *   cfg.validationRules = [{field, rule, value?}]   (or one rule via cfg.field + cfg.validationRule + cfg.value)
 *   cfg.validationMode  = 'all' (default) | 'any'
 * Pure; throws Error for a misconfigured rule so the node fails instead of silently taking the false branch.
 */

import { compareValues, replacePlaceholders, resolveField } from './workflowUtils.js';

export const VALIDATION_RULES = [
  'required', 'email', 'url', 'phone', 'number', 'integer', 'date', 'uuid',
  'regex', 'min_length', 'max_length', 'min', 'max', 'one_of'
];

const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PHONE_RE = /^\+?[0-9][0-9 ()\-.]{5,19}$/;
const MAX_RULES = 25;

const blank = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);

function checkRule(rule, actual, expected) {
  if (rule === 'required') return !blank(actual);
  if (blank(actual)) return false; // every other rule needs a value
  const text = String(actual).trim();
  switch (rule) {
    case 'email': return EMAIL_RE.test(text);
    case 'url': {
      try { const u = new URL(text); return u.protocol === 'http:' || u.protocol === 'https:'; } catch { return false; }
    }
    case 'phone': return PHONE_RE.test(text);
    case 'number': return text !== '' && Number.isFinite(Number(text));
    case 'integer': return /^-?\d+$/.test(text);
    case 'date': return !Number.isNaN(new Date(text).getTime());
    case 'uuid': return UUID_RE.test(text);
    case 'regex': return compareValues(text, 'matches_regex', expected);
    case 'min_length': return text.length >= Number(expected);
    case 'max_length': return text.length <= Number(expected);
    case 'min': return Number(text) >= Number(expected);
    case 'max': return Number(text) <= Number(expected);
    case 'one_of': return compareValues(text, 'in_list', expected);
    default: throw new Error(`Unknown validation rule "${rule}" (use ${VALIDATION_RULES.join(', ')})`);
  }
}

/** @returns {{met: boolean, results: {field, rule, passed, actual}[]}} */
export function evaluateDataValidation(cfg, context) {
  let rules = cfg.validationRules;
  if (typeof rules === 'string') {
    try { rules = JSON.parse(rules); } catch { throw new Error('Validation rules are not valid JSON'); }
  }
  if (!Array.isArray(rules) || rules.length === 0) {
    if (cfg.field && cfg.validationRule) rules = [{ field: cfg.field, rule: cfg.validationRule, value: cfg.value }];
    else throw new Error('Data validation needs at least one rule (field + rule)');
  }
  if (rules.length > MAX_RULES) throw new Error(`Data validation supports at most ${MAX_RULES} rules`);
  const mode = String(cfg.validationMode || 'all');
  if (!['all', 'any'].includes(mode)) throw new Error(`Unknown validation mode "${mode}" (use all or any)`);

  const results = rules.map((r, i) => {
    if (!r || typeof r !== 'object' || !r.field || !r.rule) throw new Error(`Validation rule #${i + 1} needs a field and a rule`);
    const rule = String(r.rule);
    if (!VALIDATION_RULES.includes(rule)) throw new Error(`Unknown validation rule "${rule}" (use ${VALIDATION_RULES.join(', ')})`);
    const expected = typeof r.value === 'string' ? replacePlaceholders(r.value, context) : r.value;
    if (['regex', 'min_length', 'max_length', 'min', 'max', 'one_of'].includes(rule) && blank(expected)) {
      throw new Error(`Validation rule "${rule}" on ${r.field} needs a value`);
    }
    if (['min_length', 'max_length', 'min', 'max'].includes(rule) && !Number.isFinite(Number(expected))) {
      throw new Error(`Validation rule "${rule}" on ${r.field} needs a numeric value`);
    }
    const actual = resolveField(context, String(r.field));
    return { field: String(r.field), rule, passed: checkRule(rule, actual, expected), actual: typeof actual === 'object' ? JSON.stringify(actual) : actual };
  });
  const met = mode === 'all' ? results.every((r) => r.passed) : results.some((r) => r.passed);
  return { met, results, mode };
}
