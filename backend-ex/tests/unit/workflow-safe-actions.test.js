import { describe, it, expect } from 'vitest';
import { runTransform, calculate, renderTemplate, getValue, setValue, parsePath } from '../../microservices/workflow-service/workflowTransform.js';
import { runSandboxedScript, clampTimeout, SANDBOX_LIMITS } from '../../microservices/workflow-service/workflowSandbox.js';
import { createActionRunner, ActionError } from '../../microservices/workflow-service/workflowActions.js';

const T1 = '10000000-0000-0000-0000-000000000001';
const ctxOf = (extra = {}) => ({
  tenantId: T1, workflowId: 'wf', executionId: 'ex', nodeId: 'n', vars: {}, trigger: 'manual',
  ticket: { id: 'TICK-1', title: '  Printer on fire ', priority: 'high', tags: ['hw', 'urgent'], cost: '12.5', custom_fields: { tier: 'gold' } },
  payload: { items: [{ name: 'a', qty: 2 }, { name: 'b', qty: 3 }], customer: { email: 'x@example.com' } },
  ...extra
});

describe('data_transform: paths', () => {
  it('reads JSONPath-ish paths and refuses prototype keys', () => {
    const c = ctxOf();
    expect(parsePath('$.payload.items[1].name')).toEqual(['payload', 'items', '1', 'name']);
    expect(getValue(c, 'payload.items[1].name')).toBe('b');
    expect(getValue(c, 'payload.items.0.qty')).toBe(2);
    expect(getValue(c, '{{ticket.priority}}')).toBe('high');
    expect(getValue(c, 'priority')).toBe('high'); // ticket column shortcut
    expect(getValue(c, 'payload.missing.deeper')).toBeUndefined();
    expect(() => parsePath('payload.__proto__.x')).toThrow(/not allowed/);
    expect(() => parsePath('a.constructor')).toThrow(/not allowed/);
    expect(() => parsePath(Array(12).fill('a').join('.'))).toThrow(/too deeply/);
  });

  it('writes nested targets without touching prototypes', () => {
    const vars = {};
    setValue(vars, 'result.name', 'x');
    expect(vars).toEqual({ result: { name: 'x' } });
    expect(() => setValue(vars, '__proto__.polluted', 1)).toThrow();
    expect({}.polluted).toBeUndefined();
  });
});

