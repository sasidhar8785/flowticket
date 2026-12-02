import React, { useRef, useState } from 'react';
import { cn } from '@/lib/utils';

interface Screen {
  id: string;
  tab: string;
  title: string;
  text: string;
  file: string;
  width: number;
  height: number;
}

/** Real screenshots of the demo workspace, captured from the running app (public/landing, one file per theme). */
const SCREENS: Screen[] = [
  { id: 'dashboard', tab: 'Dashboard', title: 'See the state of the desk at a glance', text: 'Open tickets, resolution time, SLA health and team capacity on one screen.', file: 'dashboard', width: 1440, height: 900 },
  { id: 'tickets', tab: 'Tickets', title: 'Find and update any ticket', text: 'Quick filters, saved views, import and export, and live updates while you work.', file: 'tickets', width: 1440, height: 900 },
  { id: 'ticket', tab: 'Reply', title: 'Reply in public or keep it internal', text: 'Switch between a customer reply and an internal note, and insert canned responses.', file: 'ticket', width: 1184, height: 630 },
  { id: 'workflows', tab: 'Workflows', title: 'Start from a template', text: '17 ready-made workflows for escalation, SLAs, routing, approvals and more. Each one creates a paused draft you can edit.', file: 'workflows', width: 1440, height: 900 },
  { id: 'cmdb', tab: 'Assets', title: 'Keep assets next to your tickets', text: 'Configuration items, relationships and business services, with Azure, AWS and Google Cloud sync.', file: 'cmdb', width: 1440, height: 900 },
  { id: 'integrations', tab: 'Integrations', title: 'Connect the tools you already use', text: '16 providers across messaging, ticketing, source control, alerting and observability.', file: 'integrations', width: 1440, height: 900 },
];

export const ProductShowcase: React.FC = () => {
  const [active, setActive] = useState(0);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const screen = SCREENS[active];

  const onKeyDown = (event: React.KeyboardEvent) => {
    let next = active;
    if (event.key === 'ArrowRight') next = (active + 1) % SCREENS.length;
    else if (event.key === 'ArrowLeft') next = (active - 1 + SCREENS.length) % SCREENS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = SCREENS.length - 1;
    else return;
    event.preventDefault();
    setActive(next);
    tabRefs.current[next]?.focus();
  };

  return (
    <div>
      <div className="-mx-5 overflow-x-auto px-5 pb-2 md:mx-0 md:overflow-visible md:px-0 md:pb-0">
        <div role="tablist" aria-label="Product screens" onKeyDown={onKeyDown} className="mx-auto flex w-max gap-1 rounded-full border bg-muted/60 p-1 md:w-fit">
          {SCREENS.map((s, i) => (
            <button
              key={s.id}
              ref={(el) => { tabRefs.current[i] = el; }}
              role="tab"
              id={`showcase-tab-${s.id}`}
              aria-selected={i === active}
              aria-controls="showcase-panel"
              tabIndex={i === active ? 0 : -1}
              onClick={() => setActive(i)}
              className={cn(
                'min-h-[44px] whitespace-nowrap rounded-full px-4 text-sm font-medium transition-colors',
                i === active ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {s.tab}
            </button>
          ))}
        </div>
      </div>

      <div id="showcase-panel" role="tabpanel" aria-labelledby={`showcase-tab-${screen.id}`} tabIndex={0} className="mt-8 rounded-3xl focus-visible:outline-offset-4">
        <div className="mx-auto mb-6 max-w-2xl text-center">
          <h3 className="text-xl font-semibold tracking-tight md:text-2xl">{screen.title}</h3>
          <p className="mt-2 text-muted-foreground">{screen.text}</p>
        </div>
        <div className="mx-auto max-w-5xl overflow-hidden rounded-2xl border bg-card shadow-2xl shadow-primary/10">
          <div className="flex items-center gap-2 border-b bg-muted/50 px-4 py-3" aria-hidden="true">
            <span className="h-2.5 w-2.5 rounded-full bg-muted-foreground/30" />
            <span className="h-2.5 w-2.5 rounded-full bg-muted-foreground/30" />
            <span className="h-2.5 w-2.5 rounded-full bg-muted-foreground/30" />
          </div>
          <div className="overflow-x-auto">
          <img
            key={`${screen.id}-light`}
            src={`/landing/${screen.file}-light.png`}
            width={screen.width}
            height={screen.height}
            alt={`${screen.title}. Screenshot of the ${screen.tab.toLowerCase()} screen in light mode.`}
            className="block h-auto w-full min-w-[760px] md:min-w-0 dark:hidden"
            loading="lazy"
            decoding="async"
          />
          <img
            key={`${screen.id}-dark`}
            src={`/landing/${screen.file}-dark.png`}
            width={screen.width}
            height={screen.height}
            alt={`${screen.title}. Screenshot of the ${screen.tab.toLowerCase()} screen in dark mode.`}
            className="hidden h-auto w-full min-w-[760px] md:min-w-0 dark:block"
            loading="lazy"
            decoding="async"
          />
          </div>
        </div>
        <p className="mt-4 text-center text-xs text-muted-foreground">Screenshots of a demo workspace filled with sample data.<span className="md:hidden"> Swipe the screenshot sideways to see more.</span></p>
      </div>
    </div>
  );
};
