/**
 * Sandbox for the `custom_script` workflow action.
 *
 * Every run gets a fresh worker thread (separate V8 isolate with a hard heap cap, empty environment) that evaluates
 * the script in a `node:vm` context with no require, process, fetch, timers or host objects (see workflowSandboxWorker.js).
 * Limits: wall-clock `timeoutMs` (vm timeout, plus a hard worker.terminate() backstop), heap `memoryMb`, result and log
 * size, script size, a few concurrent runs. The script cannot read secrets, touch the database or make network calls;
 * the only data that goes in is a JSON copy of {ticket, vars, trigger, payload}.
 *
 * node:vm is NOT a security boundary against a determined attacker on its own; the worker thread, the empty
 * environment, the absence of host references and the per-tenant opt-in are the layers around it. Read
 * docs/guides/WORKFLOW_CUSTOM_SCRIPTS.md before turning scripts on for a workspace.
 */
import { Worker } from 'node:worker_threads';
import { ActionError } from './workflowErrors.js';

export const SANDBOX_LIMITS = Object.freeze({
  MAX_SCRIPT_CHARS: 20_000,
  MIN_TIMEOUT_MS: 50,
  MAX_TIMEOUT_MS: 5000,
  DEFAULT_TIMEOUT_MS: 1000,
  MEMORY_MB: 64,
  MAX_OUTPUT_BYTES: 64 * 1024,
  MAX_INPUT_BYTES: 512 * 1024,
  MAX_CONCURRENT: 4
});

const WORKER_URL = new URL('./workflowSandboxWorker.js', import.meta.url);

let active = 0;
const waiting = [];
async function acquire() {
  if (active < SANDBOX_LIMITS.MAX_CONCURRENT) { active++; return; }
  if (waiting.length >= 20) throw new ActionError('Too many scripts are running right now; try again shortly', 'SCRIPT_BUSY');
  await new Promise((resolve) => waiting.push(resolve));
}
function release() {
  const next = waiting.shift();
  if (next) next(); else active--;
}

export const clampTimeout = (v) => {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return SANDBOX_LIMITS.DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(n, SANDBOX_LIMITS.MIN_TIMEOUT_MS), SANDBOX_LIMITS.MAX_TIMEOUT_MS);
};

/** Throws ActionError for a script that cannot be run; resolves {result, logs, durationMs}. */
export async function runSandboxedScript({ script, input = {}, timeoutMs, memoryMb = SANDBOX_LIMITS.MEMORY_MB }) {
  if (typeof script !== 'string' || script.trim() === '') throw new ActionError('The script is empty', 'INVALID_CONFIG');
  if (script.length > SANDBOX_LIMITS.MAX_SCRIPT_CHARS) throw new ActionError(`The script is longer than ${SANDBOX_LIMITS.MAX_SCRIPT_CHARS} characters`, 'INVALID_CONFIG');
  const timeout = clampTimeout(timeoutMs);

  let inputJson;
  try {
    inputJson = JSON.stringify({
      ticket: input.ticket ?? null, vars: input.vars ?? {}, trigger: input.trigger ?? null, payload: input.payload ?? null
    });
  } catch { throw new ActionError('The workflow data cannot be passed to a script', 'SCRIPT_ERROR'); }
  if (inputJson.length > SANDBOX_LIMITS.MAX_INPUT_BYTES) throw new ActionError('The workflow data is too large to pass to a script', 'SCRIPT_ERROR');

  await acquire();
  const started = Date.now();
  try {
    return await new Promise((resolve, reject) => {
      let settled = false;
      const worker = new Worker(WORKER_URL, {
        workerData: { script, inputJson, timeoutMs: timeout, maxOutputBytes: SANDBOX_LIMITS.MAX_OUTPUT_BYTES },
        env: {},
        execArgv: [],
        stdout: false,
        stderr: false,
        resourceLimits: { maxOldGenerationSizeMb: Math.max(16, memoryMb), maxYoungGenerationSizeMb: 16, codeRangeSizeMb: 16, stackSizeMb: 2 }
      });
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(backstop);
        worker.terminate().catch(() => {});
        fn(value);
      };
      // vm's own timeout normally fires first; this stops a worker that is stuck outside it
      const backstop = setTimeout(
        () => finish(reject, new ActionError(`The script ran longer than ${timeout} ms and was stopped`, 'SCRIPT_TIMEOUT')),
        timeout + 1500
      );
      worker.once('message', (msg) => {
        if (msg && typeof msg.text === 'string') {
          let parsed;
          try { parsed = JSON.parse(msg.text); } catch { return finish(reject, new ActionError('The script result could not be read', 'SCRIPT_ERROR')); }
          if (parsed.ok) return finish(resolve, { result: parsed.result, logs: Array.isArray(parsed.logs) ? parsed.logs : [], durationMs: Date.now() - started });
          return finish(reject, new ActionError(`Script error: ${parsed.message}`, 'SCRIPT_ERROR'));
        }
        const code = msg?.code || 'SCRIPT_ERROR';
        finish(reject, new ActionError(code === 'SCRIPT_SYNTAX' ? `Script syntax error: ${msg.message}` : String(msg?.message || 'Script failed'), code));
      });
      worker.once('error', (error) => {
        if (error?.code === 'ERR_WORKER_OUT_OF_MEMORY') {
          return finish(reject, new ActionError(`The script used more than ${memoryMb} MB of memory and was stopped`, 'SCRIPT_MEMORY'));
        }
        finish(reject, new ActionError(`Script failed: ${String(error?.message || error).slice(0, 300)}`, 'SCRIPT_ERROR'));
      });
      worker.once('exit', (code) => {
        if (!settled) finish(reject, new ActionError(`The script stopped unexpectedly (exit ${code})`, 'SCRIPT_ERROR'));
      });
    });
  } finally {
    release();
  }
}
