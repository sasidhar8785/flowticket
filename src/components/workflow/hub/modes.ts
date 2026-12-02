import type { BuilderKind } from './definitions';

export type HubTab = 'workflows' | 'templates' | 'basic' | 'visual' | 'unified' | 'advanced' | 'custom-fields' | 'approvals' | 'runs' | 'settings';

export interface BuilderMode { tab: HubTab; mode?: string; label: string }

/** Where each stored builder kind is edited in the Workflows hub. */
export const BUILDER_MODES: Record<BuilderKind, BuilderMode> = {
  basic: { tab: 'basic', mode: 'rules', label: 'Basic builder' },
  steps: { tab: 'basic', mode: 'steps', label: 'Basic builder (step list)' },
  unified: { tab: 'unified', label: 'Unified builder' },
  classic: { tab: 'advanced', mode: 'list', label: 'Advanced builder (full list)' },
  enhanced: { tab: 'advanced', mode: 'designer', label: 'Advanced builder (designer)' },
  'enterprise-canvas': { tab: 'visual', mode: 'enterprise', label: 'Visual canvas (Enterprise)' },
  professional: { tab: 'visual', mode: 'professional', label: 'Visual canvas (Professional)' },
  board: { tab: 'visual', mode: 'studio', label: 'Enterprise studio' },
  template: { tab: 'visual', mode: 'enterprise', label: 'Visual canvas (Enterprise)' }
};

export const HUB_TABS: HubTab[] = ['workflows', 'templates', 'basic', 'visual', 'unified', 'advanced', 'custom-fields', 'approvals', 'runs', 'settings'];
export const isHubTab = (v: string | null): v is HubTab => Boolean(v) && (HUB_TABS as string[]).includes(String(v));
