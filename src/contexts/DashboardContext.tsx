import React, { createContext, useContext, useReducer, useCallback, useEffect, useRef } from 'react';
import type { Dashboard, DashboardPanel, DashboardVariable, DashboardVersion } from '@/types/dashboard.types';
import { apiClient } from '@/lib/api-client';

interface DashboardState {
  dashboard: Dashboard | null;
  originalDashboard: Dashboard | null;
  isDirty: boolean;
  isLoading: boolean;
  isSaving: boolean;
  isEditMode: boolean;
  selectedPanelId: string | null;
  copiedPanel: DashboardPanel | null;
  history: DashboardVersion[];
  currentHistoryIndex: number;
  variableValues: Record<string, string | string[]>;
  timeRange: { from: string; to: string };
  refreshInterval: number | null;
  isFullscreen: boolean;
  kioskMode: 'off' | 'tv' | 'full';
  error: string | null;
}

type DashboardAction =
  | { type: 'SET_DASHBOARD'; payload: Dashboard }
  | { type: 'UPDATE_DASHBOARD'; payload: Partial<Dashboard> }
  | { type: 'SET_LOADING'; payload: boolean }
  | { type: 'SET_SAVING'; payload: boolean }
  | { type: 'SET_EDIT_MODE'; payload: boolean }
  | { type: 'SELECT_PANEL'; payload: string | null }
  | { type: 'ADD_PANEL'; payload: DashboardPanel }
  | { type: 'UPDATE_PANEL'; payload: { id: string; updates: Partial<DashboardPanel> } }
  | { type: 'DELETE_PANEL'; payload: string }
  | { type: 'DUPLICATE_PANEL'; payload: string }
  | { type: 'COPY_PANEL'; payload: DashboardPanel }
  | { type: 'PASTE_PANEL' }
  | { type: 'UPDATE_LAYOUT'; payload: { i: string; x: number; y: number; w: number; h: number }[] }
  | { type: 'ADD_VARIABLE'; payload: DashboardVariable }
  | { type: 'UPDATE_VARIABLE'; payload: { id: string; updates: Partial<DashboardVariable> } }
  | { type: 'DELETE_VARIABLE'; payload: string }
  | { type: 'SET_VARIABLE_VALUE'; payload: { name: string; value: string | string[] } }
  | { type: 'SET_TIME_RANGE'; payload: { from: string; to: string } }
  | { type: 'SET_REFRESH_INTERVAL'; payload: number | null }
  | { type: 'SET_FULLSCREEN'; payload: boolean }
  | { type: 'SET_KIOSK_MODE'; payload: 'off' | 'tv' | 'full' }
  | { type: 'UNDO' }
  | { type: 'REDO' }
  | { type: 'MARK_SAVED' }
  | { type: 'RESTORE_VERSION'; payload: number }
  | { type: 'SET_ERROR'; payload: string | null };

const initialState: DashboardState = {
  dashboard: null,
  originalDashboard: null,
  isDirty: false,
  isLoading: false,
  isSaving: false,
  isEditMode: false,
  selectedPanelId: null,
  copiedPanel: null,
  history: [],
  currentHistoryIndex: -1,
  variableValues: {},
  timeRange: { from: 'now-24h', to: 'now' },
  refreshInterval: null,
  isFullscreen: false,
  kioskMode: 'off',
  error: null,
};

