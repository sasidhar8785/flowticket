import * as React from "react";
import type { ToastActionElement } from "@/components/ui/toast";

const TOAST_LIMIT = 5;

type ToastProps = {
  title?: React.ReactNode;
  description?: React.ReactNode;
  action?: ToastActionElement;
  variant?: "default" | "destructive";
  duration?: number;
  onOpenChange?: (open: boolean) => void;
};

type ToasterToastProps = ToastProps & {
  id: string;
};

interface State {
  toasts: ToasterToastProps[];
}

const actionTypes = {
  ADD_TOAST: "ADD_TOAST",
  REMOVE_TOAST: "REMOVE_TOAST",
} as const;

type ActionType = typeof actionTypes;

type Action =
  | {
      type: ActionType["ADD_TOAST"];
      toast: ToastProps;
    }
  | {
      type: ActionType["REMOVE_TOAST"];
      toastId: string;
    };

let count = 0;

function genId() {
  count = (count + 1) % Number.MAX_VALUE;
  return count.toString();
}

const listeners: ((state: State) => void)[] = [];
let memoryState: State = { toasts: [] };
const timeouts = new Map<string, ReturnType<typeof setTimeout>>();

function dispatch(action: Action) {
  switch (action.type) {
    case "ADD_TOAST": {
      const newToast = { ...action.toast, id: genId() };
      memoryState = {
        ...memoryState,
        toasts: [...memoryState.toasts, newToast].slice(0, TOAST_LIMIT),
      };
      break;
    }
      
    case "REMOVE_TOAST": {
      // Clear any timeout for this toast
      const timeout = timeouts.get(action.toastId);
      if (timeout) {
        clearTimeout(timeout);
        timeouts.delete(action.toastId);
      }
      
      memoryState = {
        ...memoryState,
        toasts: memoryState.toasts.filter((t) => t.id !== action.toastId),
      };
      break;
    }
  }
  
  listeners.forEach((listener) => {
    listener(memoryState);
  });
}

function toast(props: ToastProps) {
  const id = genId();

  const dismiss = () => {
    dispatch({ type: "REMOVE_TOAST", toastId: id });
  };

  // Set default duration if not provided
  const defaultDuration = props.variant === "destructive" ? 8000 : 5000;
  const duration = props.duration !== undefined ? props.duration : defaultDuration;

  dispatch({
    type: "ADD_TOAST",
    toast: {
      ...props,
    } as ToastProps,
  });

  // Set up auto-dismiss if duration > 0
  if (duration > 0) {
    const autoTimeout = setTimeout(() => {
      dismiss();
    }, duration);
    timeouts.set(id, autoTimeout);
  }

  return {
    id,
    dismiss,
  };
}

function useToast() {
  const [state, setState] = React.useState<State>(memoryState);

  React.useEffect(() => {
    listeners.push(setState);
    return () => {
      const index = listeners.indexOf(setState);
      if (index > -1) {
        listeners.splice(index, 1);
      }
    };
  }, [state]);

  return {
    ...state,
    toast,
    dismiss: (toastId?: string) => {
      if (toastId) {
        dispatch({ type: "REMOVE_TOAST", toastId });
      } else {
        // Dismiss all toasts
        memoryState.toasts.forEach((toast) => {
          dispatch({ type: "REMOVE_TOAST", toastId: toast.id });
        });
      }
    },
  };
}

export { useToast, toast };
export type { ToastProps };
