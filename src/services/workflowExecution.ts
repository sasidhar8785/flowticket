import { workflowService, type TestRunResult } from '@/services/WorkflowService';
import { WorkflowItem } from '../components/workflow/WorkflowCanvas';

interface ExecutionLog {
  timestamp: number;
  level: 'info' | 'warn' | 'error' | 'success';
  message: string;
  nodeId?: string;
  data?: any;
}

interface ExecutionResult {
  success: boolean;
  duration: number;
  logs: ExecutionLog[];
  error?: string;
  results: Record<string, any>;
}

// Canvas node type -> node type understood by the workflow-service engine
// (backend-ex/microservices/workflow-service/workflowRunner.js executors).
// There is deliberately no entry for BRANCH: the engine has no branch executor, so a canvas that
// contains one fails with an honest error instead of an invented result.
const ENGINE_NODE_TYPES: Record<string, string> = {
  TRIGGER: 'trigger',
  CONDITION: 'condition',
  ACTION: 'action',
  NOTIFICATION: 'action',
  LOOP: 'loop'
};

/**
 * Runs a workflow canvas as a TEST RUN on the real workflow-service engine.
 *
 * The canvas only exists in the browser, so its definition is sent to POST /api/workflows/test. The engine walks
 * the graph against a sample ticket and every step reports what it WOULD do: nothing is saved, sent, created or
 * paused, and no temporary workflow is stored. Results come from the engine's per-step results; nothing is
 * simulated in the browser, and a backend error is shown as is.
 */
export class WorkflowExecutionService {
  private static log(logs: ExecutionLog[], level: ExecutionLog['level'], message: string, nodeId?: string, data?: any): void {
    logs.push({ timestamp: Date.now(), level, message, nodeId, data });
  }

  private static buildDefinition(items: WorkflowItem[], connections: Array<{ from: string; to: string }>) {
    const unsupported = items.filter(item => !ENGINE_NODE_TYPES[item.type]);
    if (unsupported.length > 0) {
      const names = [...new Set(unsupported.map(item => item.type))].join(', ');
      throw new Error(
        `The workflow engine cannot run node type(s): ${names}. Remove these nodes to test the workflow.`
      );
    }

    const nodes = items.map(item => ({
      id: item.id,
      type: ENGINE_NODE_TYPES[item.type],
      position: item.position || { x: 0, y: 0 },
      data: {
        label: item.name,
        // The engine reads node settings from data.config
        config: {
          ...item.data,
          ...(item.type === 'TRIGGER' ? { triggerType: item.data?.triggerType || 'manual' } : {}),
          ...(item.type === 'ACTION' && item.data?.actionType ? { actionType: item.data.actionType } : {}),
          ...(item.type === 'NOTIFICATION' ? { actionType: 'send_notification', notificationType: item.data?.method || 'email' } : {})
        }
      }
    }));

    const edges = connections.map((connection, index) => ({
      id: `edge_${index}`,
      source: connection.from,
      target: connection.to
    }));

    return { nodes, edges };
  }

  static async executeWorkflow(
    items: WorkflowItem[],
    connections: Array<{ from: string; to: string }>,
    onProgress?: (progress: number, logs: ExecutionLog[]) => void
  ): Promise<ExecutionResult> {
    const logs: ExecutionLog[] = [];
    const startTime = Date.now();

    const finish = (success: boolean, results: Record<string, any>, error?: string): ExecutionResult => ({
      success,
      duration: Date.now() - startTime,
      logs,
      error,
      results
    });

    try {
      this.log(logs, 'info', `Testing a workflow with ${items.length} nodes on the workflow engine (nothing is changed or sent)`);

      if (!items.some(item => item.type === 'TRIGGER')) {
        throw new Error('No trigger nodes found. Workflow must have at least one trigger.');
      }

      const definition = this.buildDefinition(items, connections);
      onProgress?.(25, [...logs]);

      const out: TestRunResult = await workflowService.testWorkflow({ definition }, { sampleTicket: {} });
      const nameById = new Map(items.map(item => [item.id, item.name]));
      const results: Record<string, any> = {};

      for (const step of out.steps) {
        const label = nameById.get(step.nodeId) || step.label || step.nodeId;
        results[step.nodeId] = { status: step.status, message: step.message, data: step.data };
        this.log(
          logs,
          step.status === 'failed' ? 'error' : step.status === 'skipped' ? 'info' : 'success',
          `${label}: ${step.message || (step.status === 'skipped' ? 'skipped (branch not taken)' : 'would run')}`,
          step.nodeId,
          step.data
        );
      }
      onProgress?.(100, [...logs]);

      if (!out.success) {
        this.log(logs, 'error', out.error || 'The workflow would fail');
        return finish(false, results, out.error || 'The workflow would fail');
      }
      this.log(logs, 'success', `Test run finished in ${out.durationMs}ms`);
      return finish(true, results);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error occurred';
      this.log(logs, 'error', `Test run failed: ${message}`);
      return finish(false, {}, message);
    }
  }
}
