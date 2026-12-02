import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { AlertCircle, Check, Crown, RefreshCw, Star } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import {
  SALES_MAILTO,
  CURRENCIES,
  CURRENCY_NOTE,
  annualTotal,
  formatMoney,
  isFree,
  monthlyPrice,
  planHighlights,
  planLimits,
  usePublicPlans,
  type BillingCycle,
} from './pricingUtils';

/** Plan cards for the landing page: plans come from GET /api/plans, currency switcher and billing toggle included. */
export const PricingSection: React.FC<{ showCompareLink?: boolean }> = ({ showCompareLink = true }) => {
  const navigate = useNavigate();
  const { plans, state, reload } = usePublicPlans();
  const [currencyCode, setCurrencyCode] = useState('USD');
  const [cycle, setCycle] = useState<BillingCycle>('monthly');
  const currency = CURRENCIES.find((c) => c.code === currencyCode) ?? CURRENCIES[0];

  return (
    <section className="bg-gradient-to-b from-background to-muted/20 px-4 py-20" aria-labelledby="pricing-heading">
      <div className="container mx-auto">
        <div className="mx-auto mb-12 max-w-2xl text-center">
          <h2 id="pricing-heading" className="mb-4 text-3xl font-semibold tracking-tight md:text-4xl">Simple, transparent pricing</h2>
          <p className="text-lg text-muted-foreground">
            Start on the free plan and move up when you need more. Self-hosted installs include every feature and do not enforce plan limits.
          </p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-4">
            <ToggleGroup type="single" value={cycle} onValueChange={(v) => v && setCycle(v as BillingCycle)} aria-label="Billing cycle">
              <ToggleGroupItem value="monthly" className="min-h-[44px] px-4">Monthly</ToggleGroupItem>
              <ToggleGroupItem value="annual" className="min-h-[44px] gap-2 px-4">
                Annual <Badge variant="secondary">Save 20%</Badge>
              </ToggleGroupItem>
            </ToggleGroup>
            <div className="flex items-center gap-2">
              <label htmlFor="pricing-currency" className="text-sm font-medium">Currency</label>
              <Select value={currencyCode} onValueChange={setCurrencyCode}>
                <SelectTrigger id="pricing-currency" className="h-11 w-48">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CURRENCIES.map((c) => (
                    <SelectItem key={c.code} value={c.code}>{c.symbol} {c.name} ({c.code})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
        </div>

        {state === 'loading' && (
          <div className="mx-auto grid max-w-7xl gap-6 md:grid-cols-2 lg:grid-cols-4" aria-busy="true" aria-label="Loading plans">
            {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-96 rounded-xl" />)}
          </div>
        )}

        {state === 'error' && (
          <div role="alert" className="mx-auto flex max-w-xl flex-col items-center gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-8 text-center">
            <AlertCircle className="h-6 w-6 text-destructive" aria-hidden="true" />
            <p className="font-medium">We could not load the plans.</p>
            <p className="text-sm text-muted-foreground">Check your connection and try again.</p>
            <Button variant="outline" className="min-h-[44px]" onClick={() => void reload()}>
              <RefreshCw className="mr-2 h-4 w-4" aria-hidden="true" />Try again
            </Button>
          </div>
        )}

        {state === 'ready' && plans.length === 0 && (
          <p className="mx-auto max-w-xl rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">No plans are published yet.</p>
        )}

        {state === 'ready' && plans.length > 0 && (
          <div className="mx-auto grid max-w-7xl gap-6 md:grid-cols-2 lg:grid-cols-4">
            {plans.map((plan, index) => {
              const { intro, items } = planHighlights(plan, plans[index - 1]);
              const contact = !!plan.contact_sales;
              return (
                <Card key={plan.id} className={`relative flex flex-col ${plan.is_popular ? 'border-primary shadow-lg ring-1 ring-primary' : ''}`}>
                  {plan.is_popular && (
                    <Badge className="absolute -top-3 left-1/2 -translate-x-1/2 px-3 py-1">
                      <Star className="mr-1 h-3 w-3" aria-hidden="true" />Most popular
                    </Badge>
                  )}
                  <CardHeader className="pb-2 text-center">
                    <CardTitle className="flex items-center justify-center gap-2 text-2xl">
                      {plan.name}
                      {contact && <Crown className="h-5 w-5 text-primary" aria-hidden="true" />}
                    </CardTitle>
                    <div className="py-3">
                      {contact ? (
                        <span className="text-3xl font-semibold">Contact sales</span>
                      ) : isFree(plan) ? (
                        <span className="text-4xl font-semibold">Free</span>
                      ) : (
                        <>
                          <span className="text-4xl font-semibold tabular-nums">{formatMoney(monthlyPrice(plan, cycle, currency), currency)}</span>
                          <span className="text-muted-foreground">/month</span>
                          {cycle === 'annual' && (
                            <p className="mt-1 text-xs text-muted-foreground">Billed {formatMoney(annualTotal(plan, currency), currency)} a year</p>
                          )}
                        </>
                      )}
                    </div>
                    <CardDescription>{plan.description}</CardDescription>
                  </CardHeader>
                  <CardContent className="flex flex-1 flex-col gap-4">
                    <dl className="grid grid-cols-2 gap-y-1 text-sm">
                      {planLimits(plan).map((l) => (
                        <React.Fragment key={l.label}>
                          <dt className="text-muted-foreground">{l.label}</dt>
                          <dd className="text-right font-medium">{l.value}</dd>
                        </React.Fragment>
                      ))}
                    </dl>
                    <div className="flex-1 space-y-2 border-t pt-4">
                      {intro && <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{intro}</p>}
                      <ul className="space-y-2">
                        {items.map((item) => (
                          <li key={item} className="flex items-start gap-2 text-sm">
                            <Check className="mt-0.5 h-4 w-4 shrink-0 text-green-600 dark:text-green-400" aria-hidden="true" />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                    {contact ? (
                      <Button asChild variant="outline" className="mt-2 min-h-[44px] w-full">
                        <a href={SALES_MAILTO}>Contact us</a>
                      </Button>
                    ) : (
                      <Button
                        className="mt-2 min-h-[44px] w-full"
                        variant={plan.is_popular ? 'default' : 'outline'}
                        onClick={() => navigate(`/signup?plan=${plan.id}`)}
                      >
                        {isFree(plan) ? 'Get started free' : `Choose ${plan.name}`}
                      </Button>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}

        <div className="mt-10 space-y-2 text-center text-sm text-muted-foreground">
          <p>{CURRENCY_NOTE}</p>
          {showCompareLink && <p>
            Want the details? <Link to="/pricing" className="font-medium text-primary underline-offset-4 hover:underline">Compare every plan</Link>
          </p>}
        </div>
      </div>
    </section>
  );
};

export default PricingSection;
