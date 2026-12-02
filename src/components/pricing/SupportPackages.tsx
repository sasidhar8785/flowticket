import React from 'react';
import { Check, Clock, MessageSquare } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { SERVICE_PACKAGES, SUPPORT_PACKAGES } from './supportPackagesData';

interface SupportPackagesProps {
  contactUrl: string;
}

/** Support packages and one-off services, shown on /pricing. Data lives in supportPackagesData.ts. */
export const SupportPackages: React.FC<SupportPackagesProps> = ({ contactUrl }) => (
  <section className="container mx-auto px-4 pb-16 md:px-6" aria-labelledby="support-heading">
    <div className="mb-8 text-center">
      <h2 id="support-heading" className="text-2xl font-semibold tracking-tight md:text-3xl">Support packages</h2>
      <p className="mx-auto mt-3 max-w-2xl text-muted-foreground">
        The software is free. If you want a person to help you run it, choose a support level. Support is sold separately from
        hosting and works the same whether you host FlowTicket yourself or we host it for you.
      </p>
    </div>

    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {SUPPORT_PACKAGES.map((pkg) => (
        <Card key={pkg.id} className={cn('flex flex-col', pkg.popular && 'border-primary shadow-sm')}>
          <CardHeader className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="text-lg">{pkg.name}</CardTitle>
              {pkg.popular && <Badge>Most chosen</Badge>}
            </div>
            <p className="text-sm text-muted-foreground">{pkg.tagline}</p>
            <div>
              <p className="text-3xl font-semibold">
                {pkg.price === null ? 'Custom' : pkg.price === 0 ? 'Free' : `$${pkg.price}`}
              </p>
              <p className="text-xs text-muted-foreground">{pkg.priceNote}</p>
            </div>
          </CardHeader>
          <CardContent className="flex flex-1 flex-col gap-4">
            <dl className="space-y-1 text-sm">
              <div className="flex items-center gap-2">
                <Clock className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <dt className="sr-only">Response time</dt>
                <dd>{pkg.responseTime}</dd>
              </div>
              <div className="flex items-center gap-2">
                <MessageSquare className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <dt className="sr-only">Channel</dt>
                <dd>{pkg.channel}</dd>
              </div>
            </dl>
            <ul className="flex-1 space-y-2 text-sm">
              {pkg.highlights.map((item) => (
                <li key={item} className="flex gap-2">
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
            <Button variant={pkg.popular ? 'default' : 'outline'} className="h-11 w-full" asChild>
              <a href={contactUrl}>
                {pkg.price === 0 ? 'Ask the community' : 'Talk to us'}
              </a>
            </Button>
          </CardContent>
        </Card>
      ))}
    </div>

    <div className="mt-10">
      <h3 className="mb-4 text-center text-xl font-semibold tracking-tight">One-off services</h3>
      <div className="grid gap-4 md:grid-cols-3">
        {SERVICE_PACKAGES.map((service) => (
          <Card key={service.id}>
            <CardContent className="space-y-2 p-5">
              <p className="font-medium">{service.name}</p>
              <p className="text-sm text-muted-foreground">{service.description}</p>
              <p className="text-sm font-semibold">{service.price}</p>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  </section>
);

export default SupportPackages;
