import React, { useEffect } from 'react';
import { Link, useNavigate } from 'react-router';
import { AlertCircle, ArrowLeft, Check, Minus, RefreshCw } from 'lucide-react';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { PricingSection } from '@/components/pricing/PricingSection';
import { SupportPackages } from '@/components/pricing/SupportPackages';
import {
  SALES_MAILTO,
  SUPPORT_EMAIL,
  CURRENCY_NOTE,
  FEATURE_GROUPS,
  FEATURE_LABELS,
  REPO_URL,
  planFeatureSet,
  planLimits,
  usePublicPlans,
} from '@/components/pricing/pricingUtils';

const faqs = [
  {
    q: 'Is FlowTicket free to use?',
    a: 'FlowTicket is open source under the MIT license. If you host it yourself you get every feature and no plan limits are enforced: plan enforcement is off by default (FLOWTICKET_PLAN_ENFORCEMENT).',
  },
  {
    q: 'What do the plans control?',
    a: 'A plan sets the user, ticket, storage and API limits and the feature set of an organization. Limits only apply when plan enforcement is switched on, for example by an operator who runs FlowTicket as a hosted service.',
  },
  {
    q: 'How does annual billing work?',
    a: 'Annual billing is 20% cheaper than paying month by month. The price per month shown is the yearly price divided by 12.',
  },
  {
    q: 'In which currency am I billed?',
    a: 'Prices are set in US dollars. The currency switcher gives an indicative conversion with fixed rates so you can read prices in your own currency.',
  },
  {
    q: 'Can I change plan later?',
    a: 'Yes. Organization admins can see their plan, usage and invoices under Settings, and platform admins can change a plan under Admin, Subscriptions.',
  },
  {
    q: 'How is support priced?',
    a: 'Support is sold separately from hosting and does not depend on the number of users. Community support on GitHub is free. Standard and Priority are monthly packages per installation, and installation, migration and custom work are quoted per project.',
  },
  {
    q: 'Who pays for AI features?',
    a: 'Each organization connects its own AI provider key under Settings. Without a key, FlowTicket uses its built-in rule-based assistant, so AI costs always sit with the organization that uses them.',
  },
  {
    q: 'What does Enterprise include?',
    a: 'Every feature, no user or ticket caps and help with deployment on Docker Compose or Kubernetes. Pricing is agreed individually; open an issue on GitHub to start the conversation.',
  },
];

