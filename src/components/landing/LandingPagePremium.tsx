import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Button } from '@/components/ui/button';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { CONTACT_URL, REPO_URL } from '@/components/pricing/pricingUtils';
import { Reveal } from '@/components/landing/Reveal';
import { ProductShowcase } from '@/components/landing/ProductShowcase';
import { InterestForm } from '@/components/landing/InterestForm';
import {
  ArrowRight,
  BookOpenCheck,
  Building2,
  Check,
  Copy,
  Database,
  FileClock,
  Fingerprint,
  Github,
  KeyRound,
  Layers,
  Lock,
  Menu,
  Minus,
  PiggyBank,
  Puzzle,
  ScrollText,
  Ticket,
  Unplug,
  Users,
  Workflow,
  X,
  type LucideIcon,
} from 'lucide-react';

interface LandingPageProps {
  onGetStarted?: () => void;
  onSignIn?: () => void;
}

const INSTALL_COMMANDS = `git clone ${REPO_URL}
cd flowticket
./install.sh`;

const navLinks = [
  { href: '#product', label: 'Product' },
  { href: '#capabilities', label: 'Capabilities' },
  { href: '#install', label: 'Self-host' },
  { href: '#compare', label: 'Compare' },
  { href: '#faq', label: 'FAQ' },
  { href: '#interested', label: 'Get updates' },
];

const problems: { icon: LucideIcon; title: string; text: string }[] = [
  {
    icon: PiggyBank,
    title: 'The bill grows with your team',
    text: 'Many help desks charge for every agent, every month. Hire another person, add another approver, and the invoice goes up.',
  },
  {
    icon: Lock,
    title: 'Your history lives in their system',
    text: 'Tickets, workflows and years of resolutions sit in a vendor database. Leaving means exporting what they let you export.',
  },
  {
    icon: Puzzle,
    title: 'The pieces never quite fit',
    text: 'Ticketing in one tool, automation in another, assets in a spreadsheet, answers in a wiki. Agents switch tabs all day.',
  },
];

const solutionParts: { icon: LucideIcon; title: string; text: string }[] = [
  { icon: Ticket, title: 'Tickets and SLAs', text: 'Queues, replies, internal notes and response targets.' },
  { icon: Workflow, title: 'Workflow automation', text: 'Routing, approvals and escalation without code.' },
  { icon: Database, title: 'Asset records', text: 'A CMDB that sits next to the tickets it affects.' },
  { icon: BookOpenCheck, title: 'Knowledge base', text: 'Articles for your team and your customers.' },
  { icon: Layers, title: 'Reports and dashboards', text: 'Analytics, saved reports and shareable links.' },
];

const facts: { value: string; label: string }[] = [
  { value: '30', label: 'services behind one gateway' },
  { value: '17', label: 'workflow templates' },
  { value: '16', label: 'integration providers' },
  { value: '4', label: 'roles, from customer to admin' },
  { value: '1', label: 'command to install' },
];

const pillars: { icon: LucideIcon; title: string; promise: string; items: string[] }[] = [
  {
    icon: Ticket,
    title: 'Resolve tickets',
    promise: 'Everything an agent needs, on the ticket.',
    items: [
      'SLA targets with business hours, paused while you wait on the customer',
      'Internal notes next to public replies',
      'Merge duplicates and link related tickets',
      'Canned responses and full-text search',
      'Satisfaction (CSAT) surveys after resolution',
      'Email-to-ticket intake',
    ],
  },
  {
    icon: Workflow,
    title: 'Automate the routine',
    promise: 'Build it visually, or start from a template.',
    items: [
      'A workflow hub with 10 tabs, from a rule builder to a visual canvas',
      '17 ready-made templates',
      'Approvals and scheduled runs',
      'Webhook and API triggers',
      'Escalation levels L1 to L4',
    ],
  },
  {
    icon: Database,
    title: 'Connect your estate',
    promise: 'Assets, tools and data in one place.',
    items: [
      'CMDB with relationships, a service map and an impact view',
      'Azure, AWS and Google Cloud sync',
      '16 integration providers, including Slack, Teams, GitHub, Jira and PagerDuty',
      'Import and export as CSV, XLSX or JSON, with a dry run',
      'Inbound and outbound webhooks, and API keys',
    ],
  },
  {
    icon: Layers,
    title: 'Learn and share',
    promise: 'Know what is happening, and write it down once.',
    items: [
      'Analytics, a dashboard builder, and saved or shared reports',
      'A calendar for the work ahead',
      'Knowledge base with search',
      'Built-in help and docs',
      'An in-app assistant that works without an LLM key',
    ],
  },
];

