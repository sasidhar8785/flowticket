/**
 * Workflow graph runner + node executors.
 *
 * Pure with respect to I/O: ticket/DB/HTTP access happens through the injected action runner and
 * helpers, so the whole thing is unit-testable. server.js is never imported here.
 *
 * Execution model
 *  - nodes + edges form a graph; back edges (cycles) are dropped, loops are expressed by the loop node
 *    owning its `loop-body` subgraph and re-running it per iteration.
 *  - every edge ends up "taken" or "dead" (dead-path elimination), so a node behind a branch that was
 *    not chosen is skipped, and a Merge node can reliably wait for all of its inputs.
 *  - children of a Parallel node run concurrently (bounded); everything else runs one node at a time.
 *  - any failed node fails the execution (error carries `nodeId`).
 */

import { ActionError, UnsupportedActionError, MAX_WAIT_MS, readActionNode, pausedResult } from './workflowActions.js';
import { compareValues, evaluateExpression, parseDurationMs, replacePlaceholders, resolveField } from './workflowUtils.js';
import { evaluateTimeCondition } from './workflowTime.js';
import { evaluateDataValidation } from './workflowValidation.js';

/** Thrown between nodes when the execution was cancelled (see runGraph's shouldStop). */
export class ExecutionCancelledError extends Error {
  constructor(message = 'Execution cancelled') {
    super(message);
    this.name = 'ExecutionCancelledError';
    this.code = 'EXECUTION_CANCELLED';
  }
}

export const LIMITS = Object.freeze({
  MAX_NODE_EXECUTIONS: 1000,
  MAX_LOOP_ITERATIONS: 100,
  DEFAULT_LOOP_ITERATIONS: 10,
  MAX_PARALLEL_CONCURRENCY: 10,
  MAX_PARALLEL_TIMEOUT_S: 300
});

const TRIGGER_TYPES = new Set(['trigger', 'ticket-created', 'ticket-updated', 'schedule', 'manual']);

function nodeConfig(node) {
  const data = node?.data && typeof node.data === 'object' ? node.data : {};
  const cfg = data.config && typeof data.config === 'object' && !Array.isArray(data.config) ? data.config : {};
  return { ...data, ...cfg };
}

function clamp(n, lo, hi) { return Math.min(Math.max(n, lo), hi); }

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/**
 * Build the node executors.
 * @param {object} deps
 * @param {boolean} [deps.durable]   waits longer than the inline cap / time conditions may pause the execution (needs the scheduler)
 * @param {ReturnType<import('./workflowActions.js').createActionRunner>} deps.actionRunner
 * @param {Function} [deps.http]            guarded HTTP client (condition api_check / list_check)
 * @param {Function} [deps.assertSafeUrl]
 * @param {{query: Function}} [deps.db]     used by the `log` node
 */