function dashboardReducer(state: DashboardState, action: DashboardAction): DashboardState {
  switch (action.type) {
    case 'SET_DASHBOARD': {
      const variableValues: Record<string, string | string[]> = {};
      action.payload.variables?.forEach(v => {
        variableValues[v.name] = v.current;
      });
      return {
        ...state,
        dashboard: action.payload,
        originalDashboard: JSON.parse(JSON.stringify(action.payload)),
        isDirty: false,
        variableValues,
        timeRange: action.payload.time || { from: 'now-24h', to: 'now' },
        error: null,
      };
    }

    case 'UPDATE_DASHBOARD':
      if (!state.dashboard) return state;
      return {
        ...state,
        dashboard: { ...state.dashboard, ...action.payload },
        isDirty: true,
      };

    case 'SET_LOADING':
      return { ...state, isLoading: action.payload };

    case 'SET_SAVING':
      return { ...state, isSaving: action.payload };

    case 'SET_EDIT_MODE':
      return { ...state, isEditMode: action.payload };

    case 'SELECT_PANEL':
      return { ...state, selectedPanelId: action.payload };

    case 'ADD_PANEL': {
      if (!state.dashboard) return state;
      return {
        ...state,
        dashboard: {
          ...state.dashboard,
          panels: [...state.dashboard.panels, action.payload],
        },
        isDirty: true,
        selectedPanelId: action.payload.id,
      };
    }

    case 'UPDATE_PANEL': {
      if (!state.dashboard) return state;
      return {
        ...state,
        dashboard: {
          ...state.dashboard,
          panels: state.dashboard.panels.map(p =>
            p.id === action.payload.id ? { ...p, ...action.payload.updates } : p
          ),
        },
        isDirty: true,
      };
    }

    case 'DELETE_PANEL': {
      if (!state.dashboard) return state;
      return {
        ...state,
        dashboard: {
          ...state.dashboard,
          panels: state.dashboard.panels.filter(p => p.id !== action.payload),
        },
        isDirty: true,
        selectedPanelId: state.selectedPanelId === action.payload ? null : state.selectedPanelId,
      };
    }

    case 'DUPLICATE_PANEL': {
      if (!state.dashboard) return state;
      const original = state.dashboard.panels.find(p => p.id === action.payload);
      if (!original) return state;
      
      const duplicate: DashboardPanel = {
        ...JSON.parse(JSON.stringify(original)),
        id: `panel-${Date.now()}`,
        title: `${original.title} (Copy)`,
        gridPos: {
          ...original.gridPos,
          y: original.gridPos.y + original.gridPos.h,
        },
      };
      
      return {
        ...state,
        dashboard: {
          ...state.dashboard,
          panels: [...state.dashboard.panels, duplicate],
        },
        isDirty: true,
        selectedPanelId: duplicate.id,
      };
    }

    case 'COPY_PANEL':
      return { ...state, copiedPanel: JSON.parse(JSON.stringify(action.payload)) };

    case 'PASTE_PANEL': {
      if (!state.dashboard || !state.copiedPanel) return state;
      
      const maxY = Math.max(...state.dashboard.panels.map(p => p.gridPos.y + p.gridPos.h), 0);
      const pasted: DashboardPanel = {
        ...JSON.parse(JSON.stringify(state.copiedPanel)),
        id: `panel-${Date.now()}`,
        title: `${state.copiedPanel.title} (Pasted)`,
        gridPos: {
          ...state.copiedPanel.gridPos,
          x: 0,
          y: maxY,
        },
      };
      
      return {
        ...state,
        dashboard: {
          ...state.dashboard,
          panels: [...state.dashboard.panels, pasted],
        },
        isDirty: true,
        selectedPanelId: pasted.id,
      };
    }

    case 'UPDATE_LAYOUT': {
      if (!state.dashboard) return state;
      const layoutMap = new Map(action.payload.map(l => [l.i, l]));
      return {
        ...state,
        dashboard: {
          ...state.dashboard,
          panels: state.dashboard.panels.map(p => {
            const layout = layoutMap.get(p.id);
            if (layout) {
              return {
                ...p,
                gridPos: { ...p.gridPos, x: layout.x, y: layout.y, w: layout.w, h: layout.h },
              };
            }
            return p;
          }),
        },
        isDirty: true,
      };
    }

    case 'ADD_VARIABLE': {
      if (!state.dashboard) return state;
      return {
        ...state,
        dashboard: {
          ...state.dashboard,
          variables: [...(state.dashboard.variables || []), action.payload],
        },
        variableValues: {
          ...state.variableValues,
          [action.payload.name]: action.payload.current,
        },
        isDirty: true,
      };
    }

    case 'UPDATE_VARIABLE': {
      if (!state.dashboard) return state;
      return {
        ...state,
        dashboard: {
          ...state.dashboard,
          variables: state.dashboard.variables?.map(v =>
            v.id === action.payload.id ? { ...v, ...action.payload.updates } : v
          ),
        },
        isDirty: true,
      };
    }

    case 'DELETE_VARIABLE': {
      if (!state.dashboard) return state;
      const variable = state.dashboard.variables?.find(v => v.id === action.payload);
      const newVariableValues = { ...state.variableValues };
      if (variable) delete newVariableValues[variable.name];
      
      return {
        ...state,
        dashboard: {
          ...state.dashboard,
          variables: state.dashboard.variables?.filter(v => v.id !== action.payload),
        },
        variableValues: newVariableValues,
        isDirty: true,
      };
    }

    case 'SET_VARIABLE_VALUE':
      return {
        ...state,
        variableValues: { ...state.variableValues, [action.payload.name]: action.payload.value },
      };

    case 'SET_TIME_RANGE':
      return { ...state, timeRange: action.payload };

    case 'SET_REFRESH_INTERVAL':
      return { ...state, refreshInterval: action.payload };

    case 'SET_FULLSCREEN':
      return { ...state, isFullscreen: action.payload };

    case 'SET_KIOSK_MODE':
      return { ...state, kioskMode: action.payload };

    case 'MARK_SAVED':
      return {
        ...state,
        isDirty: false,
        originalDashboard: state.dashboard ? JSON.parse(JSON.stringify(state.dashboard)) : null,
      };

    case 'SET_ERROR':
      return { ...state, error: action.payload };

    default:
      return state;
  }
}

