import React, { createContext, useContext } from 'react';

/**
 * The saved id of the workflow being edited. Canvases wrap their nodes in <WorkflowIdProvider> so nodes that talk
 * to the server about "this workflow" (the webhook trigger shows its signed URL) know which one it is.
 * `undefined` or a "workflow-<timestamp>" placeholder means the workflow was not saved yet.
 */
const WorkflowIdContext = createContext<string | undefined>(undefined);

export const WorkflowIdProvider: React.FC<{ workflowId?: string; children: React.ReactNode }> = ({ workflowId, children }) => (
  <WorkflowIdContext.Provider value={workflowId}>{children}</WorkflowIdContext.Provider>
);

export const useWorkflowId = (): string | undefined => useContext(WorkflowIdContext);
