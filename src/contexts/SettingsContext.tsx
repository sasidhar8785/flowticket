import React, { createContext, useContext, useReducer, useEffect } from 'react';
import { apiClient } from '@/lib/api-client';
import { toast } from '@/hooks/use-toast';

interface SettingsState {
  loading: boolean;
  error: string | null;
  hasUnsavedChanges: boolean;
  currentConfig: Record<string, any>;
  originalConfig: Record<string, any>;
  lastSaved: string | null;
}

interface SettingsAction {
  type: 'LOAD_START' | 'LOAD_SUCCESS' | 'LOAD_ERROR' | 'UPDATE_CONFIG' | 'SAVE_SUCCESS' | 'RESET_CONFIG' | 'CLEAR_ERROR';
  payload?: any;
}

interface SettingsContextType {
  state: SettingsState;
  loadConfiguration: (configType: string, category?: string) => Promise<void>;
  updateConfiguration: (key: string, value: any) => void;
  saveConfiguration: (configType: string, category?: string) => Promise<boolean>;
  resetConfiguration: () => void;
  clearError: () => void;
}

const SettingsContext = createContext<SettingsContextType | undefined>(undefined);

const settingsReducer = (state: SettingsState, action: SettingsAction): SettingsState => {
  switch (action.type) {
    case 'LOAD_START':
      return { ...state, loading: true, error: null };
    
    case 'LOAD_SUCCESS':
      return {
        ...state,
        loading: false,
        currentConfig: action.payload,
        originalConfig: action.payload,
        hasUnsavedChanges: false,
        error: null
      };
    
    case 'LOAD_ERROR':
      return { ...state, loading: false, error: action.payload };
    
    case 'UPDATE_CONFIG': {
      const newConfig = { ...state.currentConfig, ...action.payload };
      return {
        ...state,
        currentConfig: newConfig,
        hasUnsavedChanges: JSON.stringify(newConfig) !== JSON.stringify(state.originalConfig)
      };
    }
    
    case 'SAVE_SUCCESS':
      return {
        ...state,
        originalConfig: state.currentConfig,
        hasUnsavedChanges: false,
        lastSaved: new Date().toISOString(),
        error: null
      };
    
    case 'RESET_CONFIG':
      return {
        ...state,
        currentConfig: state.originalConfig,
        hasUnsavedChanges: false
      };
    
    case 'CLEAR_ERROR':
      return { ...state, error: null };
    
    default:
      return state;
  }
};

const initialState: SettingsState = {
  loading: false,
  error: null,
  hasUnsavedChanges: false,
  currentConfig: {},
  originalConfig: {},
  lastSaved: null
};

export const SettingsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [state, dispatch] = useReducer(settingsReducer, initialState);

  const loadConfiguration = async (configType: string, category?: string) => {
    dispatch({ type: 'LOAD_START' });
    
    try {
      const categoryParam = category ? `?category=${encodeURIComponent(category)}` : '';
      const response = await apiClient.request(`/api/configurations/${configType}${categoryParam}`);
      
      if (response.success) {
        // request() already unwrapped {success, data}; only an envelope with `data: null` keeps a `data` key
        dispatch({ type: 'LOAD_SUCCESS', payload: !Array.isArray(response) && response.data !== undefined ? response.data : response });
      } else {
        throw new Error(response.message || 'Failed to load configuration');
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to load configuration';
      dispatch({ type: 'LOAD_ERROR', payload: errorMessage });
      toast({
        title: 'Configuration Load Failed',
        description: errorMessage,
        variant: 'destructive'
      });
    }
  };

  const updateConfiguration = (key: string, value: any) => {
    dispatch({ type: 'UPDATE_CONFIG', payload: { [key]: value } });
  };

  const saveConfiguration = async (configType: string, category?: string): Promise<boolean> => {
    try {
      const endpoint = category 
        ? `/api/configurations/category/${configType}`
        : `/api/configurations/tenant/${configType}`;
      
      const payload = {
        config_key: 'default',
        config_value: state.currentConfig,
        ...(category && { category })
      };

      const response = await apiClient.request(endpoint, {
        method: 'PUT',
        body: JSON.stringify(payload)
      });

      if (response.success) {
        dispatch({ type: 'SAVE_SUCCESS' });
        toast({
          title: 'Configuration Saved',
          description: 'Your changes have been saved successfully.',
          variant: 'default'
        });
        return true;
      } else {
        throw new Error(response.message || 'Failed to save configuration');
      }
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Failed to save configuration';
      toast({
        title: 'Save Failed',
        description: errorMessage,
        variant: 'destructive'
      });
      return false;
    }
  };

  const resetConfiguration = () => {
    dispatch({ type: 'RESET_CONFIG' });
    toast({
      title: 'Configuration Reset',
      description: 'Changes have been reverted to the last saved state.',
      variant: 'default'
    });
  };

  const clearError = () => {
    dispatch({ type: 'CLEAR_ERROR' });
  };

  // Auto-save warning when leaving page with unsaved changes
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (state.hasUnsavedChanges) {
        e.preventDefault();
        e.returnValue = 'You have unsaved changes. Are you sure you want to leave?';
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [state.hasUnsavedChanges]);

  const contextValue: SettingsContextType = {
    state,
    loadConfiguration,
    updateConfiguration,
    saveConfiguration,
    resetConfiguration,
    clearError
  };

  return (
    <SettingsContext.Provider value={contextValue}>
      {children}
    </SettingsContext.Provider>
  );
};

export const useSettings = (): SettingsContextType => {
  const context = useContext(SettingsContext);
  if (!context) {
    throw new Error('useSettings must be used within a SettingsProvider');
  }
  return context;
};

export default SettingsProvider;
