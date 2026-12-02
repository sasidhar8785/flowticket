import { useEffect, useCallback, useState } from 'react';
import { useNavigate, useBeforeUnload } from 'react-router';

interface UseUnsavedChangesWarningProps {
  when: boolean; // When to show warning (e.g., isDirty && isEditMode)
  message?: string;
  onNavigate?: () => void; // Callback before navigation
}

interface UseUnsavedChangesWarningReturn {
  showPrompt: boolean;
  setShowPrompt: (show: boolean) => void;
  pendingNavigation: string | null;
  confirmNavigation: () => void;
  cancelNavigation: () => void;
}

export function useUnsavedChangesWarning({
  when,
  message = 'You have unsaved changes. Are you sure you want to leave?',
  onNavigate,
}: UseUnsavedChangesWarningProps): UseUnsavedChangesWarningReturn {
  const navigate = useNavigate();
  const [showPrompt, setShowPrompt] = useState(false);
  const [pendingNavigation, setPendingNavigation] = useState<string | null>(null);

  // Prevent browser refresh/close
  useBeforeUnload(
    useCallback(
      (event) => {
        if (when) {
          event.preventDefault();
          return (event.returnValue = '');
        }
      },
      [when]
    )
  );

  // Intercept all link clicks
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (!when) return;

      let target = e.target as HTMLElement;
      while (target && target !== document.body) {
        // Check for links
        if (target.tagName === 'A' && target.getAttribute('href')) {
          const href = target.getAttribute('href');
          if (href && href.startsWith('/') && !href.startsWith('//')) {
            e.preventDefault();
            e.stopPropagation();
            setPendingNavigation(href);
            setShowPrompt(true);
            return;
          }
        }
        
        // Check for navigation buttons in sidebar/nav
        if (target.tagName === 'BUTTON' || target.getAttribute('role') === 'button') {
          const navParent = target.closest('nav, aside, [role="navigation"]');
          if (navParent) {
            e.preventDefault();
            e.stopPropagation();
            setShowPrompt(true);
            return;
          }
        }
        
        target = target.parentElement as HTMLElement;
      }
    };

    document.addEventListener('click', handleClick, { capture: true });
    return () => document.removeEventListener('click', handleClick, { capture: true });
  }, [when]);

  // Handle browser back/forward
  useEffect(() => {
    const handlePopState = (e: PopStateEvent) => {
      if (when) {
        e.preventDefault();
        window.history.pushState(null, '', window.location.href);
        setPendingNavigation('back');
        setShowPrompt(true);
      }
    };

    window.addEventListener('popstate', handlePopState);
    
    if (when) {
      window.history.pushState(null, '', window.location.href);
    }

    return () => window.removeEventListener('popstate', handlePopState);
  }, [when]);

  const confirmNavigation = useCallback(() => {
    if (onNavigate) {
      onNavigate();
    }
    if (pendingNavigation && pendingNavigation !== 'back') {
      navigate(pendingNavigation);
    } else if (pendingNavigation === 'back') {
      navigate(-1);
    }
    setShowPrompt(false);
    setPendingNavigation(null);
  }, [pendingNavigation, navigate, onNavigate]);

  const cancelNavigation = useCallback(() => {
    setShowPrompt(false);
    setPendingNavigation(null);
  }, []);

  return {
    showPrompt,
    setShowPrompt,
    pendingNavigation,
    confirmNavigation,
    cancelNavigation,
  };
}
