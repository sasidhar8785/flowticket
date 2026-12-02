/**
 * Worker thread body of the custom_script sandbox (see workflowSandbox.js). Runs the tenant's script in a fresh
 * `node:vm` context that contains NOTHING but JSON copies of the inputs created inside the context itself, so the
 * script never holds a reference to an object of this realm (the classic `this.constructor.constructor('return process')()`
 * escape only ever reaches the sandbox's own Function). eval / new Function / WebAssembly compilation are disabled.
 */
import { parentPort, workerData } from 'node:worker_threads';
import vm from 'node:vm';

const { script, inputJson, timeoutMs, maxOutputBytes } = workerData;

// The wrapper is ONE source text so the vm timeout covers everything: parsing the inputs, the script and serialising the result.
const HEAD = [
  '(function () {',
  '  "use strict";',
  '  try {',
  '    try { Error.captureStackTrace = undefined; Object.defineProperty(Error, "prepareStackTrace", { value: undefined, writable: false, configurable: false }); } catch (_e) { /* best effort */ }',
  `    const input = JSON.parse(${JSON.stringify(inputJson)});`,
  '    const freeze = (o) => { if (o && typeof o === "object" && !Object.isFrozen(o)) { Object.freeze(o); for (const k of Object.keys(o)) freeze(o[k]); } return o; };',
  '    freeze(input);',
  '    const logs = [];',
  '    const log = (level) => (...args) => { if (logs.length < 50) logs.push(level + ": " + args.map((a) => { try { return typeof a === "string" ? a : JSON.stringify(a); } catch (_e) { return String(a); } }).join(" ").slice(0, 500)); };',
  '    const sandboxConsole = Object.freeze({ log: log("log"), info: log("info"), warn: log("warn"), error: log("error"), debug: log("debug") });',
  '    const fn = (function (ticket, vars, trigger, payload, console) {',
  '"use strict";'
].join('\n');
const HEAD_LINES = HEAD.split('\n').length; // the script starts on line HEAD_LINES + 1

const TAIL = [
  '',
  '    });',
  '    const out = fn(input.ticket, input.vars, input.trigger, input.payload, sandboxConsole);',
  '    if (out !== null && (typeof out === "object" || typeof out === "function") && typeof out.then === "function") {',
  '      throw new Error("Async scripts are not supported: return the value directly (no await, no promises)");',
  '    }',
  '    const text = JSON.stringify({ ok: true, result: out === undefined ? null : out, logs });',
  `    if (text.length > ${Number(maxOutputBytes)}) throw new Error("The script result is larger than ${Math.round(Number(maxOutputBytes) / 1024)} KB");`,
  '    return text;',
  '  } catch (e) {',
  '    let message;',
  '    try { message = String(e !== null && typeof e === "object" && e.message !== undefined ? e.message : e); } catch (_e) { message = "The script threw an error"; }',
  '    let name; try { name = String(e && e.name); } catch (_e) { name = "Error"; }',
  '    return JSON.stringify({ ok: false, name: name.slice(0, 50), message: message.slice(0, 500) });',
  '  }',
  '})()'
].join('\n');

function main() {
  const context = vm.createContext(Object.create(null), {
    name: 'workflow-script',
    codeGeneration: { strings: false, wasm: false },
    microtaskMode: 'afterEvaluate'
  });
  let text;
  try {
    const compiled = new vm.Script(`${HEAD}\n${script}\n${TAIL}`, { filename: 'workflow-script.js', lineOffset: -HEAD_LINES });
    text = compiled.runInContext(context, { timeout: timeoutMs, breakOnSigint: false });
  } catch (error) {
    const timedOut = error && error.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT';
    parentPort.postMessage({
      ok: false,
      code: timedOut ? 'SCRIPT_TIMEOUT' : error instanceof SyntaxError ? 'SCRIPT_SYNTAX' : 'SCRIPT_ERROR',
      message: timedOut ? `The script ran longer than ${timeoutMs} ms and was stopped` : String(error && error.message || error).slice(0, 500)
    });
    return;
  }
  if (typeof text !== 'string') {
    parentPort.postMessage({ ok: false, code: 'SCRIPT_ERROR', message: 'The script did not finish' });
    return;
  }
  parentPort.postMessage({ text });
}

main();