interface DashboardContextType extends DashboardState {
  // Dashboard operations
  loadDashboard: (id: string, autoEdit?: boolean) => Promise<void>;
  saveDashboard: () => Promise<void>;
  createDashboard: (title: string, template?: string) => Promise<string>;
  deleteDashboard: (id: string) => Promise<void>;
  
  // Edit mode
  toggleEditMode: () => void;
  setEditMode: (edit: boolean) => void;
  
  // Panel operations
  selectPanel: (id: string | null) => void;
  addPanel: (panel: DashboardPanel) => void;
  updatePanel: (id: string, updates: Partial<DashboardPanel>) => void;
  deletePanel: (id: string) => void;
  duplicatePanel: (id: string) => void;
  copyPanel: (panel: DashboardPanel) => void;
  pastePanel: () => void;
  updateLayout: (layout: { i: string; x: number; y: number; w: number; h: number }[]) => void;
  
  // Variable operations
  addVariable: (variable: DashboardVariable) => void;
  updateVariable: (id: string, updates: Partial<DashboardVariable>) => void;
  deleteVariable: (id: string) => void;
  setVariableValue: (name: string, value: string | string[]) => void;
  
  // Time operations
  setTimeRange: (from: string, to: string) => void;
  setRefreshInterval: (interval: number | null) => void;
  
  // View modes
  toggleFullscreen: () => void;
  setKioskMode: (mode: 'off' | 'tv' | 'full') => void;
  
  // Export/Import
  exportDashboard: () => string;
  importDashboard: (json: string) => void;
  
  // Utils
  getSelectedPanel: () => DashboardPanel | null;
  interpolateVariables: (text: string) => string;
  updateDashboard: (updates: Partial<Dashboard>) => void;
}

const DashboardContext = createContext<DashboardContextType | null>(null);