describe('data_transform: operations', () => {
  it('extract with default', () => {
    expect(runTransform({ transformType: 'extract', sourceField: 'payload.customer.email' }, ctxOf()).value).toBe('x@example.com');
    const miss = runTransform({ transformType: 'extract', sourceField: 'payload.nope', defaultValue: 'n/a' }, ctxOf());
    expect(miss.value).toBe('n/a');
    expect(runTransform({ transformType: 'extract', sourceField: 'payload.nope' }, ctxOf()).value).toBeNull();
    expect(() => runTransform({ transformType: 'extract' }, ctxOf())).toThrow(/source field/);
  });

  it('format with filters', () => {
    const t = '[{{ priority | upper }}] {{ title | trim | truncate:7 }} / {{ tags | join:+ }} / {{ cost | number:2 }} / {{ payload.nope | default:none }} / {{ tags | length }} / {{ unknown.path }}';
    expect(runTransform({ transformType: 'format', template: t }, ctxOf()).value)
      .toBe('[HIGH] Printe… / hw+urgent / 12.50 / none / 2 / {{ unknown.path }}');
    expect(() => renderTemplate('{{ title | explode }}', ctxOf())).toThrow(/Unknown filter/);
  });

  it('calculate: arithmetic only, no code execution', () => {
    const c = ctxOf();
    expect(calculate('1 + 2 * 3', c)).toBe(7);
    expect(calculate('(1 + 2) * 3 - 4 / 2', c)).toBe(7);
    expect(calculate('cost * 2', c)).toBe(25);
    expect(calculate('{{ticket.cost}} * payload.items[0].qty', c)).toBe(25);
    expect(calculate('round(10 / 3, 2)', c)).toBe(3.33);
    expect(calculate('max(1, payload.items[1].qty) + sum(1,2,3)', c)).toBe(9);
    expect(calculate('-(2 + 3) % 3', c)).toBe(-2);
    expect(() => calculate('1 / 0', c)).toThrow(/Division by zero/);
    expect(() => calculate('title + 1', c)).toThrow(/not a number/);
    expect(() => calculate('process.exit(1)', c)).toThrow(/Unknown function|not a number/);
    expect(() => calculate('constructor.constructor("return 1")()', c)).toThrow();
    expect(() => calculate('1; 2', c)).toThrow(/Unexpected/);
    expect(() => calculate('((((', c)).toThrow();
    expect(() => calculate('', c)).toThrow(/empty/);
    expect(runTransform({ transformType: 'calculate', expression: '10/3', precision: 1 }, c).value).toBe(3.3);
  });

  it('lookup is case insensitive, supports defaults and can fail when asked', () => {
    const table = '{"high": "P1", "medium": "P2"}';
    expect(runTransform({ transformType: 'lookup', sourceField: 'priority', lookupTable: table }, ctxOf()).value).toBe('P1');
    expect(runTransform({ transformType: 'lookup', sourceField: 'priority', lookupTable: '{"HIGH":"P1"}' }, ctxOf()).value).toBe('P1');
    expect(runTransform({ transformType: 'lookup', sourceField: 'category', lookupTable: table, defaultValue: 'P9' }, ctxOf()).value).toBe('P9');
    expect(runTransform({ transformType: 'lookup', sourceField: 'category', lookupTable: table }, ctxOf()).value).toBeNull();
    expect(() => runTransform({ transformType: 'lookup', sourceField: 'category', lookupTable: table, failIfMissing: true }, ctxOf())).toThrow(/not in the lookup table/);
    expect(() => runTransform({ transformType: 'lookup', sourceField: 'priority', lookupTable: '[1]' }, ctxOf())).toThrow(/JSON object/);
    expect(() => runTransform({ transformType: 'lookup', sourceField: 'priority', lookupTable: '{nope' }, ctxOf())).toThrow(/not valid JSON/);
  });

  it('map builds an object from mappings', () => {
    const mappings = JSON.stringify([
      { to: 'name', from: 'ticket.title', op: 'trim' },
      { to: 'contact.email', from: 'payload.customer.email', op: 'upper' },
      { to: 'summary', template: '{{priority}} ticket {{id}}' },
      { to: 'count', from: 'payload.items', op: 'length' },
      { to: 'fixed', value: 5 },
      { to: 'tier', from: 'custom_field.tier' },
      { to: 'missing', from: 'payload.nope', default: 'dflt' }
    ]);
    const out = runTransform({ transformType: 'map', mappings }, ctxOf()).value;
    expect(out).toEqual({ name: 'Printer on fire', contact: { email: 'X@EXAMPLE.COM' }, summary: 'high ticket TICK-1', count: 2, fixed: 5, tier: 'gold', missing: 'dflt' });
    expect(() => runTransform({ transformType: 'map', mappings: '[{"to":"a","from":"x","op":"eval"}]' }, ctxOf())).toThrow(/unknown op/);
    expect(() => runTransform({ transformType: 'map', mappings: '[{"to":"__proto__.x","value":1}]' }, ctxOf())).toThrow(/not allowed/);
    expect(() => runTransform({ transformType: 'map', mappings: '[]' }, ctxOf())).toThrow();
    expect(() => runTransform({ transformType: 'wat' }, ctxOf())).toThrow(/Unknown transform type/);
  });
});

