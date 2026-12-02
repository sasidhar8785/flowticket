import React from 'react';
import { Check, Monitor, Moon, Sun } from 'lucide-react';
import { useTheme } from '@/contexts/ThemeContext';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

const icons: Record<string, typeof Sun> = { light: Sun, dark: Moon, system: Monitor };
const SWATCH: Record<string, string> = {
  blue: 'bg-blue-600', green: 'bg-green-600', purple: 'bg-purple-600', orange: 'bg-orange-500', neutral: 'bg-gray-500', slate: 'bg-slate-600',
};

/** Appearance picker: Light, Dark or System first, with the accent colour themes below. */
export function ThemeToggle() {
  const { theme, resolvedTheme, setTheme, themes } = useTheme();
  const CurrentIcon = icons[theme === 'system' ? resolvedTheme : theme] ?? Sun;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="h-11 w-11" aria-label="Appearance">
          <CurrentIcon className="h-5 w-5" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        {themes.filter((o) => icons[o.value]).map((option) => {
          const Icon = icons[option.value];
          return (
            <DropdownMenuItem
              key={option.value}
              onClick={() => setTheme(option.value)}
              className="min-h-[44px] cursor-pointer gap-3"
              aria-checked={theme === option.value}
              role="menuitemradio"
            >
              <Icon className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              <span className="flex-1">{option.label}</span>
              {theme === option.value && <Check className="h-4 w-4 text-primary" aria-hidden="true" />}
            </DropdownMenuItem>
          );
        })}
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Accent colour</DropdownMenuLabel>
        {themes.filter((o) => !icons[o.value]).map((option) => (
          <DropdownMenuItem
            key={option.value}
            onClick={() => setTheme(option.value)}
            className="min-h-[44px] cursor-pointer gap-3"
            aria-checked={theme === option.value}
            role="menuitemradio"
          >
            <span className={`h-3 w-3 rounded-full ${SWATCH[option.value]}`} aria-hidden="true" />
            <span className="flex-1">{option.label}</span>
            {theme === option.value && <Check className="h-4 w-4 text-primary" aria-hidden="true" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