const ownership: { icon: LucideIcon; title: string; text: string }[] = [
  {
    icon: Database,
    title: 'You own the data',
    text: 'Tickets live in your PostgreSQL database and files in your own volume. Back up and restore with ./install.sh backup and ./install.sh restore.',
  },
  {
    icon: PiggyBank,
    title: 'No seat fees',
    text: 'FlowTicket is MIT licensed. Add as many agents as you like. Self-hosted installs have no plan limits by default.',
  },
  {
    icon: Unplug,
    title: 'Built to be extended',
    text: 'Read the source, change it, and connect it to the rest of your stack with API keys and inbound and outbound webhooks.',
  },
];

type Cell = string;
const comparison: { topic: string; flowticket: Cell; saas: Cell }[] = [
  { topic: 'License', flowticket: 'Open source, MIT', saas: 'Proprietary' },
  { topic: 'Where your data lives', flowticket: 'On infrastructure you control', saas: "In the vendor's cloud" },
  { topic: 'Pricing model', flowticket: 'No seat fees', saas: 'Usually per agent, per month' },
  { topic: 'Source access', flowticket: 'Full source code', saas: 'None' },
  { topic: 'Customization', flowticket: 'Change the code, or use the API and webhooks', saas: 'What the vendor exposes' },
  { topic: 'Getting started', flowticket: 'One command on a server you run', saas: 'Sign up and configure' },
  { topic: 'Who runs it', flowticket: 'You: updates, backups and uptime', saas: 'The vendor' },
  { topic: 'Support', flowticket: 'Community and GitHub issues', saas: 'Often a commercial support plan' },
];

const securityItems: { icon: LucideIcon; title: string; text: string }[] = [
  { icon: Fingerprint, title: 'Two-factor sign-in', text: 'Time-based one-time passwords (TOTP) for every account.' },
  { icon: KeyRound, title: 'Single sign-on', text: 'OpenID Connect for Microsoft Entra ID, Okta, Keycloak and Auth0, set per organization. SAML is not supported.' },
  { icon: Users, title: 'Role-based access', text: 'Four roles: global admin, tenant admin, agent and customer. Unknown roles get the least access.' },
  { icon: Building2, title: 'Tenant isolation', text: 'Run several organizations in one install, with their data kept apart.' },
  { icon: ScrollText, title: 'Audit log', text: 'Administrative actions are recorded so you can see who changed what.' },
  { icon: FileClock, title: 'API keys you control', text: 'Create and revoke keys for integrations instead of sharing passwords.' },
];

const faqs: { q: string; a: React.ReactNode }[] = [
  {
    q: 'Is it really free?',
    a: (
      <>
        Yes. The software is released under the MIT license, with no per-seat fees. Self-hosted installs have no plan limits by default. You pay only for the server you run it on. The{' '}
        <Link to="/pricing" className="font-medium text-primary underline-offset-4 hover:underline">pricing page</Link> lists the plan tiers the software supports.
      </>
    ),
  },
  {
    q: 'What do I need to run it?',
    a: 'Docker with the Compose plugin and about 4 GB of free memory. The installer starts four containers: the web server (nginx), the application with all of its services, PostgreSQL and Redis. Only one port is published, 8080 by default.',
  },
  {
    q: 'Who becomes the administrator?',
    a: 'On a fresh install, the first account you create becomes the administrator. After that, public sign-up is closed and the administrator adds everyone else.',
  },
  {
    q: 'Can my team sign in with our identity provider?',
    a: 'Yes, through OpenID Connect: Microsoft Entra ID, Okta, Keycloak and Auth0 are supported, configured per organization. Two-factor sign-in with an authenticator app is built in. SAML is not supported.',
  },
  {
    q: 'Can I bring my existing data?',
    a: 'Yes. Import tickets, ticket comments, users, CMDB items, knowledge base articles and agent assignments from CSV, Excel (.xlsx) or JSON, up to 25 MB and 50,000 rows per file. A dry run shows what would change before anything is written.',
  },
  {
    q: 'Do I need an AI or LLM key?',
    a: 'No. The in-app assistant answers how-to questions with rule-based matching and needs no key. LLM-backed features are optional, need a provider key, and are experimental.',
  },
  {
    q: 'Is it ready for production?',
    a: (
      <>
        FlowTicket is under active development. It has not been hardened or load-tested for production, so read the security policy and the deployment guide before you expose an instance to the internet, and never serve it over plain HTTP.
      </>
    ),
  },
  {
    q: 'How do I upgrade and back up?',
    a: 'Run ./install.sh --upgrade to pull the latest version and rebuild. Run ./install.sh backup to save a database dump and your uploaded files, and ./install.sh restore to bring them back.',
  },
];

