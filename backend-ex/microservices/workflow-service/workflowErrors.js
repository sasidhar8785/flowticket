/** Errors shared by the workflow action modules (kept in their own file so the modules do not import each other in a cycle). */

export class ActionError extends Error {
  constructor(message, code = 'ACTION_FAILED') {
    super(message);
    this.name = 'ActionError';
    this.code = code;
  }
}

export class UnsupportedActionError extends ActionError {
  constructor(message) {
    super(message, 'ACTION_UNSUPPORTED');
    this.name = 'UnsupportedActionError';
  }
}

/** Longest pause the scheduler accepts (one year). */
export const MAX_WAIT_MS = 366 * 24 * 60 * 60 * 1000;

/**
 * Result of a node that pauses the execution until `resumeAtMs` (null = until something else resumes it, e.g. an approval).
 * The graph runner stops at the node, the engine persists a workflow_waits row and the poller resumes it.
 */
export function pausedResult(type, resumeAtMs, extra = {}) {
  const resumeAt = resumeAtMs === null || resumeAtMs === undefined ? null : new Date(resumeAtMs).toISOString();
  return {
    success: true,
    paused: true,
    pause: { type, resumeAt, ...(extra.pause || {}) },
    data: { paused: true, waitType: type, resumeAt, ...(extra.data || {}) },
    message: extra.message || (resumeAt ? `Paused until ${resumeAt}` : 'Paused')
  };
}
