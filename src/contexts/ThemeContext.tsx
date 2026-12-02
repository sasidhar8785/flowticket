import React, { createContext, useContext, useEffect, useState } from 'react';

/** The appearance a person picks. "system" follows the operating system and changes with it. */
type Theme = 'light' | 'dark' | 'system' | 'blue' | 'green' | 'purple' | 'orange' | 'neutral' | 'slate';

const ACCENT_THEMES = ['blue', 'green', 'purple', 'orange', 'neutral', 'slate'] as const;

type ThemeProviderProps = {
  children: React.ReactNode;
  defaultTheme?: Theme;
  storageKey?: string;
};

type ThemeProviderState = {
  theme: Theme;
  /** What is actually shown right now. */
  resolvedTheme: 'light' | 'dark';
  setTheme: (theme: Theme) => void;
  themes: { value: Theme; label: string; description: string }[];
};

const themes = [
  { value: 'light' as Theme, label: 'Light', description: 'Always light' },
  { value: 'dark' as Theme, label: 'Dark', description: 'Always dark' },
  { value: 'system' as Theme, label: 'System', description: 'Match this device' },
  { value: 'blue' as Theme, label: 'Corporate blue', description: 'Light with a deeper blue accent' },
  { value: 'green' as Theme, label: 'Forest green', description: 'Light with a green accent' },
  { value: 'purple' as Theme, label: 'Royal purple', description: 'Light with a purple accent' },
  { value: 'orange' as Theme, label: 'Energy orange', description: 'Light with an orange accent' },
  { value: 'neutral' as Theme, label: 'Neutral gray', description: 'Light and minimal' },
  { value: 'slate' as Theme, label: 'Slate blue', description: 'Light with a slate accent' },
];

const initialState: ThemeProviderState = {
  theme: 'system',
  resolvedTheme: 'light',
  setTheme: () => null,
  themes,
};

const ThemeProviderContext = createContext<ThemeProviderState>(initialState);

const systemPrefersDark = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches;

const readStored = (key: string, fallback: Theme): Theme => {
  try {
    const raw = localStorage.getItem(key);
    if (raw === 'light' || raw === 'dark' || raw === 'system' || (ACCENT_THEMES as readonly string[]).includes(raw ?? '')) return raw as Theme;
    return raw ? 'light' : fallback;
  } catch {
    return fallback;
  }
};

export function ThemeProvider({
  children,
  defaultTheme = 'system',
  storageKey = 'flowticket-theme',
  ...props
}: ThemeProviderProps) {
  const [theme, setThemeState] = useState<Theme>(() => readStored(storageKey, defaultTheme));
  const [prefersDark, setPrefersDark] = useState<boolean>(systemPrefersDark);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setPrefersDark(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  const resolvedTheme: 'light' | 'dark' = theme === 'system' ? (prefersDark ? 'dark' : 'light') : theme === 'dark' ? 'dark' : 'light';

  useEffect(() => {
    const root = window.document.documentElement;
    root.classList.remove('light', 'dark', 'blue', 'green', 'purple', 'orange', 'neutral', 'slate');
    root.classList.add((ACCENT_THEMES as readonly string[]).includes(theme) ? theme : resolvedTheme);
    root.style.colorScheme = resolvedTheme;
  }, [resolvedTheme, theme]);

  const value: ThemeProviderState = {
    theme,
    resolvedTheme,
    setTheme: (next: Theme) => {
      try {
        localStorage.setItem(storageKey, next);
      } catch {
        // private mode: the choice just lasts for this visit
      }
      setThemeState(next);
    },
    themes,
  };

  return (
    <ThemeProviderContext.Provider {...props} value={value}>
      {children}
    </ThemeProviderContext.Provider>
  );
}

export const useTheme = () => {
  const context = useContext(ThemeProviderContext);

  if (context === undefined)
    throw new Error('useTheme must be used within a ThemeProvider');

  return context;
};