const Eyebrow: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <p className="mb-3 text-sm font-semibold uppercase tracking-wider text-primary">{children}</p>
);

const SectionHeading: React.FC<{ eyebrow: string; title: string; lead?: string }> = ({ eyebrow, title, lead }) => (
  <div className="mx-auto mb-12 max-w-3xl text-center md:mb-16">
    <Eyebrow>{eyebrow}</Eyebrow>
    <h2 className="text-balance text-3xl font-semibold tracking-tight md:text-5xl">{title}</h2>
    {lead && <p className="mt-5 text-lg leading-relaxed text-muted-foreground md:text-xl">{lead}</p>}
  </div>
);

const Section: React.FC<{ id?: string; muted?: boolean; children: React.ReactNode }> = ({ id, muted, children }) => (
  <section id={id} className={`scroll-mt-20 px-5 py-20 md:px-8 md:py-28 ${muted ? 'bg-muted/40' : ''}`}>
    <div className="mx-auto w-full max-w-6xl">{children}</div>
  </section>
);

const IconTile: React.FC<{ icon: LucideIcon }> = ({ icon: Icon }) => (
  <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary/10 text-primary">
    <Icon className="h-5 w-5" aria-hidden="true" />
  </span>
);

const CopyCommand: React.FC = () => {
  const [copied, setCopied] = useState(false);
  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(INSTALL_COMMANDS);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  }, []);
  return (
    <div className="overflow-hidden rounded-2xl border bg-card shadow-lg">
      <div className="flex items-center justify-between border-b bg-muted/50 py-1 pl-4 pr-1">
        <span className="text-sm font-medium text-muted-foreground">Terminal</span>
        <Button variant="ghost" onClick={copy} className="h-11 gap-2 px-3">
          {copied ? <Check className="h-4 w-4" aria-hidden="true" /> : <Copy className="h-4 w-4" aria-hidden="true" />}
          <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
        </Button>
      </div>
      <pre className="overflow-x-auto p-5 font-mono text-[13px] leading-7 sm:text-sm" aria-label="Install commands">
        <code>
          <span className="select-none text-muted-foreground">$ </span>git clone {REPO_URL}{'\n'}
          <span className="select-none text-muted-foreground">$ </span>cd flowticket{'\n'}
          <span className="select-none text-muted-foreground">$ </span>
          <span className="font-semibold text-primary">./install.sh</span>
        </code>
      </pre>
    </div>
  );
};

// Real links (they open in a new tab, are crawlable and resolve without JavaScript); the optional callbacks
// from the route wrapper still run for plain in-app clicks.
const intercept = (handler?: () => void) => (event: React.MouseEvent) => {
  if (handler && !event.metaKey && !event.ctrlKey && !event.shiftKey && event.button === 0) {
    event.preventDefault();
    handler();
  }
};

const GetStarted: React.FC<{ onClick?: () => void; className?: string; variant?: 'default' | 'secondary' }> = ({ onClick, className, variant = 'default' }) => (
  <Button asChild variant={variant} className={className}>
    <Link to="/signup" onClick={intercept(onClick)}>Get started<ArrowRight className="h-4 w-4" aria-hidden="true" /></Link>
  </Button>
);

const GitHubLink: React.FC<{ className?: string }> = ({ className }) => (
  <Button asChild variant="outline" className={className}>
    <a href={REPO_URL} target="_blank" rel="noopener noreferrer"><Github className="h-4 w-4" aria-hidden="true" />View on GitHub</a>
  </Button>
);

