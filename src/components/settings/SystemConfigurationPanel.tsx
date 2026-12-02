import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { AlertTriangle, ChevronRight, FolderOpen, Layers, Loader2, RotateCcw, Workflow, type LucideIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { toast } from '@/components/common/appToast';
import { useConfirm } from '@/components/common/ConfirmDialog';
import { SettingsError, SettingsLayout, SettingsLoading } from '@/components/settings/SettingsLayout';
import { configurationApi, messageOf, organizationApi, type ConfigurationValue } from '@/services/organizationSettingsService';

interface Area {
  id: string;
  configType: string;
  configKey: string;
  title: string;
  icon: LucideIcon;
  summary: (value: any) => string;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const AREAS: Area[] = [
  {
    id: 'workflow',
    configType: 'status_workflow',
    configKey: 'default',
    title: 'Status workflow',
    icon: Workflow,
    summary: (v) => `${plural(v?.states?.length ?? 0, 'status', 'statuses')} and ${plural(v?.transitions?.length ?? 0, 'allowed move', 'allowed moves')}`,
  },
  {
    id: 'priorities',
    configType: 'priority_levels',
    configKey: 'default',
    title: 'Priority levels',
    icon: AlertTriangle,
    summary: (v) => {
      const list: Array<{ name: string; slaHours?: number }> = v?.priorities ?? [];
      return list.length ? list.map((p) => (p.slaHours ? `${p.name} (${p.slaHours} h)` : p.name)).join(', ') : 'No priority levels';
    },
  },
  {
    id: 'sections',
    configType: 'custom_fields',
    configKey: 'default_sections',
    title: 'Custom field sections',
    icon: Layers,
    summary: (v) => (v?.sections?.length ? (v.sections as Array<{ name: string }>).map((s) => s.name).join(', ') : 'No sections'),
  },
];

const isCustomized = (source: string) => source === 'tenant' || source === 'category';

/**
 * Settings > System configuration: where each ticket configuration comes from (the platform default or your own
 * version, read from the configuration service), with a way to go back to the default. The values themselves are
 * edited in Ticket configuration.
 */
export const SystemConfigurationPanel: React.FC = () => {
  const { confirm, confirmDialog } = useConfirm();
  const [values, setValues] = useState<Record<string, ConfigurationValue> | null>(null);
  const [categories, setCategories] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [resetting, setResetting] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [entries, cats] = await Promise.all([
        Promise.all(AREAS.map(async (a) => [a.id, await configurationApi.get(a.configType, a.configKey)] as const)),
        organizationApi.categories(),
      ]);
      setValues(Object.fromEntries(entries));
      setCategories(cats);
    } catch (e) {
      setError(messageOf(e, "The configuration couldn't be loaded."));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const reset = async (area: Area) => {
    const ok = await confirm({
      title: `Go back to the default ${area.title.toLowerCase()}?`,
      description: 'Your own version is removed and the platform default applies again. Tickets are not changed.',
      confirmLabel: 'Use the default',
      destructive: true,
    });
    if (!ok) return;
    setResetting(area.id);
    try {
      await configurationApi.reset(area.configType, area.configKey);
      toast.success(`${area.title} reset to the default`);
      await load();
    } catch (e) {
      toast.error("Couldn't reset the configuration", messageOf(e, 'Try again in a moment.'));
    } finally {
      setResetting(null);
    }
  };

  return (
    <SettingsLayout title="System configuration" description="See which ticket settings are customized for your organization and which use the platform default.">
      {error ? (
        <SettingsError message={error} onRetry={load} />
      ) : !values ? (
        <SettingsLoading label="Loading configuration…" />
      ) : (
        <>
          <Card>
            <CardContent className="p-0">
              <ul className="divide-y">
                {AREAS.map((area) => {
                  const current = values[area.id];
                  const custom = isCustomized(current?.source ?? '');
                  const Icon = area.icon;
                  return (
                    <li key={area.id} className="flex flex-wrap items-center gap-4 p-4">
                      <Icon className="h-5 w-5 shrink-0 text-primary" aria-hidden={true} />
                      <div className="min-w-0 flex-1 basis-64">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-medium">{area.title}</p>
                          <Badge variant={custom ? 'default' : 'secondary'}>{custom ? 'Customized' : 'Platform default'}</Badge>
                        </div>
                        <p className="truncate text-sm text-muted-foreground">{area.summary(current?.value)}</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {custom && (
                          <Button type="button" variant="ghost" className="min-h-[44px]" disabled={resetting !== null} onClick={() => reset(area)}>
                            {resetting === area.id ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden={true} /> : <RotateCcw className="mr-2 h-4 w-4" aria-hidden={true} />}
                            Use the default
                          </Button>
                        )}
                        <Button asChild variant="outline" className="min-h-[44px]">
                          <Link to="/admin/configuration">
                            Edit
                            <ChevronRight className="ml-1 h-4 w-4" aria-hidden={true} />
                          </Link>
                        </Button>
                      </div>
                    </li>
                  );
                })}
                <li className="flex flex-wrap items-center gap-4 p-4">
                  <FolderOpen className="h-5 w-5 shrink-0 text-primary" aria-hidden={true} />
                  <div className="min-w-0 flex-1 basis-64">
                    <p className="font-medium">Ticket categories</p>
                    <p className="truncate text-sm text-muted-foreground">{categories.length ? categories.join(', ') : 'No categories'}</p>
                  </div>
                  <Button asChild variant="outline" className="min-h-[44px]">
                    <Link to="/settings/categories">
                      Edit
                      <ChevronRight className="ml-1 h-4 w-4" aria-hidden={true} />
                    </Link>
                  </Button>
                </li>
              </ul>
            </CardContent>
          </Card>
        </>
      )}
      {confirmDialog}
    </SettingsLayout>
  );
};

export default SystemConfigurationPanel;
