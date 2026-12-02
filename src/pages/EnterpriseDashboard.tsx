import React, { useEffect, useState, useCallback, useRef } from 'react';
import { useParams, useNavigate, useLocation, useBeforeUnload } from 'react-router';
import { ReactGridLayout, useContainerWidth } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import 'react-resizable/css/styles.css';
import { Plus, Loader2, LayoutGrid, AlertCircle, X, Save, Edit, Monitor } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription, VisuallyHidden } from '@/components/ui/sheet';
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { cn } from '@/lib/utils';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { DashboardProvider, useDashboard } from '@/contexts/DashboardContext';
import { DashboardHeader } from '@/components/dashboard/DashboardHeader';
import { DashboardPanelView } from '@/components/dashboard/DashboardPanelView';
import { PanelEditor } from '@/components/dashboard/PanelEditor';
import { VISUALIZATION_DEFAULTS } from '@/lib/dashboard-schemas';
import type { DashboardPanel, VisualizationType } from '@/types/dashboard.types';

// Type for layout items
interface LayoutItem {
  i: string;
  x: number;
  y: number;
  w: number;
  h: number;
  minW?: number;
  minH?: number;
  maxW?: number;
  maxH?: number;
}

function EnterpriseDashboardContent() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const [searchParams] = React.useState(() => new URLSearchParams(window.location.search));
  const autoEdit = searchParams.get('edit') === 'true';
  const { width: containerWidth, containerRef, mounted } = useContainerWidth();
  const { confirm: confirmAction, confirmDialog } = useConfirm();
  
  const {
    dashboard,
    isLoading,
    error,
    isEditMode,
    selectedPanelId,
    kioskMode,
    isDirty,
    isSaving,
    loadDashboard,
    selectPanel,
    addPanel,
    updatePanel,
    deletePanel,
    duplicatePanel,
    updateLayout,
    setKioskMode,
    toggleEditMode,
    saveDashboard,
  } = useDashboard();

  const [showPanelEditor, setShowPanelEditor] = useState(false);
  const [showNavigationPrompt, setShowNavigationPrompt] = useState(false);
  const [showExitEditPrompt, setShowExitEditPrompt] = useState(false);
  const [pendingNavigation, setPendingNavigation] = useState<string | null>(null);

  // Prevent browser navigation with beforeunload
  useBeforeUnload(
    useCallback(
      (event) => {
        if (isDirty && isEditMode) {
          event.preventDefault();
          return (event.returnValue = '');
        }
      },
      [isDirty, isEditMode]
    )
  );

  // Intercept all Link clicks in the document
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (!isDirty || !isEditMode) return;

      // Check if click is on a link or inside a link
      let target = e.target as HTMLElement;
      while (target && target !== document.body) {
        if (target.tagName === 'A' && target.getAttribute('href')) {
          const href = target.getAttribute('href');
          // Only intercept internal navigation
          if (href && href.startsWith('/') && !href.startsWith('//')) {
            e.preventDefault();
            e.stopPropagation();
            setPendingNavigation(href);
            setShowNavigationPrompt(true);
            return;
          }
        }
        // Also check for buttons that might trigger navigation
        if (target.tagName === 'BUTTON' || target.getAttribute('role') === 'button') {
          // Check if this button is inside a nav/sidebar
          const navParent = target.closest('nav, aside, [role="navigation"]');
          if (navParent) {
            // We can't easily get the destination, so just show warning
            e.preventDefault();
            e.stopPropagation();
            setPendingNavigation(null); // Will just show warning, user needs to click again
            setShowNavigationPrompt(true);
            return;
          }
        }
        target = target.parentElement as HTMLElement;
      }
    };

    // Use capture phase to catch events before they're handled
    document.addEventListener('click', handleClick, { capture: true });
    return () => document.removeEventListener('click', handleClick, { capture: true });
  }, [isDirty, isEditMode]);

  // Handle browser back/forward buttons
  useEffect(() => {
    const handlePopState = (e: PopStateEvent) => {
      if (isDirty && isEditMode) {
        e.preventDefault();
        window.history.pushState(null, '', window.location.href);
        setShowNavigationPrompt(true);
        setPendingNavigation('back');
      }
    };

    window.addEventListener('popstate', handlePopState);
    
    // Push a state to enable popstate detection
    if (isDirty && isEditMode) {
      window.history.pushState(null, '', window.location.href);
    }

    return () => window.removeEventListener('popstate', handlePopState);
  }, [isDirty, isEditMode]);

  // Handle navigation confirmation
  const proceedWithNavigation = () => {
    if (pendingNavigation && pendingNavigation !== 'back') {
      navigate(pendingNavigation);
    } else if (pendingNavigation === 'back') {
      navigate(-1);
    }
    setShowNavigationPrompt(false);
    setPendingNavigation(null);
  };

  const cancelNavigation = () => {
    setShowNavigationPrompt(false);
    setPendingNavigation(null);
  };

  const handleBackNavigation = () => {
    if (isDirty && isEditMode) {
      setPendingNavigation('/dashboards');
      setShowNavigationPrompt(true);
    } else {
      navigate('/dashboards');
    }
  };

  useEffect(() => {
    if (id) {
      loadDashboard(id, autoEdit);
    }
  }, [id, loadDashboard, autoEdit]);

  const handleLayoutChange = useCallback((newLayout: LayoutItem[]) => {
    updateLayout(newLayout.map(l => ({
      i: l.i,
      x: l.x,
      y: l.y,
      w: l.w,
      h: l.h,
    })));
  }, [updateLayout]);

  const handleAddPanel = (type: VisualizationType) => {
    const newPanel: DashboardPanel = {
      id: `panel-${Date.now()}`,
      title: `New ${type} panel`,
      type,
      gridPos: {
        x: 0,
        y: dashboard?.panels.length ? Math.max(...dashboard.panels.map(p => p.gridPos.y + p.gridPos.h)) : 0,
        w: type === 'stat' || type === 'gauge' ? 4 : type === 'table' ? 12 : 6,
        h: type === 'stat' || type === 'gauge' ? 3 : type === 'table' ? 6 : 4,
        minW: 2,
        minH: 2,
      },
      queries: [{
        id: `query-${Date.now()}`,
        dataSource: 'tickets',
        metrics: [{ field: '*', aggregation: 'count', alias: '' }],
        groupBy: type !== 'stat' && type !== 'gauge' ? [{ field: 'status' }] : [],
        filters: [],
      }],
      transformations: [],
      options: VISUALIZATION_DEFAULTS[type] || {},
      fieldConfig: {
        defaults: {},
        overrides: [],
      },
      links: [],
    };
    
    addPanel(newPanel);
    selectPanel(newPanel.id);
    setShowPanelEditor(true);
  };

  const handleEditPanel = (panelId: string) => {
    selectPanel(panelId);
    setShowPanelEditor(true);
  };

  // Warn about unsaved changes on page refresh/navigation
  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty && isEditMode) {
        e.preventDefault();
        // Modern browsers ignore custom messages, show generic warning
        e.returnValue = '';
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [isDirty, isEditMode]);

  const handleExitEdit = () => {
    if (isDirty) {
      setShowExitEditPrompt(true);
    } else {
      toggleEditMode();
    }
  };

  const confirmExitEdit = () => {
    setShowExitEditPrompt(false);
    toggleEditMode();
  };

  const selectedPanel = dashboard?.panels.find(p => p.id === selectedPanelId);

  if (isLoading) {
    return (
      <div role="status" aria-label="Loading dashboard" className="flex items-center justify-center h-[40vh]">
        <Loader2 className="h-8 w-8 animate-spin text-primary" aria-hidden="true" />
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-col items-center justify-center py-16 gap-4">
        <Alert variant="destructive" className="max-w-md">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
        <div className="flex gap-2">
          <Button className="min-h-[44px]" onClick={() => id && loadDashboard(id, autoEdit)}>Try again</Button>
          <Button variant="outline" className="min-h-[44px]" onClick={() => navigate('/dashboards')}>Back to dashboards</Button>
        </div>
      </div>
    );
  }

  if (!dashboard) {
    return (
      <div className="flex flex-col items-center justify-center py-16 gap-4">
        <p className="text-muted-foreground">This dashboard doesn't exist or you don't have access to it.</p>
        <Button className="min-h-[44px]" onClick={() => navigate('/dashboards')}>Back to dashboards</Button>
      </div>
    );
  }

  // Build layout from panels with safe defaults
  const layout: LayoutItem[] = dashboard.panels.map((panel, index) => {
    const gridPos = panel.gridPos || { x: 0, y: index * 4, w: 6, h: 4 };
    return {
      i: panel.id,
      x: gridPos.x ?? 0,
      y: gridPos.y ?? index * 4,
      w: gridPos.w ?? 6,
      h: gridPos.h ?? 4,
      minW: gridPos.minW || 2,
      minH: gridPos.minH || 2,
      maxW: gridPos.maxW,
      maxH: gridPos.maxH,
    };
  });

  const isKiosk = kioskMode !== 'off';

  return (
    <div className={cn('flex flex-col h-[calc(100vh-9rem)] min-h-[480px] bg-background', isKiosk && 'p-0')}>
      {!isKiosk && <DashboardHeader onExitEdit={handleExitEdit} onBack={handleBackNavigation} />}
      
      <div ref={containerRef} className="flex-1 overflow-auto p-4" id="dashboard-grid-container">
        {dashboard.panels.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full gap-4 text-muted-foreground">
            <LayoutGrid className="h-12 w-12" aria-hidden="true" />
            <p className="text-lg">This dashboard is empty</p>
            <p className="text-sm">{isEditMode ? 'Use the Add panel button to add your first panel.' : 'Choose Edit to add panels.'}</p>
          </div>
        ) : mounted && containerWidth > 0 ? (
          <ReactGridLayout
            className="layout"
            layout={layout}
            width={containerWidth}
            gridConfig={{
              cols: 24,
              rowHeight: 30,
              margin: [12, 12] as const,
            }}
            dragConfig={{
              enabled: isEditMode,
            }}
            resizeConfig={{
              enabled: isEditMode,
            }}
            onLayoutChange={handleLayoutChange}
          >
            {dashboard.panels.map(panel => (
              <div key={panel.id} style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
                <DashboardPanelView
                  panel={panel}
                  isEditing={isEditMode}
                  isSelected={selectedPanelId === panel.id}
                  onSelect={() => selectPanel(panel.id)}
                  onEdit={() => handleEditPanel(panel.id)}
                  onDelete={async () => {
                    const ok = await confirmAction({
                      title: `Delete "${panel.title}"?`,
                      description: 'The panel is removed from this dashboard. Save the dashboard to make it permanent.',
                      confirmLabel: 'Delete panel',
                      destructive: true,
                    });
                    if (ok) deletePanel(panel.id);
                  }}
                  onDuplicate={() => duplicatePanel(panel.id)}
                />
              </div>
            ))}
          </ReactGridLayout>
        ) : null}

        {/* Add Panel Button (floating) - only show when NOT in TV mode */}
        {isEditMode && !isKiosk && (
          <div className="fixed bottom-6 right-6">
            <Button
              size="lg"
              className="rounded-full shadow-lg h-14 w-14"
              aria-label="Add panel"
              onClick={() => handleAddPanel('bar')}
            >
              <Plus className="h-6 w-6" aria-hidden="true" />
            </Button>
          </div>
        )}

        {/* TV/Kiosk Mode Floating Control Bar */}
        {isKiosk && (
          <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50">
            <div className="flex items-center gap-2 bg-background/95 backdrop-blur-sm border rounded-full shadow-lg px-4 py-2">
              {/* Edit Mode Toggle in TV Mode */}
              {!isEditMode ? (
                <Button
                  variant="ghost"
                  onClick={toggleEditMode}
                  className="gap-2 min-h-[44px]"
                >
                  <Edit className="h-4 w-4" /> Edit
                </Button>
              ) : (
                <>
                  {/* Add Panel in TV Edit Mode */}
                  <Button
                    variant="ghost"
                    onClick={() => handleAddPanel('bar')}
                    className="gap-2 min-h-[44px]"
                  >
                    <Plus className="h-4 w-4" /> Add panel
                  </Button>
                  
                  {/* Save in TV Edit Mode */}
                  <Button
                    variant="ghost"
                    onClick={saveDashboard}
                    disabled={isSaving || !isDirty}
                    className="gap-2 min-h-[44px]"
                  >
                    <Save className="h-4 w-4" /> {isSaving ? 'Saving…' : 'Save'}
                  </Button>
                  
                  {/* Exit Edit Mode */}
                  <Button
                    variant="ghost"
                    onClick={handleExitEdit}
                    className="gap-2 min-h-[44px]"
                  >
                    <X className="h-4 w-4" /> Exit edit
                  </Button>
                </>
              )}
              
              <div className="w-px h-6 bg-border" />
              
              {/* Exit TV Mode */}
              <Button
                variant="ghost"
                onClick={() => setKioskMode('off')}
                className="gap-2 min-h-[44px]"
              >
                <Monitor className="h-4 w-4" /> Exit TV mode
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Panel Editor Sidebar */}
      <Sheet open={showPanelEditor && isEditMode} onOpenChange={setShowPanelEditor}>
        <SheetContent side="right" className="w-[450px] sm:w-[540px] p-0" hideCloseButton>
          <VisuallyHidden.Root>
            <SheetTitle>Edit panel</SheetTitle>
            <SheetDescription>Change the panel's title, data query and chart options</SheetDescription>
          </VisuallyHidden.Root>
          {selectedPanel && (
            <PanelEditor
              panel={selectedPanel}
              onChange={(updates) => updatePanel(selectedPanel.id, updates)}
              onClose={() => {
                setShowPanelEditor(false);
                selectPanel(null);
              }}
            />
          )}
        </SheetContent>
      </Sheet>

      {/* Unsaved Changes Navigation Warning */}
      <AlertDialog open={showNavigationPrompt} onOpenChange={(open) => {
        if (!open) cancelNavigation();
      }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Leave without saving?</AlertDialogTitle>
            <AlertDialogDescription>
              You have unsaved changes to this dashboard. If you leave now they are lost.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={cancelNavigation}>
              Keep editing
            </AlertDialogCancel>
            <AlertDialogAction onClick={proceedWithNavigation} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              Leave without saving
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {confirmDialog}

      {/* Exit Edit Mode Warning */}
      <AlertDialog open={showExitEditPrompt} onOpenChange={setShowExitEditPrompt}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Exit edit mode?</AlertDialogTitle>
            <AlertDialogDescription>
              You have unsaved changes. Exiting edit mode discards them.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setShowExitEditPrompt(false)}>
              Keep editing
            </AlertDialogCancel>
            <AlertDialogAction onClick={confirmExitEdit} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              Exit without saving
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export default function EnterpriseDashboard() {
  return (
    <DashboardProvider>
      <EnterpriseDashboardContent />
    </DashboardProvider>
  );
}
