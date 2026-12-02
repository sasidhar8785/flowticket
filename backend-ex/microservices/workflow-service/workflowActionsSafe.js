/**
 * Workflow actions that run inside the workflow service itself:
 *  - data_transform  declarative mapping (workflowTransform.js): extract / format / calculate / lookup / map. No eval.
 *  - custom_script   JavaScript in a sandbox (workflowSandbox.js). OFF unless the tenant admin turned
 *                    `workflowCustomScriptsEnabled` on (Workflows > Settings). See docs/guides/WORKFLOW_CUSTOM_SCRIPTS.md.
 *
 * Both write their result to a workflow variable (`ctx.vars[targetVariable]`) that later nodes read as {{targetVariable}}.
 * Neither has side effects outside the execution, so both also run in test runs (dry runs).
 */

import { ActionError } from './workflowErrors.js';
import { runTransform, setValue } from './workflowTransform.js';
import { runSandboxedScript, clampTimeout } from './workflowSandbox.js';

const VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*){0,4}$/;

export const CUSTOM_SCRIPTS_SETTING = 'workflowCustomScriptsEnabled';

function targetOf(cfg, fallback) {
  const raw = cfg.targetVariable === undefined || cfg.targetVariable === null || String(cfg.targetVariable).trim() === ''
    ? fallback
    : String(cfg.targetVariable).trim().replace(/^\{\{|\}\}$/g, '').replace(/^vars\./, '');
  if (!VAR_NAME_RE.test(raw)) throw new ActionError(`"${cfg.targetVariable}" is not a valid variable name (letters, digits and _, e.g. total or result.name)`, 'INVALID_CONFIG');
  return raw;
}

export function createSafeExecutors(h) {
  const { tenantOf, dry, deps } = h;

  async function data_transform(cfg, ctx) {
    // `template`, `expression`, `mappings` and `lookupTable` arrive raw (see RAW_CONFIG_KEYS in workflowActions.js)
    const target = targetOf(cfg, 'transformed');
    const { type, value, details } = runTransform(cfg, ctx);
    ctx.vars = ctx.vars || {};
    setValue(ctx.vars, target, value);
    const message = `Transform (${type}) stored in {{${target}}}`;
    const data = { transformType: type, targetVariable: target, value, ...details };
    return ctx.dryRun ? dry(message, data) : { data, message };
  }

  async function custom_script(cfg, ctx) {
    const tenantId = tenantOf(ctx);
    const settings = deps.tenantSettings ? await deps.tenantSettings.get(tenantId) : null;
    if (!settings || settings[CUSTOM_SCRIPTS_SETTING] !== true) {
      throw new ActionError('Custom scripts are turned off for this workspace. A workspace admin can turn them on in Workflows > Settings.', 'SCRIPTS_DISABLED');
    }
    const script = typeof cfg.script === 'string' ? cfg.script : '';
    if (!script.trim()) throw new ActionError('The script is empty', 'INVALID_CONFIG');
    const target = targetOf(cfg, 'script_result');
    ctx.vars = ctx.vars || {};
    const out = await runSandboxedScript({
      script,
      timeoutMs: clampTimeout(cfg.timeoutMs),
      input: { ticket: ctx.ticket || null, vars: ctx.vars, trigger: ctx.trigger ?? null, payload: ctx.payload ?? null }
    });
    setValue(ctx.vars, target, out.result);
    const data = { targetVariable: target, result: out.result, logs: out.logs, durationMs: out.durationMs };
    const message = `Script finished in ${out.durationMs} ms; result stored in {{${target}}}`;
    return ctx.dryRun ? dry(message, data) : { data, message };
  }

  return { executors: { data_transform, custom_script } };
}
