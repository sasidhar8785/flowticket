interface SavedWorkflow {
  id: string;
  name: string;
  description: string;
  items: any[];
  connections: any[];
  createdAt: string;
  updatedAt: string;
  version: number;
}

interface WorkflowHistory {
  id: string;
  workflowId: string;
  version: number;
  snapshot: SavedWorkflow;
  createdAt: string;
  action: 'created' | 'updated' | 'executed';
}

interface WorkflowSettings {
  autoSave: boolean;
  gridSnap: boolean;
  showGrid: boolean;
  executionTimeout: number;
  notifications: boolean;
}

const STORAGE_KEYS = {
  workflows: 'workflow_builder_saved_workflows',
  history: 'workflow_builder_history',
  settings: 'workflow_builder_settings'
};

export class WorkflowStorageService {
  static getWorkflows(): SavedWorkflow[] {
    try {
      const stored = localStorage.getItem(STORAGE_KEYS.workflows);
      return stored ? JSON.parse(stored) : [];
    } catch (error) {
      console.error('Error loading workflows:', error);
      return [];
    }
  }

  static saveWorkflow(workflow: Partial<SavedWorkflow>): SavedWorkflow {
    const workflows = this.getWorkflows();
    const now = new Date().toISOString();
    
    let savedWorkflow: SavedWorkflow;
    
    if (workflow.id) {
      // Update existing workflow
      const index = workflows.findIndex(w => w.id === workflow.id);
      if (index >= 0) {
        savedWorkflow = {
          ...workflows[index],
          ...workflow,
          updatedAt: now,
          version: workflows[index].version + 1
        } as SavedWorkflow;
        workflows[index] = savedWorkflow;
      } else {
        // Create new if not found
        savedWorkflow = {
          id: workflow.id,
          name: workflow.name || 'Untitled Workflow',
          description: workflow.description || '',
          items: workflow.items || [],
          connections: workflow.connections || [],
          createdAt: now,
          updatedAt: now,
          version: 1
        };
        workflows.push(savedWorkflow);
      }
    } else {
      // Create new workflow
      savedWorkflow = {
        id: `wf-${Date.now()}`,
        name: workflow.name || 'Untitled Workflow',
        description: workflow.description || '',
        items: workflow.items || [],
        connections: workflow.connections || [],
        createdAt: now,
        updatedAt: now,
        version: 1
      };
      workflows.push(savedWorkflow);
    }

    localStorage.setItem(STORAGE_KEYS.workflows, JSON.stringify(workflows));
    
    // Add to history
    this.addToHistory(savedWorkflow, workflow.id ? 'updated' : 'created');
    
    return savedWorkflow;
  }

  static deleteWorkflow(id: string): void {
    const workflows = this.getWorkflows().filter(w => w.id !== id);
    localStorage.setItem(STORAGE_KEYS.workflows, JSON.stringify(workflows));
    
    // Clean up history
    const history = this.getHistory().filter(h => h.workflowId !== id);
    localStorage.setItem(STORAGE_KEYS.history, JSON.stringify(history));
  }

  static getHistory(): WorkflowHistory[] {
    try {
      const stored = localStorage.getItem(STORAGE_KEYS.history);
      return stored ? JSON.parse(stored) : [];
    } catch (error) {
      console.error('Error loading history:', error);
      return [];
    }
  }

  static addToHistory(workflow: SavedWorkflow, action: WorkflowHistory['action']): void {
    const history = this.getHistory();
    const historyEntry: WorkflowHistory = {
      id: `hist-${Date.now()}`,
      workflowId: workflow.id,
      version: workflow.version,
      snapshot: { ...workflow },
      createdAt: new Date().toISOString(),
      action
    };
    
    history.unshift(historyEntry);
    
    // Keep only last 50 history entries per workflow
    const limitedHistory = history.slice(0, 50);
    localStorage.setItem(STORAGE_KEYS.history, JSON.stringify(limitedHistory));
  }

  static restoreFromHistory(historyId: string): SavedWorkflow | null {
    const history = this.getHistory();
    const entry = history.find(h => h.id === historyId);
    if (entry) {
      return entry.snapshot;
    }
    return null;
  }

  static getSettings(): WorkflowSettings {
    try {
      const stored = localStorage.getItem(STORAGE_KEYS.settings);
      return stored ? JSON.parse(stored) : {
        autoSave: true,
        gridSnap: true,
        showGrid: true,
        executionTimeout: 30000,
        notifications: true
      };
    } catch (error) {
      console.error('Error loading settings:', error);
      return {
        autoSave: true,
        gridSnap: true,
        showGrid: true,
        executionTimeout: 30000,
        notifications: true
      };
    }
  }

  static saveSettings(settings: Partial<WorkflowSettings>): void {
    const currentSettings = this.getSettings();
    const newSettings = { ...currentSettings, ...settings };
    localStorage.setItem(STORAGE_KEYS.settings, JSON.stringify(newSettings));
  }

  static clearAll(): void {
    localStorage.removeItem(STORAGE_KEYS.workflows);
    localStorage.removeItem(STORAGE_KEYS.history);
    localStorage.removeItem(STORAGE_KEYS.settings);
  }
}