export function createNodeExecutors({ actionRunner, http, assertSafeUrl, db, durable = false }) {
  const listCache = new Map(); // `${tenant}:${url}` -> {items, expiry}

  async function fetchJson(url, { method = 'GET', headers = {}, body, timeoutMs = 5000 }) {
    if (!http) throw new Error('Outbound HTTP is not configured');
    try { if (assertSafeUrl) await assertSafeUrl(url); } catch (e) { throw new Error(`Destination blocked: ${e.message}`); }
    const res = await http({ url, method, headers, body, timeoutMs });
    if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`);
    try { return JSON.parse(res.body); } catch { throw new Error('Response is not valid JSON'); }
  }

  const passThrough = (message) => async (node, ctx) => ({
    success: true, data: { trigger: ctx.trigger || 'manual', nodeId: node.id }, message
  });

  async function runAction(actionType, cfg, ctx) {
    return actionRunner.run(actionType, cfg, ctx);
  }

  const executors = {
    trigger: passThrough('Trigger activated'),
    'ticket-created': passThrough('Trigger activated'),
    'ticket-updated': passThrough('Trigger activated'),
    schedule: passThrough('Trigger activated'),
    manual: passThrough('Trigger activated'),

    async condition(node, ctx) {
      const cfg = nodeConfig(node);
      const conditionType = cfg.conditionType || 'field_comparison';

      if (conditionType === 'list_check') {
        const { field, operator } = cfg;
        if (operator !== 'in_list' && operator !== 'not_in_list') throw new Error(`Unknown list operator: ${operator}`);
        let items = Array.isArray(cfg.listItems) ? cfg.listItems : [];
        if (cfg.listSourceUrl && items.length === 0) {
          const url = replacePlaceholders(cfg.listSourceUrl, ctx);
          const key = `${ctx.tenantId}:${url}`;
          const cached = listCache.get(key);
          if (cached && cached.expiry > Date.now()) {
            items = cached.items;
          } else {
            const json = await fetchJson(url, {});
            if (!Array.isArray(json)) throw new Error('List source did not return a JSON array');
            items = json;
            if (listCache.size > 200) listCache.clear();
            listCache.set(key, { items, expiry: Date.now() + 5 * 60 * 1000 });
          }
        }
        const set = new Set(items.map((v) => String(v).toLowerCase()));
        const actual = String(resolveField(ctx, field) ?? '').toLowerCase();
        const met = operator === 'in_list' ? set.has(actual) : !set.has(actual);
        return { success: true, data: { conditionMet: met, actualValue: actual, listSize: items.length, operator }, message: `List check: ${field} ${operator} = ${met}` };
      }

      if (conditionType === 'api_check') {
        const { apiUrl, apiMethod = 'POST', apiHeaders, apiBody, apiResponseField = 'result', apiTimeout = 5000 } = cfg;
        if (!apiUrl) throw new Error('API condition has no URL');
        const url = replacePlaceholders(apiUrl, ctx);
        const headers = { 'Content-Type': 'application/json' };
        if (apiHeaders) {
          const idx = String(apiHeaders).indexOf(':');
          if (idx > 0) headers[String(apiHeaders).slice(0, idx).trim()] = replacePlaceholders(String(apiHeaders).slice(idx + 1).trim(), ctx);
        }
        const method = String(apiMethod).toUpperCase();
        const body = method === 'POST' && apiBody ? replacePlaceholders(String(apiBody), ctx) : undefined;
        const started = Date.now();
        if (ctx.dryRun && method !== 'GET') {
          return { success: true, data: { conditionMet: false, dryRun: true, wouldCall: `${method} ${url}` }, message: `Test run: ${method} ${url} was not called, condition treated as false` };
        }
        let json;
        try {
          json = await fetchJson(url, { method, headers, body, timeoutMs: clamp(Number(apiTimeout) || 5000, 500, 15000) });
        } catch (e) {
          if (cfg.onError === 'false') {
            return { success: true, data: { conditionMet: false, error: e.message }, message: `API check failed (${e.message}); treated as false` };
          }
          throw new Error(`API condition check failed: ${e.message}`);
        }
        let value = json;
        for (const part of String(apiResponseField).split('.')) value = value?.[part];
        const met = Boolean(value);
        return { success: true, data: { conditionMet: met, performanceMs: Date.now() - started }, message: `API check returned ${met}` };
      }

      if (conditionType === 'data_validation') {
        const v = evaluateDataValidation(cfg, ctx);
        const failed = v.results.filter((r) => !r.passed).map((r) => `${r.field} (${r.rule})`);
        return { success: true, data: { conditionMet: v.met, mode: v.mode, results: v.results }, message: v.met ? 'Validation passed' : `Validation failed: ${failed.join(', ')}` };
      }

      if (conditionType === 'time_based') {
        const t = evaluateTimeCondition(cfg, ctx);
        const base = { mode: t.mode, ...t.detail };
        if (t.met) return { success: true, data: { conditionMet: true, ...base }, message: 'Time condition met' };
        const wait = cfg.waitUntilMet === true || cfg.waitUntilMet === 'true';
        if (!wait) return { success: true, data: { conditionMet: false, ...base }, message: 'Time condition not met' };
        if (t.resumeAt === null) throw new ActionError('This time condition does not become true on its own, so there is nothing to wait for (turn off "wait until met")', 'INVALID_CONFIG');
        if (t.resumeAt - Date.now() > MAX_WAIT_MS) throw new ActionError('The condition would only be met more than a year from now', 'DELAY_TOO_LONG');
        if (ctx.dryRun) {
          return { success: true, data: { conditionMet: true, dryRun: true, wouldWaitUntil: new Date(t.resumeAt).toISOString(), ...base }, message: `Test run: would wait until ${new Date(t.resumeAt).toISOString()}, then continue on the true branch` };
        }
        if (!durable) throw new ActionError('Waiting for a time condition needs the durable scheduler, which is not enabled', 'SCHEDULER_UNAVAILABLE');
        return pausedResult('time_condition', t.resumeAt, { data: { conditionMet: false, ...base }, message: `Waiting until ${new Date(t.resumeAt).toISOString()}` });
      }

      // simple / advanced: free-text expression, unless a structured field/operator is present
      if ((conditionType === 'simple' || conditionType === 'advanced') && cfg.condition && !(cfg.field && cfg.operator)) {
        const met = evaluateExpression(cfg.condition, ctx);
        return { success: true, data: { conditionMet: met, expression: cfg.condition }, message: `Condition ${met ? 'met' : 'not met'}: ${cfg.condition}` };
      }

      const { field, operator } = cfg;
      if (!field || !operator) throw new Error('Condition needs a field and an operator (or an expression)');
      const actual = resolveField(ctx, field);
      const expected = typeof cfg.value === 'string' ? replacePlaceholders(cfg.value, ctx) : cfg.value;
      const met = compareValues(actual, operator, expected);
      return { success: true, data: { conditionMet: met, actualValue: actual, expectedValue: expected }, message: `Condition ${met ? 'met' : 'not met'}: ${field} ${operator} ${expected ?? ''}`.trim() };
    },

    async action(node, ctx) {
      const { actionType, cfg } = readActionNode(node);
      return runAction(actionType, cfg, ctx);
    },

    // legacy top-level node types, routed to the same real implementations
    'send-email': (node, ctx) => runAction('send_email', nodeConfig(node), ctx),
    'assign-ticket': (node, ctx) => runAction('assign_ticket', { assignee: nodeConfig(node).assigneeId ?? nodeConfig(node).assignee }, ctx),
    async 'update-status'(node, ctx) {
      const { status, priority } = nodeConfig(node);
      if (!status && !priority) throw new ActionError('update-status node has neither status nor priority', 'INVALID_CONFIG');
      const done = [];
      if (status) done.push(await runAction('set_status', { status }, ctx));
      if (priority) done.push(await runAction('set_priority', { priority }, ctx));
      return { success: true, data: { steps: done.map((d) => d.data) }, message: done.map((d) => d.message).join('; ') };
    },
    webhook: (node, ctx) => runAction('webhook', nodeConfig(node), ctx),
    'create-task': async () => { throw new UnsupportedActionError('Action "create-task" is not supported: tasks are not implemented'); },

    async delay(node, ctx) {
      const cfg = nodeConfig(node);
      const ms = parseDurationMs({ duration: cfg.duration, unit: cfg.unit, defaultUnit: cfg.unit ? undefined : 'ms' })
        ?? (cfg.duration === undefined ? 1000 : null);
      if (ms === null || !(ms >= 0)) throw new ActionError('Invalid delay configuration', 'INVALID_CONFIG');
      return { success: true, ...(await actionRunner.waitMs(ms, ctx)) };
    },

    async log(node, ctx) {
      const message = replacePlaceholders(String(nodeConfig(node).message ?? ''), ctx);
      if (db && ctx.executionId && !ctx.dryRun) {
        await db.query(
          `INSERT INTO workflow_execution_logs (execution_id, node_id, node_type, status, level, message, output_data, timestamp)
           VALUES ($1, $2, 'log', 'success', 'info', $3, $4, NOW())`,
          [ctx.executionId, node.id, message, JSON.stringify({ message })]
        );
      }
      return { success: true, data: { logMessage: message }, message: 'Log entry created' };
    },

    async merge(node) {
      const waitFor = nodeConfig(node).waitFor || 'all';
      return { success: true, data: { waitFor }, message: `Merged (wait for ${waitFor})` };
    },

    async parallel(node, ctx, scope) {
      const branches = scope?.outgoing?.length ?? 0;
      return { success: true, data: { branches, waitForAll: nodeConfig(node).waitForAll !== false }, message: `Parallel node fanned out to ${branches} branch(es)` };
    },

    async end(node) {
      return { success: true, data: { nodeId: node.id, completedAt: new Date().toISOString() }, message: 'Workflow execution completed', isTerminal: true };
    }
    // 'loop' is executed by the graph runner (it needs the graph)
  };

  return executors;
}

// ============================================================================ graph runner

function buildEdges(definition) {
  const nodeIds = new Set(definition.nodes.map((n) => n.id));
  const edges = (definition.edges || []).filter((e) => e && nodeIds.has(e.source) && nodeIds.has(e.target));
  return dropBackEdges(definition.nodes, edges);
}

/** Remove edges that close a cycle (DFS from the entry nodes). */
function dropBackEdges(nodes, edges) {
  const out = new Map(nodes.map((n) => [n.id, []]));
  const hasIncoming = new Set();
  for (const e of edges) { out.get(e.source).push(e); hasIncoming.add(e.target); }
  const color = new Map(); // 1 = in stack, 2 = done
  const back = new Set();
  const visit = (id) => {
    color.set(id, 1);
    for (const e of out.get(id)) {
      const c = color.get(e.target);
      if (c === 1) back.add(e);
      else if (!c) visit(e.target);
    }
    color.set(id, 2);
  };
  for (const n of nodes) if (!hasIncoming.has(n.id) && !color.get(n.id)) visit(n.id);
  return edges.filter((e) => !back.has(e));
}

function reachable(startIds, outMap) {
  const seen = new Set();
  const stack = [...startIds];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const e of outMap.get(id) || []) stack.push(e.target);
  }
  return seen;
}

/**
 * Run a workflow definition.
 * @param {{nodes: object[], edges?: object[]}} definition
 * @param {object} context  mutable execution context (tenantId, ticket, executionId, ...)
 * @param {{executors: object, onNode?: Function, memo?: object, shouldStop?: Function}} opts
 *   onNode(node, result, status) is awaited after each node (status: success | error | skipped | paused).
 *   memo: results of nodes that already ran in an earlier pass (a resumed execution); they are not executed again
 *         and trigger no onNode. A memoized result with `paused: true` keeps that node paused.
 *   shouldStop(): awaited before every node; when it returns true the run stops with ExecutionCancelledError.
 * @returns {Promise<Record<string, object>>} results keyed by node id. A node that paused the execution has
 *   `result.paused === true` and none of its successors ran.
 */
export async function runGraph(definition, context, { executors, onNode, memo = {}, shouldStop }) {
  if (!definition || !Array.isArray(definition.nodes) || definition.nodes.length === 0) {
    throw new Error('Workflow has no nodes');
  }
  const ids = new Set();
  for (const n of definition.nodes) {
    if (!n || typeof n.id !== 'string') throw new Error('Every workflow node needs a string id');
    if (ids.has(n.id)) throw new Error(`Duplicate node id: ${n.id}`);
    ids.add(n.id);
  }
  const edges = buildEdges(definition);
  const results = {};
  const budget = { executed: 0 };
  context.vars = context.vars || {};
  context.nodes = results; // {{nodes.<id>.data.<field>}} in later nodes (survives a resume because results are memoized)

  await runSubgraph({ nodes: definition.nodes, edges, context, results, budget, executors, onNode, memo, shouldStop, isRoot: true });
  return results;
}

async function runSubgraph({ nodes, edges, context, results, budget, executors, onNode, memo, shouldStop, isRoot }) {
  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const inEdges = new Map(nodes.map((n) => [n.id, []]));
  const outEdgesAll = new Map(nodes.map((n) => [n.id, []]));
  for (const e of edges) {
    if (!nodeById.has(e.source) || !nodeById.has(e.target)) continue;
    outEdgesAll.get(e.source).push(e);
    inEdges.get(e.target).push(e);
  }

  // Loop nodes own their body subgraph: body nodes are not scheduled by this level.
  const loopBodies = new Map(); // loopId -> {bodyNodes:Set}
  const owned = new Set();
  for (const n of nodes) {
    if (n.type !== 'loop') continue;
    const bodyEdges = outEdgesAll.get(n.id).filter((e) => e.sourceHandle === 'loop-body');
    if (bodyEdges.length === 0) continue;
    const exitEdges = outEdgesAll.get(n.id).filter((e) => e.sourceHandle !== 'loop-body');
    const exitReach = reachable(exitEdges.map((e) => e.target), outEdgesAll);
    const bodyReach = reachable(bodyEdges.map((e) => e.target), outEdgesAll);
    const body = new Set([...bodyReach].filter((id) => id !== n.id && !exitReach.has(id)));
    loopBodies.set(n.id, { bodyNodes: body, bodyEdges });
    for (const id of body) owned.add(id);
  }
  const schedEdges = edges.filter((e) => !owned.has(e.source) && !owned.has(e.target));
  const inS = new Map(nodes.map((n) => [n.id, []]));
  const outS = new Map(nodes.map((n) => [n.id, []]));
  for (const e of schedEdges) {
    if (!nodeById.has(e.source) || !nodeById.has(e.target)) continue;
    outS.get(e.source).push(e);
    inS.get(e.target).push(e);
  }

  const schedNodes = nodes.filter((n) => !owned.has(n.id));
  if (isRoot && schedNodes.every((n) => inS.get(n.id).length > 0)) throw new Error('No trigger nodes found in workflow');

  const state = new Map(schedNodes.map((n) => [n.id, 'pending']));
  const edgeState = new Map(); // edge -> 'taken' | 'dead'

  const resolveOut = (node, chosen) => {
    for (const e of outS.get(node.id)) edgeState.set(e, chosen(e) ? 'taken' : 'dead');
  };

  const record = async (node, result, status) => {
    results[node.id] = result;
    if (onNode) await onNode(node, result, status);
  };

  async function executeNode(node, scope) {
    if (++budget.executed > LIMITS.MAX_NODE_EXECUTIONS) {
      throw new Error(`Workflow exceeded the limit of ${LIMITS.MAX_NODE_EXECUTIONS} node executions`);
    }
    if (shouldStop && (await shouldStop())) throw new ExecutionCancelledError();
    context.nodeId = node.id;
    const memoized = isRoot && memo && Object.prototype.hasOwnProperty.call(memo, node.id) ? memo[node.id] : undefined;
    const startedAt = Date.now();
    let result;
    try {
      if (memoized !== undefined) {
        result = memoized;
      } else if (node.type === 'loop') {
        result = await runLoop(node);
      } else {
        const executor = executors[node.type];
        if (!executor) throw new Error(`No executor found for node type: ${node.type}`);
        result = await executor(node, context, scope);
      }
      if (!result || result.success !== true) throw new Error(result?.message || 'Node reported failure');
      if (result.paused && !isRoot) {
        throw new Error('A wait, schedule or approval cannot pause inside a loop body. Move it outside the loop (delays of up to the inline limit still work inside loops).');
      }
    } catch (error) {
      const failure = { success: false, nodeType: node.type, error: error.message, message: error.message, durationMs: Date.now() - startedAt };
      state.set(node.id, 'failed');
      await record(node, failure, 'error');
      error.nodeId = error.nodeId || node.id;
      throw error;
    }
    result.nodeType = node.type;
    if (memoized === undefined) result.durationMs = Date.now() - startedAt;
    if (result.paused) {
      // Execution stops at this node; its successors stay unresolved and the engine persists the wait.
      state.set(node.id, 'paused');
      if (memoized !== undefined) results[node.id] = result;
      else await record(node, result, 'paused');
      return;
    }
    state.set(node.id, 'done');
    if (memoized !== undefined) results[node.id] = result;
    else await record(node, result, 'success');

    if (result.data?.stopBranch === true) {
      resolveOut(node, () => false);
    } else if (node.type === 'condition') {
      const met = Boolean(result.data?.conditionMet);
      resolveOut(node, (e) => (met ? ['true', 'yes'] : ['false', 'no']).includes(e.sourceHandle));
    } else if (node.type === 'loop') {
      resolveOut(node, (e) => e.sourceHandle !== 'loop-body');
    } else {
      resolveOut(node, () => true);
    }
  }

  async function runLoop(node) {
    const cfg = nodeConfig(node);
    const type = String(cfg.loopType || 'while');
    const max = clamp(Math.floor(Number(cfg.maxIterations) || LIMITS.DEFAULT_LOOP_ITERATIONS), 1, LIMITS.MAX_LOOP_ITERATIONS);
    const counterName = cfg.counterVariable || 'counter';
    const itemName = cfg.itemVariable || 'item';
    const body = loopBodies.get(node.id);
    const bodyNodes = body ? nodes.filter((n) => body.bodyNodes.has(n.id)) : [];
    const bodyEdgeList = body
      ? edges.filter((e) => body.bodyNodes.has(e.target) && (body.bodyNodes.has(e.source) || e.source === node.id))
      : [];
    const savedLoop = context.loop;

    const runBody = async (index, extra = {}) => {
      context.loop = { index, iteration: index + 1, ...extra };
      context.vars[counterName] = extra.value ?? index;
      if ('item' in extra) context.vars[itemName] = extra.item;
      if (bodyNodes.length === 0) return;
      await runSubgraph({ nodes: bodyNodes, edges: bodyEdgeList, context, results, budget, executors, onNode, memo: {}, shouldStop, isRoot: false });
    };

    let iterations = 0;
    try {
      if (type === 'for') {
        const start = Number(cfg.initialValue ?? 0);
        const end = Number(cfg.endValue);
        const step = Number(cfg.step ?? 1);
        if (![start, end, step].every(Number.isFinite) || step === 0) throw new Error('For loop needs numeric initialValue, endValue and a non-zero step');
        const count = step > 0 ? Math.max(0, Math.ceil((end - start) / step)) : Math.max(0, Math.ceil((start - end) / -step));
        if (count > max) throw new Error(`For loop would run ${count} times but the limit is ${max} (maxIterations, hard cap ${LIMITS.MAX_LOOP_ITERATIONS})`);
        for (let i = 0; i < count; i++) { await runBody(i, { value: start + i * step }); iterations++; }
      } else if (type === 'for_each') {
        let items = typeof cfg.collection === 'string' ? resolveField(context, cfg.collection.replace(/^\{\{|\}\}$/g, '').trim()) : cfg.collection;
        if (typeof items === 'string') items = items.split(',').map((s) => s.trim()).filter(Boolean);
        if (!Array.isArray(items)) throw new Error(`For-each collection "${cfg.collection}" is not a list`);
        if (items.length > max) throw new Error(`For-each collection has ${items.length} items but the limit is ${max} (maxIterations, hard cap ${LIMITS.MAX_LOOP_ITERATIONS})`);
        for (let i = 0; i < items.length; i++) { await runBody(i, { item: items[i], value: i }); iterations++; }
      } else if (type === 'while' || type === 'until') {
        if (!cfg.condition) throw new Error(`${type} loop needs a condition`);
        const check = () => { const m = evaluateExpression(cfg.condition, context); return type === 'while' ? m : !m; };
        // while: check before each pass; until: run, then stop once the condition becomes true
        context.loop = { index: 0, iteration: 1 };
        context.vars[counterName] = 0;
        if (type === 'while') {
          while (check()) {
            if (iterations >= max) throw new Error(`While loop still true after ${max} iterations (maxIterations); aborting to avoid an endless loop`);
            await runBody(iterations);
            iterations++;
            context.vars[counterName] = iterations;
          }
        } else {
          let keepGoing = true;
          while (keepGoing) {
            if (iterations >= max) throw new Error(`Until loop condition not met after ${max} iterations (maxIterations); aborting`);
            await runBody(iterations);
            iterations++;
            context.vars[counterName] = iterations;
            keepGoing = !evaluateExpression(cfg.condition, context);
          }
        }
      } else {
        throw new Error(`Unknown loop type "${type}"`);
      }
    } finally {
      context.loop = savedLoop;
    }
    return { success: true, data: { loopType: type, iterations, hadBody: bodyNodes.length > 0 }, message: `Loop finished after ${iterations} iteration(s)` };
  }

  // ---- scheduler
  for (;;) {
    const ready = [];
    let progressed = false;
    for (const node of schedNodes) {
      if (state.get(node.id) !== 'pending') continue;
      const ins = inS.get(node.id);
      if (ins.length === 0) { ready.push(node); continue; }
      const states = ins.map((e) => edgeState.get(e));
      const taken = states.filter((s) => s === 'taken').length;
      const unresolved = states.filter((s) => s === undefined).length;
      const waitsForAll = node.type === 'merge' && (nodeConfig(node).waitFor || 'all') === 'all';
      if (waitsForAll ? (unresolved === 0 && taken > 0) : taken > 0) {
        ready.push(node);
      } else if (unresolved === 0) {
        // every incoming path is dead: skip this node and kill its outgoing paths
        state.set(node.id, 'skipped');
        resolveOut(node, () => false);
        if (isRoot && memo && Object.prototype.hasOwnProperty.call(memo, node.id)) results[node.id] = memo[node.id];
        else await record(node, { success: true, skipped: true, nodeType: node.type, message: 'Skipped (branch not taken)' }, 'skipped');
        progressed = true;
      }
    }
    if (ready.length === 0) {
      if (progressed) continue;
      break;
    }

    const parallelParent = (node) => {
      const takenSources = inS.get(node.id).filter((e) => edgeState.get(e) === 'taken').map((e) => nodeById.get(e.source));
      return takenSources.length > 0 && takenSources.every((s) => s.type === 'parallel') ? takenSources : null;
    };
    const concurrent = ready.filter((n) => parallelParent(n));
    const sequential = ready.filter((n) => !parallelParent(n));

    for (const node of sequential) {
      await executeNode(node, { outgoing: outS.get(node.id) });
    }

    if (concurrent.length > 0) {
      const timeouts = concurrent.flatMap((n) => parallelParent(n)).map((p) => Number(nodeConfig(p).timeoutSeconds)).filter((t) => t > 0);
      const timeoutS = clamp(timeouts.length ? Math.min(...timeouts) : LIMITS.MAX_PARALLEL_TIMEOUT_S, 1, LIMITS.MAX_PARALLEL_TIMEOUT_S);
      const run = async () => {
        const errors = [];
        for (let i = 0; i < concurrent.length; i += LIMITS.MAX_PARALLEL_CONCURRENCY) {
          const chunk = concurrent.slice(i, i + LIMITS.MAX_PARALLEL_CONCURRENCY);
          const settled = await Promise.allSettled(chunk.map((n) => executeNode(n, { outgoing: outS.get(n.id) })));
          for (const s of settled) if (s.status === 'rejected') errors.push(s.reason);
          if (errors.length) break;
        }
        if (errors.length) throw errors[0];
      };
      await withTimeout(run(), timeoutS * 1000, `Parallel branches did not finish within ${timeoutS}s`);
    }
  }
}
