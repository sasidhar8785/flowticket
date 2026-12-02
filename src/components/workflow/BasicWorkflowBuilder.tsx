import React from 'react';
import { SimpleWorkflowBuilder } from './SimpleWorkflowBuilder';

interface BasicWorkflowBuilderProps {
  initialWorkflow?: any;
  onSave: (workflow: any) => void | Promise<void>;
}

/**
 * The compact drag-and-drop list builder (condition, action, notification, escalation). It is the same builder as
 * SimpleWorkflowBuilder with the shorter palette, so both save the same graph and share every fix.
 */
export const BasicWorkflowBuilder: React.FC<BasicWorkflowBuilderProps> = ({ initialWorkflow = null, onSave }) => (
  <SimpleWorkflowBuilder initialWorkflow={initialWorkflow} onSave={onSave} variant="basic" />
);

export default BasicWorkflowBuilder;
