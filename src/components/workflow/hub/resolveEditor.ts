import { builderOf, graphToChain, type BuilderKind } from './definitions';

export interface ResolvedEditor {
  kind: BuilderKind;
  /** The workflow was made in another builder that cannot show it; it opened in the visual canvas instead. */
  fallback: boolean;
  /** Lists for the linear builders, derived from the graph when the builder's own state was not stored. */
  chain?: NonNullable<ReturnType<typeof graphToChain>>;
}

const SIMPLE_TRIGGER_KEYS = new Set(['scheduleType', 'intervalMinutes']);

/**
 * Which builder opens a stored definition. A workflow opens in the builder that made it; a graph from another
 * source (a template, the API, another builder) opens in the linear builders only when it is a plain
 * trigger -> conditions -> actions row they can represent without losing anything, else in the visual canvas.
 */
export function resolveEditor(definition: any): ResolvedEditor {
  const kind = builderOf(definition);
  const state = definition?.builderState || {};
  const canvas: ResolvedEditor = { kind: 'enterprise-canvas', fallback: true };
  const chain = graphToChain(definition);
  const chainFits = chain && Object.keys(chain.triggerConfig).every((k) => SIMPLE_TRIGGER_KEYS.has(k));

  switch (kind) {
    case 'basic':
      if (Array.isArray(definition?.conditions) && Array.isArray(definition?.actions)) return { kind, fallback: false };
      return chainFits ? { kind: 'unified', fallback: true, chain: chain! } : canvas;
    case 'unified':
      if (Array.isArray(state.steps)) return { kind, fallback: false };
      return chainFits ? { kind, fallback: false, chain: chain! } : canvas;
    case 'steps':
    case 'classic':
      return Array.isArray(state.items) ? { kind, fallback: false } : canvas;
    case 'enhanced':
      return { kind, fallback: false };
    default:
      return { kind, fallback: false };
  }
}
