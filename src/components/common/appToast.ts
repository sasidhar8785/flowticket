import { toast as baseToast } from '@/hooks/use-toast';

/**
 * Small helper with a sonner-like API (toast.success / toast.error / toast.info)
 * on top of the app's single toast system (the one rendered by <Toaster /> in App.tsx).
 */
export const toast = {
  success: (title: string, description?: string) => baseToast({ title, description }),
  error: (title: string, description?: string) => baseToast({ title, description, variant: 'destructive' }),
  info: (title: string, description?: string) => baseToast({ title, description }),
  warning: (title: string, description?: string) => baseToast({ title, description }),
};