describe('custom_script sandbox', () => {
  const run = (script, opts = {}) => runSandboxedScript({ script, input: { ticket: { title: 'Hi', priority: 'high' }, vars: { a: 1 }, trigger: 'manual', payload: { x: [1, 2] } }, ...opts });

  it('runs a script with frozen JSON inputs and returns JSON', async () => {
    const out = await run('console.log("seen", ticket.priority); return { title: ticket.title.toUpperCase(), total: vars.a + payload.x.length, trigger };');
    expect(out.result).toEqual({ title: 'HI', total: 3, trigger: 'manual' });
    expect(out.logs).toEqual(['log: seen high']);
    await expect(run('ticket.title = "changed"; return 1')).rejects.toThrow(/read only/);
  });

  it('has no require, process, fetch, timers or module access', async () => {
    const out = await run('return [typeof require, typeof process, typeof fetch, typeof setTimeout, typeof module, typeof globalThis.process, typeof Buffer].join(",")');
    expect(out.result).toBe('undefined,undefined,undefined,undefined,undefined,undefined,undefined');
  });

  it('cannot compile WebAssembly', async () => {
    await expect(run('return new WebAssembly.Module(new Uint8Array([0,97,115,109,1,0,0,0]))')).rejects.toBeInstanceOf(ActionError);
  });

  it('blocks the constructor / Function / eval escapes', async () => {
    for (const script of [
      'return this.constructor.constructor("return process")()',
      'const F = (() => {}).constructor; return F("return process.env")()',
      'return ({}).constructor.constructor("return process")()',
      'return eval("process")',
      'return new Function("return process")()',
      'return Object.getPrototypeOf(async function(){}).constructor("return process")()',
      'return console.log.constructor("return process")()',
      'return ticket.constructor.constructor("return process")()'
    ]) {
      let error;
      let result;
      try { result = (await run(script)).result; } catch (e) { error = e; }
      expect(error, script).toBeInstanceOf(ActionError);
      expect(result, script).toBeUndefined();
      expect(error.message, script).not.toMatch(/node_modules|\/Users\//);
    }
  });

  it('cannot leak host state through prototype pollution or Error.prepareStackTrace', async () => {
    await run('Object.prototype.polluted = 1; Array.prototype.polluted = 2; return 1');
    expect({}.polluted).toBeUndefined();
    expect([].polluted).toBeUndefined();
    await expect(run('Error.prepareStackTrace = (e, c) => c; return new Error().stack')).rejects.toBeInstanceOf(ActionError);
  });

  it('stops endless loops, catastrophic regexes and memory bombs', async () => {
    await expect(run('while (true) {}', { timeoutMs: 150 })).rejects.toMatchObject({ code: 'SCRIPT_TIMEOUT' });
    await expect(run('return /^(a+)+$/.test("a".repeat(45) + "b")', { timeoutMs: 200 })).rejects.toMatchObject({ code: 'SCRIPT_TIMEOUT' });
    await expect(run('const a = []; while (true) a.push(new Array(1e6).fill(1))', { timeoutMs: 5000 })).rejects.toMatchObject({ code: 'SCRIPT_MEMORY' });
  }, 30000);

  it('rejects async scripts, syntax errors, oversized scripts and results', async () => {
    await expect(run('return (async () => 1)()')).rejects.toThrow(/Async scripts are not supported/);
    await expect(run('return (')).rejects.toMatchObject({ code: 'SCRIPT_SYNTAX' });
    await expect(run('return "x".repeat(200000)')).rejects.toThrow(/larger than 64 KB/);
    await expect(run('return 1 // ' + 'x'.repeat(SANDBOX_LIMITS.MAX_SCRIPT_CHARS))).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    await expect(run('   ')).rejects.toMatchObject({ code: 'INVALID_CONFIG' });
    await expect(run('const o = {}; o.o = o; return o')).rejects.toBeInstanceOf(ActionError); // circular result
    await expect(run('throw new Error("boom")')).rejects.toThrow(/boom/);
  });

  it('clamps the timeout', () => {
    expect(clampTimeout(undefined)).toBe(SANDBOX_LIMITS.DEFAULT_TIMEOUT_MS);
    expect(clampTimeout(1)).toBe(SANDBOX_LIMITS.MIN_TIMEOUT_MS);
    expect(clampTimeout(999999)).toBe(SANDBOX_LIMITS.MAX_TIMEOUT_MS);
  });
});

describe('data_transform / custom_script through the action runner', () => {
  const runner = (settings) => createActionRunner({ db: { query: async () => ({ rows: [] }), connect: async () => { throw new Error('no db'); } }, tenantSettings: settings ? { get: async () => settings } : undefined });

  it('data_transform writes the result to a variable, keeps {{...}} filters intact and also runs in a test run', async () => {
    const r = runner();
    const c = ctxOf();
    const out = await r.run('data_transform', { transformType: 'format', template: 'P={{ priority | upper }} {{ id }}', targetVariable: 'label' }, c);
    expect(out.success).toBe(true);
    expect(c.vars.label).toBe('P=HIGH TICK-1');
    const dry = ctxOf({ dryRun: true });
    const o2 = await r.run('data_transform', { transformType: 'calculate', expression: 'cost * 2', targetVariable: 'calc.total' }, dry);
    expect(dry.vars.calc.total).toBe(25);
    expect(o2.message).toMatch(/Test run/);
    await expect(r.run('data_transform', { transformType: 'extract', sourceField: 'id', targetVariable: 'bad name' }, ctxOf())).rejects.toThrow(/not a valid variable name/);
    // a later node sees it as a placeholder
    expect(Object.keys(c.vars)).toContain('label');
  });

  it('custom_script is off unless the tenant enabled it', async () => {
    await expect(runner().run('custom_script', { script: 'return 1' }, ctxOf())).rejects.toMatchObject({ code: 'SCRIPTS_DISABLED' });
    await expect(runner({}).run('custom_script', { script: 'return 1' }, ctxOf())).rejects.toMatchObject({ code: 'SCRIPTS_DISABLED' });
    await expect(runner({ workflowCustomScriptsEnabled: 'true' }).run('custom_script', { script: 'return 1' }, ctxOf())).rejects.toMatchObject({ code: 'SCRIPTS_DISABLED' });
  });

  it('custom_script runs when enabled, does not resolve {{placeholders}} inside the code, and stores the result', async () => {
    const r = runner({ workflowCustomScriptsEnabled: true });
    const c = ctxOf();
    const out = await r.run('custom_script', { script: 'const t = "{{ticket.title}}"; return { literal: t, prio: ticket.priority };', targetVariable: 'out' }, c);
    expect(out.data.result).toEqual({ literal: '{{ticket.title}}', prio: 'high' });
    expect(c.vars.out).toEqual({ literal: '{{ticket.title}}', prio: 'high' });
    await expect(r.run('custom_script', { script: '   ' }, c)).rejects.toThrow(/empty/);
    await expect(r.run('custom_script', { script: 'while(true){}', timeoutMs: 100 }, c)).rejects.toMatchObject({ code: 'SCRIPT_TIMEOUT' });
    const dry = ctxOf({ dryRun: true });
    const d = await r.run('custom_script', { script: 'return 2' }, dry);
    expect(d.message).toMatch(/Test run/);
    expect(dry.vars.script_result).toBe(2);
  });

  it('is tenant scoped: another tenant with scripts off is refused', async () => {
    const r = createActionRunner({
      db: { query: async () => ({ rows: [] }), connect: async () => { throw new Error('no db'); } },
      tenantSettings: { get: async (tenantId) => ({ workflowCustomScriptsEnabled: tenantId === T1 }) }
    });
    await expect(r.run('custom_script', { script: 'return 1' }, ctxOf())).resolves.toMatchObject({ success: true });
    await expect(r.run('custom_script', { script: 'return 1' }, ctxOf({ tenantId: '10000000-0000-0000-0000-000000000002' }))).rejects.toMatchObject({ code: 'SCRIPTS_DISABLED' });
  });
});