export function DashboardProvider({ children }: { children: React.ReactNode }) {
  const [state, dispatch] = useReducer(dashboardReducer, initialState);
  const refreshTimerRef = useRef<number | null>(null);
  
  const token = localStorage.getItem('flowticket_auth_token');
  const tenantId = localStorage.getItem('currentTenantId') || '';

  const headers = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${token}`,
    'x-tenant-id': tenantId,
  };

  // Auto-refresh
  useEffect(() => {
    if (refreshTimerRef.current) {
      clearInterval(refreshTimerRef.current);
    }
    
    if (state.refreshInterval && state.refreshInterval > 0) {
      refreshTimerRef.current = window.setInterval(() => {
        // Trigger panel refresh (handled by panels themselves via context)
        window.dispatchEvent(new CustomEvent('dashboard-refresh'));
      }, state.refreshInterval * 1000);
    }
    
    return () => {
      if (refreshTimerRef.current) {
        clearInterval(refreshTimerRef.current);
      }
    };
  }, [state.refreshInterval]);

  const loadDashboard = useCallback(async (id: string, autoEdit = false) => {
    dispatch({ type: 'SET_LOADING', payload: true });
    try {
      const response = await apiClient.fetchRaw(`/api/dashboards/${id}`, { headers });
      const data = await response.json();
      if (data.success) {
        // Map backend API response to frontend Dashboard type
        const apiData = data.data;
        const panels = Array.isArray(apiData.panels) ? apiData.panels : [];
        const normalizedPanels = panels.map((panel: DashboardPanel, index: number) => ({
          ...panel,
          id: panel.id || `panel-${Date.now()}-${index}`,
          gridPos: panel.gridPos || {
            x: (index % 4) * 6,
            y: Math.floor(index / 4) * 4,
            w: 6,
            h: 4,
            minW: 2,
            minH: 2,
          },
          queries: panel.queries || [],
          transformations: panel.transformations || [],
          type: panel.type || 'bar',
          title: panel.title || 'Untitled Panel',
          options: panel.options || {},
          fieldConfig: panel.fieldConfig || { defaults: {}, overrides: [] },
          links: panel.links || [],
        }));
        
        // Map backend to frontend Dashboard type
        const dashboard: Dashboard = {
          id: apiData.id,
          uid: apiData.uid,
          title: apiData.name || apiData.title || 'Untitled',
          name: apiData.name, // Keep for compatibility
          description: apiData.description || '',
          tags: apiData.tags || [],
          panels: normalizedPanels,
          variables: apiData.variables || [],
          time: { from: apiData.time_range || '7d', to: 'now' },
          timePicker: { refresh_intervals: ['5s','10s','30s','1m','5m'], time_options: [] },
          refresh: apiData.auto_refresh ? String(apiData.refresh_interval || 30) : undefined,
          annotations: [],
          links: [],
          editable: true,
          graphTooltip: 0,
          version: apiData.version || 1,
          schemaVersion: 1,
          style: 'dark',
          isPublic: apiData.is_public || false,
          isStarred: apiData.is_favorite || false,
          globalFilters: apiData.global_filters || {},
        };
        
        dispatch({ type: 'SET_DASHBOARD', payload: dashboard });
        
        // Auto-enable edit mode for new/empty dashboards
        if (autoEdit || normalizedPanels.length === 0) {
          dispatch({ type: 'SET_EDIT_MODE', payload: true });
        }
      } else {
        dispatch({ type: 'SET_ERROR', payload: data.error || 'Failed to load dashboard' });
      }
    } catch {
      dispatch({ type: 'SET_ERROR', payload: 'Network error loading dashboard' });
    } finally {
      dispatch({ type: 'SET_LOADING', payload: false });
    }
  }, []);

  const saveDashboard = useCallback(async () => {
    if (!state.dashboard) return;
    dispatch({ type: 'SET_SAVING', payload: true });
    try {
      // Map frontend Dashboard type to backend API format
      const payload = {
        name: state.dashboard.title || state.dashboard.name,
        description: state.dashboard.description,
        panels: state.dashboard.panels,
        global_filters: state.dashboard.globalFilters || {},
        time_range: state.dashboard.time?.from || '7d',
        auto_refresh: !!state.dashboard.refresh,
        refresh_interval: parseInt(state.dashboard.refresh || '0') || null,
        tags: state.dashboard.tags,
        is_public: state.dashboard.isPublic,
      };
      
      const response = await apiClient.fetchRaw(`/api/dashboards/${state.dashboard.id}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify(payload),
      });
      const data = await response.json();
      if (data.success) {
        dispatch({ type: 'MARK_SAVED' });
      } else {
        dispatch({ type: 'SET_ERROR', payload: data.error || 'Failed to save' });
      }
    } catch {
      dispatch({ type: 'SET_ERROR', payload: 'Network error saving dashboard' });
    } finally {
      dispatch({ type: 'SET_SAVING', payload: false });
    }
  }, [state.dashboard]);

  const createDashboard = useCallback(async (title: string, template?: string): Promise<string> => {
    dispatch({ type: 'SET_LOADING', payload: true });
    try {
      const endpoint = template 
        ? `/api/dashboards/from-template/${template}`
        : '/api/dashboards';
      
      const response = await apiClient.fetchRaw(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: title }),
      });
      const data = await response.json();
      if (data.success) {
        return data.data.id;
      }
      throw new Error(data.error || 'Failed to create');
    } finally {
      dispatch({ type: 'SET_LOADING', payload: false });
    }
  }, []);

  const deleteDashboard = useCallback(async (id: string) => {
    const response = await apiClient.fetchRaw(`/api/dashboards/${id}`, { method: 'DELETE', headers });
    if (!response.ok) {
      throw new Error(`Failed to delete dashboard (HTTP ${response.status})`);
    }
  }, []);

  const toggleEditMode = useCallback(() => {
    if (state.isEditMode) {
      // Exiting edit mode - reload dashboard to discard unsaved changes
      if (state.dashboard?.id) {
        loadDashboard(state.dashboard.id);
      }
    }
    dispatch({ type: 'SET_EDIT_MODE', payload: !state.isEditMode });
  }, [state.isEditMode, state.dashboard, loadDashboard]);

  const setEditMode = useCallback((edit: boolean) => {
    dispatch({ type: 'SET_EDIT_MODE', payload: edit });
  }, []);

  const selectPanel = useCallback((id: string | null) => {
    dispatch({ type: 'SELECT_PANEL', payload: id });
  }, []);

  const addPanel = useCallback((panel: DashboardPanel) => {
    dispatch({ type: 'ADD_PANEL', payload: panel });
  }, []);

  const updatePanel = useCallback((id: string, updates: Partial<DashboardPanel>) => {
    dispatch({ type: 'UPDATE_PANEL', payload: { id, updates } });
  }, []);

  const deletePanel = useCallback((id: string) => {
    dispatch({ type: 'DELETE_PANEL', payload: id });
  }, []);

  const duplicatePanel = useCallback((id: string) => {
    dispatch({ type: 'DUPLICATE_PANEL', payload: id });
  }, []);

  const copyPanel = useCallback((panel: DashboardPanel) => {
    dispatch({ type: 'COPY_PANEL', payload: panel });
  }, []);

  const pastePanel = useCallback(() => {
    dispatch({ type: 'PASTE_PANEL' });
  }, []);

  const updateLayout = useCallback((layout: { i: string; x: number; y: number; w: number; h: number }[]) => {
    dispatch({ type: 'UPDATE_LAYOUT', payload: layout });
  }, []);

  const addVariable = useCallback((variable: DashboardVariable) => {
    dispatch({ type: 'ADD_VARIABLE', payload: variable });
  }, []);

  const updateVariable = useCallback((id: string, updates: Partial<DashboardVariable>) => {
    dispatch({ type: 'UPDATE_VARIABLE', payload: { id, updates } });
  }, []);

  const deleteVariable = useCallback((id: string) => {
    dispatch({ type: 'DELETE_VARIABLE', payload: id });
  }, []);

  const setVariableValue = useCallback((name: string, value: string | string[]) => {
    dispatch({ type: 'SET_VARIABLE_VALUE', payload: { name, value } });
  }, []);

  const setTimeRange = useCallback((from: string, to: string) => {
    dispatch({ type: 'SET_TIME_RANGE', payload: { from, to } });
  }, []);

  const setRefreshInterval = useCallback((interval: number | null) => {
    dispatch({ type: 'SET_REFRESH_INTERVAL', payload: interval });
  }, []);

  const toggleFullscreen = useCallback(() => {
    dispatch({ type: 'SET_FULLSCREEN', payload: !state.isFullscreen });
    if (!state.isFullscreen) {
      document.documentElement.requestFullscreen?.();
    } else {
      document.exitFullscreen?.();
    }
  }, [state.isFullscreen]);

  const setKioskMode = useCallback((mode: 'off' | 'tv' | 'full') => {
    dispatch({ type: 'SET_KIOSK_MODE', payload: mode });
  }, []);

  const exportDashboard = useCallback((): string => {
    if (!state.dashboard) return '';
    const exported = {
      __inputs: [],
      __requires: [{ type: 'flowticket', id: 'flowticket-dashboard', name: 'FlowTicket', version: '1.0.0' }],
      dashboard: {
        ...state.dashboard,
        id: undefined,
        createdAt: undefined,
        createdBy: undefined,
        updatedAt: undefined,
        updatedBy: undefined,
      },
    };
    return JSON.stringify(exported, null, 2);
  }, [state.dashboard]);

  const importDashboard = useCallback((json: string) => {
    try {
      const imported = JSON.parse(json);
      const dashboard = imported.dashboard || imported;
      dispatch({ type: 'SET_DASHBOARD', payload: { ...dashboard, id: `imported-${Date.now()}` } });
    } catch {
      dispatch({ type: 'SET_ERROR', payload: 'Invalid dashboard JSON' });
    }
  }, []);

  const getSelectedPanel = useCallback((): DashboardPanel | null => {
    if (!state.dashboard || !state.selectedPanelId) return null;
    return state.dashboard.panels.find(p => p.id === state.selectedPanelId) || null;
  }, [state.dashboard, state.selectedPanelId]);

  const interpolateVariables = useCallback((text: string): string => {
    let result = text;
    Object.entries(state.variableValues).forEach(([name, value]) => {
      const regex = new RegExp(`\\$\\{${name}\\}|\\$${name}`, 'g');
      result = result.replace(regex, Array.isArray(value) ? value.join(',') : value);
    });
    // Time range interpolation
    result = result.replace(/\$__timeFrom/g, state.timeRange.from);
    result = result.replace(/\$__timeTo/g, state.timeRange.to);
    return result;
  }, [state.variableValues, state.timeRange]);

  const updateDashboard = useCallback((updates: Partial<Dashboard>) => {
    dispatch({ type: 'UPDATE_DASHBOARD', payload: updates });
  }, []);

  const value: DashboardContextType = {
    ...state,
    loadDashboard,
    saveDashboard,
    createDashboard,
    deleteDashboard,
    toggleEditMode,
    setEditMode,
    selectPanel,
    addPanel,
    updatePanel,
    deletePanel,
    duplicatePanel,
    copyPanel,
    pastePanel,
    updateLayout,
    addVariable,
    updateVariable,
    deleteVariable,
    setVariableValue,
    setTimeRange,
    setRefreshInterval,
    toggleFullscreen,
    setKioskMode,
    exportDashboard,
    importDashboard,
    getSelectedPanel,
    interpolateVariables,
    updateDashboard,
  };

  return (
    <DashboardContext.Provider value={value}>
      {children}
    </DashboardContext.Provider>
  );
}

export function useDashboard() {
  const context = useContext(DashboardContext);
  if (!context) {
    throw new Error('useDashboard must be used within DashboardProvider');
  }
  return context;
}