/** Public pricing page: plans from GET /api/plans, billing toggle, currency switcher, feature comparison and FAQ. */
const PricingComparison: React.FC = () => {
  const navigate = useNavigate();
  const { plans, state, reload } = usePublicPlans();

  useEffect(() => {
    document.title = 'Pricing | FlowTicket';
  }, []);

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="sticky top-0 z-40 border-b bg-background/95 backdrop-blur">
        <div className="container mx-auto flex h-16 items-center justify-between px-4 md:px-6">
          <Link to="/" className="flex min-h-[44px] items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-xs font-semibold text-primary-foreground">FT</span>
            <span className="font-semibold text-foreground">FlowTicket</span>
          </Link>
          <div className="flex items-center gap-2">
            <Button variant="ghost" className="h-11" onClick={() => navigate('/login')}>Sign in</Button>
            <Button className="h-11" onClick={() => navigate('/signup')}>Get started</Button>
          </div>
        </div>
      </header>

      <main>
        <PricingSection showCompareLink={false} />

        <section className="container mx-auto px-4 pb-16 md:px-6" aria-labelledby="compare-heading">
          <div className="mx-auto mb-8 max-w-2xl text-center">
            <h2 id="compare-heading" className="text-2xl font-semibold tracking-tight md:text-3xl">Compare plans</h2>
            <p className="mt-2 text-muted-foreground">Limits and features of every plan. Self-hosted installs include everything.</p>
          </div>

          {state === 'loading' && <Skeleton className="mx-auto h-72 max-w-5xl rounded-xl" />}
          {state === 'error' && (
            <div role="alert" className="mx-auto flex max-w-xl flex-col items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-6 text-center">
              <AlertCircle className="h-5 w-5 text-destructive" aria-hidden="true" />
              <p className="text-sm">We could not load the plan details.</p>
              <Button variant="outline" className="min-h-[44px]" onClick={() => void reload()}>
                <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />Try again
              </Button>
            </div>
          )}
          {state === 'ready' && plans.length > 0 && (
            <div className="relative mx-auto max-w-5xl overflow-x-auto rounded-xl border bg-card">
              <table className="w-full min-w-[640px] text-sm">
                <caption className="sr-only">Feature comparison of FlowTicket plans</caption>
                <thead>
                  <tr className="border-b bg-muted/50">
                    <th scope="col" className="p-4 text-left font-semibold">Plan</th>
                    {plans.map((p) => (
                      <th key={p.id} scope="col" className="p-4 text-center font-semibold">
                        {p.name}
                        {p.is_popular && <Badge className="ml-2" variant="secondary">Popular</Badge>}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr className="bg-muted/30"><th scope="rowgroup" colSpan={plans.length + 1} className="p-3 px-4 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">Limits</th></tr>
                  {planLimits(plans[0]).map((_, i) => (
                    <tr key={i} className="border-b">
                      <th scope="row" className="p-4 text-left font-medium">{planLimits(plans[0])[i].label}</th>
                      {plans.map((p) => <td key={p.id} className="p-4 text-center tabular-nums">{planLimits(p)[i].value}</td>)}
                    </tr>
                  ))}
                  {FEATURE_GROUPS.map((group) => (
                    <React.Fragment key={group.title}>
                      <tr className="bg-muted/30"><th scope="rowgroup" colSpan={plans.length + 1} className="p-3 px-4 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground">{group.title}</th></tr>
                      {group.keys.map((key) => (
                        <tr key={key} className="border-b last:border-0">
                          <th scope="row" className="p-4 text-left font-normal">
                            <span className="font-medium">{FEATURE_LABELS[key].label}</span>
                            <span className="block text-xs text-muted-foreground">{FEATURE_LABELS[key].description}</span>
                          </th>
                          {plans.map((p) => {
                            const has = planFeatureSet(p).has(key);
                            return (
                              <td key={p.id} className="p-4 text-center">
                                {has ? <Check className="mx-auto h-4 w-4 text-green-600 dark:text-green-400" aria-hidden="true" /> : <Minus className="mx-auto h-4 w-4 text-muted-foreground/60" aria-hidden="true" />}
                                <span className="sr-only">{has ? 'Included' : 'Not included'}</span>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="mt-4 text-center text-xs text-muted-foreground">
            Features marked experimental in the project documentation are included where listed, but not yet hardened for production.
          </p>
        </section>

        <SupportPackages contactUrl={SALES_MAILTO} />

        <section className="container mx-auto max-w-3xl px-4 pb-16 md:px-6" aria-labelledby="faq-heading">
          <h2 id="faq-heading" className="mb-6 text-center text-2xl font-semibold tracking-tight md:text-3xl">Questions about pricing</h2>
          <Accordion type="single" collapsible className="rounded-xl border px-4">
            {faqs.map((f, i) => (
              <AccordionItem key={f.q} value={`faq-${i}`}>
                <AccordionTrigger className="min-h-[44px] text-left">{f.q}</AccordionTrigger>
                <AccordionContent className="text-muted-foreground">{f.a}</AccordionContent>
              </AccordionItem>
            ))}
          </Accordion>
        </section>

        <section className="border-t bg-muted/30 py-16 text-center">
          <div className="container mx-auto px-4 md:px-6">
            <h2 className="text-2xl font-semibold tracking-tight md:text-3xl">Ready to try it?</h2>
            <p className="mx-auto mt-3 max-w-xl text-muted-foreground">Create an account in a few minutes, or read the source and self-host it.</p>
            <div className="mt-6 flex flex-col items-center justify-center gap-3 sm:flex-row">
              <Button size="lg" className="h-12 px-8" onClick={() => navigate('/signup')}>Create an account</Button>
              <Button size="lg" variant="outline" className="h-12 px-8" asChild>
                <a href={REPO_URL} target="_blank" rel="noopener noreferrer">View on GitHub</a>
              </Button>
            </div>
            <p className="mt-6 text-xs text-muted-foreground">{CURRENCY_NOTE} Questions? Write to <a className="underline" href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.</p>
          </div>
        </section>
      </main>
    </div>
  );
};

export default PricingComparison;