export const LandingPagePremium: React.FC<LandingPageProps> = ({ onGetStarted, onSignIn }) => {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const handleScroll = () => setScrolled(window.scrollY > 12);
    handleScroll();
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  return (
    <div className="min-h-screen overflow-x-hidden bg-background text-foreground">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-md focus:bg-background focus:px-4 focus:py-2 focus:ring-2 focus:ring-ring"
      >
        Skip to content
      </a>

      <header className={`fixed inset-x-0 top-0 z-50 transition-colors duration-300 ${scrolled || mobileMenuOpen ? 'border-b bg-background/80 backdrop-blur-xl' : 'bg-transparent'}`}>
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between gap-2 px-5 md:px-8">
          <Link to="/" className="flex min-h-[44px] items-center gap-2.5" aria-label="FlowTicket home">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary text-sm font-bold text-primary-foreground">FT</span>
            <span className="text-lg font-semibold tracking-tight">FlowTicket</span>
          </Link>

          <nav className="hidden items-center gap-1 lg:flex" aria-label="Primary">
            {navLinks.map((l) => (
              <a key={l.href} href={l.href} className="flex min-h-[44px] items-center rounded-lg px-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground">
                {l.label}
              </a>
            ))}
          </nav>

          <div className="flex items-center gap-1 sm:gap-2">
            <Button asChild variant="ghost" className="hidden h-11 sm:inline-flex">
              <Link to="/login" onClick={intercept(onSignIn)}>Sign in</Link>
            </Button>
            <GetStarted onClick={onGetStarted} className="h-11 rounded-full px-5" />
            <Button
              variant="ghost"
              size="icon"
              className="h-11 w-11 lg:hidden"
              aria-label={mobileMenuOpen ? 'Close menu' : 'Open menu'}
              aria-expanded={mobileMenuOpen}
              aria-controls="mobile-nav"
              onClick={() => setMobileMenuOpen((open) => !open)}
            >
              {mobileMenuOpen ? <X className="h-5 w-5" aria-hidden="true" /> : <Menu className="h-5 w-5" aria-hidden="true" />}
            </Button>
          </div>
        </div>

        {mobileMenuOpen && (
          <nav id="mobile-nav" className="border-t bg-background/95 backdrop-blur-xl lg:hidden" aria-label="Mobile">
            <div className="mx-auto flex max-w-6xl flex-col px-5 py-2">
              {navLinks.map((l) => (
                <a key={l.href} href={l.href} onClick={() => setMobileMenuOpen(false)} className="flex min-h-[44px] items-center text-base font-medium text-foreground">
                  {l.label}
                </a>
              ))}
              <Link to="/login" onClick={intercept(onSignIn)} className="flex min-h-[44px] items-center text-base font-medium text-foreground">Sign in</Link>
            </div>
          </nav>
        )}
      </header>

      <main id="main">
        {/* 1. Hero */}
        <section className="relative overflow-hidden px-5 pb-16 pt-32 md:px-8 md:pb-24 md:pt-44">
          <div className="pointer-events-none absolute inset-x-0 top-0 h-[36rem] bg-gradient-to-b from-primary/10 to-transparent" aria-hidden="true" />
          <div className="relative mx-auto w-full max-w-6xl">
            <div className="mx-auto max-w-3xl text-center">
              <p className="mb-6 inline-flex items-center rounded-full border bg-background/70 px-4 py-1.5 text-sm font-medium text-muted-foreground backdrop-blur">
                Open source · MIT license
              </p>
              <h1 className="text-balance text-5xl font-semibold leading-[1.05] tracking-tight md:text-7xl">
                The help desk <span className="text-primary">you own.</span>
              </h1>
              <p className="mx-auto mt-6 max-w-2xl text-pretty text-lg leading-relaxed text-muted-foreground md:text-xl">
                FlowTicket is an open-source service desk with SLAs, workflow automation, a CMDB and a knowledge base. Install it with one command and keep every ticket on your own servers.
              </p>
              <div className="mt-10 flex flex-col items-stretch justify-center gap-3 sm:flex-row sm:items-center">
                <GetStarted onClick={onGetStarted} className="h-12 rounded-full px-7 text-base" />
                <GitHubLink className="h-12 rounded-full px-7 text-base" />
              </div>
              <p className="mt-5 text-sm text-muted-foreground">
                Or <a href="#install" className="font-medium text-primary underline-offset-4 hover:underline">self-host it in one command</a>, or <a href="#interested" className="font-medium text-primary underline-offset-4 hover:underline">tell us you are interested</a>. On a fresh install, the first account becomes the administrator.
              </p>
            </div>

            <Reveal className="mx-auto mt-14 max-w-5xl md:mt-20">
              <div className="overflow-hidden rounded-2xl border bg-card shadow-2xl shadow-primary/15">
                <div className="flex items-center gap-2 border-b bg-muted/50 px-4 py-3" aria-hidden="true">
                  <span className="h-2.5 w-2.5 rounded-full bg-muted-foreground/30" />
                  <span className="h-2.5 w-2.5 rounded-full bg-muted-foreground/30" />
                  <span className="h-2.5 w-2.5 rounded-full bg-muted-foreground/30" />
                </div>
                <img src="/landing/dashboard-light.png" width={1440} height={900} alt="The FlowTicket dashboard in light mode, showing ticket totals, operations health and recent tickets." className="block h-auto w-full dark:hidden" decoding="async" />
                <img src="/landing/dashboard-dark.png" width={1440} height={900} alt="The FlowTicket dashboard in dark mode, showing ticket totals, operations health and recent tickets." className="hidden h-auto w-full dark:block" decoding="async" />
              </div>
            </Reveal>
          </div>
        </section>

        {/* 2. Problem */}
        <Section muted>
          <Reveal>
            <SectionHeading
              eyebrow="The problem"
              title="Help desks should not get more expensive as your team grows"
              lead="Most teams hit the same three walls sooner or later."
            />
          </Reveal>
          <div className="grid gap-5 md:grid-cols-3">
            {problems.map((p, i) => (
              <Reveal key={p.title} delay={i * 80}>
                <div className="h-full rounded-2xl border bg-card p-7">
                  <IconTile icon={p.icon} />
                  <h3 className="mt-5 text-xl font-semibold tracking-tight">{p.title}</h3>
                  <p className="mt-3 leading-relaxed text-muted-foreground">{p.text}</p>
                </div>
              </Reveal>
            ))}
          </div>
        </Section>

        {/* 3. Solution */}
        <Section>
          <Reveal>
            <SectionHeading
              eyebrow="The solution"
              title="One service desk instead of five tools"
              lead="FlowTicket keeps tickets, automation, assets, knowledge and reports in one app on one database, so every part knows about the others."
            />
          </Reveal>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {solutionParts.map((p, i) => (
              <Reveal key={p.title} delay={i * 60}>
                <div className="h-full rounded-2xl border bg-card p-5">
                  <IconTile icon={p.icon} />
                  <h3 className="mt-4 font-semibold">{p.title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{p.text}</p>
                </div>
              </Reveal>
            ))}
          </div>
          <Reveal className="mt-10">
            <dl className="grid grid-cols-2 gap-x-6 gap-y-8 rounded-3xl border bg-muted/40 p-8 text-center md:grid-cols-5 md:p-10">
              {facts.map((f) => (
                <div key={f.label} className="flex flex-col-reverse gap-1.5 last:col-span-2 md:last:col-span-1">
                  <dt className="text-sm text-muted-foreground">{f.label}</dt>
                  <dd className="text-4xl font-semibold tracking-tight text-primary md:text-5xl">{f.value}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-3 text-center text-xs text-muted-foreground">Counted from the code in the repository.</p>
          </Reveal>
        </Section>

        {/* 4. Product */}
        <Section id="product" muted>
          <Reveal>
            <SectionHeading eyebrow="The product" title="See the real thing" lead="These are screenshots of the running app, not mock-ups." />
          </Reveal>
          <Reveal>
            <ProductShowcase />
          </Reveal>
        </Section>

        {/* 5. Capabilities */}
        <Section id="capabilities">
          <Reveal>
            <SectionHeading eyebrow="Capabilities" title="Four things it does well" lead="Each one is built in, not bolted on." />
          </Reveal>
          <div className="grid gap-5 md:grid-cols-2">
            {pillars.map((p, i) => (
              <Reveal key={p.title} delay={(i % 2) * 80}>
                <div className="h-full rounded-3xl border bg-card p-7 md:p-9">
                  <IconTile icon={p.icon} />
                  <h3 className="mt-5 text-2xl font-semibold tracking-tight">{p.title}</h3>
                  <p className="mt-1.5 text-muted-foreground">{p.promise}</p>
                  <ul className="mt-6 space-y-3">
                    {p.items.map((item) => (
                      <li key={item} className="flex gap-3 text-[15px] leading-relaxed">
                        <Check className="mt-1 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </Reveal>
            ))}
          </div>
        </Section>

        {/* 6. How it works */}
        <Section id="install" muted>
          <div className="grid grid-cols-1 items-center gap-12 lg:grid-cols-2 lg:gap-16">
            <Reveal>
              <Eyebrow>How it works</Eyebrow>
              <h2 className="text-balance text-3xl font-semibold tracking-tight md:text-5xl">Install it with one command</h2>
              <p className="mt-5 text-lg leading-relaxed text-muted-foreground">
                You need Docker with the Compose plugin and about 4 GB of free memory. Nothing else is installed on your machine.
              </p>
              <ol className="mt-8 space-y-6">
                {[
                  { n: '1', t: 'Run the installer', d: 'It creates a .env file with freshly generated secrets, builds the images, starts everything and waits until it is healthy.' },
                  { n: '2', t: 'Open the address it prints', d: 'The default is http://localhost:8080. Only that one port is published.' },
                  { n: '3', t: 'Create the first account', d: 'It becomes the administrator. Then invite your team.' },
                ].map((s) => (
                  <li key={s.n} className="flex gap-4">
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground" aria-hidden="true">{s.n}</span>
                    <div>
                      <h3 className="font-semibold">{s.t}</h3>
                      <p className="mt-1 text-muted-foreground">{s.d}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </Reveal>
            <Reveal delay={100}>
              <CopyCommand />
              <p className="mt-4 text-sm leading-relaxed text-muted-foreground">
                What runs: <span className="font-medium text-foreground">web</span> (nginx and the React app), <span className="font-medium text-foreground">app</span> (the gateway and every service), <span className="font-medium text-foreground">postgres</span> and <span className="font-medium text-foreground">redis</span>.
                Prefer Kubernetes? Manifests are in the repository.
              </p>
            </Reveal>
          </div>
        </Section>

        {/* 7. Why open source */}
        <Section>
          <Reveal>
            <SectionHeading eyebrow="Why open source" title="Your help desk, on your terms" lead="Self-hosting is not a limitation here. It is the point." />
          </Reveal>
          <div className="grid gap-5 md:grid-cols-3">
            {ownership.map((o, i) => (
              <Reveal key={o.title} delay={i * 80}>
                <div className="h-full rounded-2xl border bg-card p-7">
                  <IconTile icon={o.icon} />
                  <h3 className="mt-5 text-xl font-semibold tracking-tight">{o.title}</h3>
                  <p className="mt-3 leading-relaxed text-muted-foreground">{o.text}</p>
                </div>
              </Reveal>
            ))}
          </div>
        </Section>

        {/* 8. Comparison */}
        <Section id="compare" muted>
          <Reveal>
            <SectionHeading
              eyebrow="Compare"
              title="FlowTicket and a typical SaaS help desk"
              lead="Different trade-offs for different teams. We list the ones where self-hosting asks more of you."
            />
          </Reveal>
          <Reveal>
            <div className="mx-auto max-w-4xl overflow-hidden rounded-3xl border bg-card">
              <table className="w-full table-fixed border-collapse text-left">
                <caption className="sr-only">FlowTicket compared with a typical SaaS help desk</caption>
                <thead>
                  <tr className="border-b bg-muted/50 text-sm">
                    <th scope="col" className="w-[26%] p-3 font-medium text-muted-foreground md:p-5"><span className="sr-only">Topic</span></th>
                    <th scope="col" className="w-[37%] p-3 font-semibold text-primary md:p-5">FlowTicket</th>
                    <th scope="col" className="w-[37%] p-3 font-semibold text-muted-foreground md:p-5">Typical SaaS</th>
                  </tr>
                </thead>
                <tbody>
                  {comparison.map((row) => (
                    <tr key={row.topic} className="border-b align-top last:border-0">
                      <th scope="row" className="p-3 text-sm font-medium md:p-5 md:text-base">{row.topic}</th>
                      <td className="p-3 text-sm md:p-5 md:text-base">{row.flowticket}</td>
                      <td className="p-3 text-sm text-muted-foreground md:p-5 md:text-base">{row.saas}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mx-auto mt-4 flex max-w-4xl items-start gap-2 text-xs text-muted-foreground">
              <Minus className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              The right column describes typical hosted help desks in general terms. Individual products differ.
            </p>
          </Reveal>
        </Section>

        {/* 9. Security and trust */}
        <Section id="security">
          <Reveal>
            <SectionHeading eyebrow="Security and trust" title="Controls you can check in the code" lead="Open source means you do not have to take our word for it." />
          </Reveal>
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {securityItems.map((s, i) => (
              <Reveal key={s.title} delay={(i % 3) * 70}>
                <div className="h-full rounded-2xl border bg-card p-6">
                  <IconTile icon={s.icon} />
                  <h3 className="mt-4 font-semibold">{s.title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{s.text}</p>
                </div>
              </Reveal>
            ))}
          </div>
        </Section>

        {/* 10. Interest */}
        <Section id="interested">
          <Reveal>
            <SectionHeading
              eyebrow="Stay in the loop"
              title="Interested? Tell us who you are"
              lead="We are building FlowTicket in the open and want to hear from the people who will use it. Leave your details and we will write to you about releases, the hosted service and support."
            />
          </Reveal>
          <Reveal>
            <InterestForm />
          </Reveal>
        </Section>

        {/* 11. FAQ */}
        <Section id="faq" muted>
          <Reveal>
            <SectionHeading eyebrow="FAQ" title="Questions, answered plainly" />
          </Reveal>
          <Reveal>
            <Accordion type="single" collapsible className="mx-auto max-w-3xl rounded-3xl border bg-card px-6 md:px-8">
              {faqs.map((f, i) => (
                <AccordionItem key={f.q} value={`faq-${i}`} className="last:border-b-0">
                  <AccordionTrigger className="min-h-[44px] py-5 text-left text-base font-medium md:text-lg">{f.q}</AccordionTrigger>
                  <AccordionContent className="pb-5 text-base leading-relaxed text-muted-foreground">{f.a}</AccordionContent>
                </AccordionItem>
              ))}
            </Accordion>
          </Reveal>
        </Section>

        {/* 12. Final CTA */}
        <section className="px-5 py-20 md:px-8 md:py-28">
          <Reveal>
            <div className="mx-auto max-w-5xl rounded-[2rem] bg-primary px-6 py-16 text-center text-primary-foreground md:px-16 md:py-24">
              <h2 className="text-balance text-3xl font-semibold tracking-tight md:text-5xl">Run a help desk that is yours</h2>
              <p className="mx-auto mt-5 max-w-xl text-lg text-primary-foreground/85">
                Install it in one command, create the first account and open your first ticket today.
              </p>
              <div className="mt-9 flex flex-col items-stretch justify-center gap-3 sm:flex-row sm:items-center">
                <GetStarted onClick={onGetStarted} variant="secondary" className="h-12 rounded-full px-7 text-base" />
                <Button asChild variant="outline" className="h-12 rounded-full border-primary-foreground/40 bg-transparent px-7 text-base text-primary-foreground hover:bg-primary-foreground/10 hover:text-primary-foreground">
                  <a href={REPO_URL} target="_blank" rel="noopener noreferrer"><Github className="h-4 w-4" aria-hidden="true" />View on GitHub</a>
                </Button>
              </div>
              <p className="mt-6 font-mono text-sm text-primary-foreground/90">./install.sh</p>
            </div>
          </Reveal>
        </section>
      </main>

      <footer className="border-t bg-card px-5 py-14 md:px-8">
        <div className="mx-auto w-full max-w-6xl">
          <div className="mb-10 grid grid-cols-2 gap-8 md:grid-cols-5">
            <div className="col-span-2 md:col-span-1">
              <div className="mb-4 flex items-center gap-2.5">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary text-sm font-bold text-primary-foreground">FT</span>
                <span className="text-lg font-semibold tracking-tight">FlowTicket</span>
              </div>
              <p className="text-sm text-muted-foreground">Open-source, multi-tenant ticketing and ITSM. MIT licensed.</p>
            </div>
            <nav aria-label="Product">
              <h3 className="mb-2 font-semibold">Product</h3>
              <ul className="text-sm text-muted-foreground">
                <li><a href="#product" className="flex min-h-[44px] items-center transition-colors hover:text-foreground">Product</a></li>
                <li><a href="#capabilities" className="flex min-h-[44px] items-center transition-colors hover:text-foreground">Capabilities</a></li>
                <li><Link to="/pricing" className="flex min-h-[44px] items-center transition-colors hover:text-foreground">Pricing</Link></li>
                <li><Link to="/signup" className="flex min-h-[44px] items-center transition-colors hover:text-foreground">Create an account</Link></li>
              </ul>
            </nav>
            <nav aria-label="Resources">
              <h3 className="mb-2 font-semibold">Resources</h3>
              <ul className="text-sm text-muted-foreground">
                <li><a href={`${REPO_URL}/tree/main/docs`} target="_blank" rel="noopener noreferrer" className="flex min-h-[44px] items-center transition-colors hover:text-foreground">Documentation</a></li>
                <li><a href={`${REPO_URL}/tree/main/docs/api`} target="_blank" rel="noopener noreferrer" className="flex min-h-[44px] items-center transition-colors hover:text-foreground">API reference</a></li>
                <li><a href={`${REPO_URL}/blob/main/docs/DEPLOYMENT.md`} target="_blank" rel="noopener noreferrer" className="flex min-h-[44px] items-center transition-colors hover:text-foreground">Deployment guide</a></li>
                <li><Link to="/login" className="flex min-h-[44px] items-center transition-colors hover:text-foreground">Sign in</Link></li>
              </ul>
            </nav>
            <nav aria-label="Community">
              <h3 className="mb-2 font-semibold">Community</h3>
              <ul className="text-sm text-muted-foreground">
                <li><a href={REPO_URL} target="_blank" rel="noopener noreferrer" className="flex min-h-[44px] items-center transition-colors hover:text-foreground">GitHub</a></li>
                <li><a href={CONTACT_URL} target="_blank" rel="noopener noreferrer" className="flex min-h-[44px] items-center transition-colors hover:text-foreground">Report an issue</a></li>
                <li><a href={`${REPO_URL}/blob/main/CONTRIBUTING.md`} target="_blank" rel="noopener noreferrer" className="flex min-h-[44px] items-center transition-colors hover:text-foreground">Contributing</a></li>
                <li><a href={`${REPO_URL}/blob/main/CODE_OF_CONDUCT.md`} target="_blank" rel="noopener noreferrer" className="flex min-h-[44px] items-center transition-colors hover:text-foreground">Code of conduct</a></li>
              </ul>
            </nav>
            <nav aria-label="Legal">
              <h3 className="mb-2 font-semibold">Legal</h3>
              <ul className="text-sm text-muted-foreground">
                <li><Link to="/privacy" className="flex min-h-[44px] items-center transition-colors hover:text-foreground">Privacy policy</Link></li>
                <li><Link to="/terms" className="flex min-h-[44px] items-center transition-colors hover:text-foreground">Terms of service</Link></li>
                <li><Link to="/gdpr" className="flex min-h-[44px] items-center transition-colors hover:text-foreground">GDPR</Link></li>
                <li><a href={`${REPO_URL}/blob/main/SECURITY.md`} target="_blank" rel="noopener noreferrer" className="flex min-h-[44px] items-center transition-colors hover:text-foreground">Security policy</a></li>
              </ul>
            </nav>
          </div>
          <div className="flex flex-col items-center justify-between gap-2 border-t pt-8 text-sm text-muted-foreground md:flex-row">
            <p>© 2025-2026 FlowTicket contributors. Released under the MIT license.</p>
            <p>30 services · PostgreSQL · Redis</p>
          </div>
        </div>
      </footer>
    </div>
  );
};

export default LandingPagePremium;
