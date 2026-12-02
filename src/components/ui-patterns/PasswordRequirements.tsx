import { CheckCircle2, Circle } from 'lucide-react';
import { passwordRules } from '@/lib/validation';
import { cn } from '@/lib/utils';

/** Live password policy hint: each rule turns green as the password meets it. */
export function PasswordRequirements({ password, id, className }: { password: string; id?: string; className?: string }) {
  return (
    <ul id={id} aria-label="Password requirements" className={cn('space-y-1 text-xs', className)}>
      {passwordRules.map((rule) => {
        const ok = rule.test(password);
        const Icon = ok ? CheckCircle2 : Circle;
        return (
          <li key={rule.id} className={cn('flex items-center gap-2', ok ? 'text-green-700 dark:text-green-400' : 'text-muted-foreground')}>
            <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
            <span>
              {rule.label}
              <span className="sr-only">{ok ? ' (met)' : ' (not met yet)'}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
