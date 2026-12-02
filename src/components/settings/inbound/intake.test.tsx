import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';
import ConnectYourSystems from './ConnectYourSystems';
import { apiCreateExamples, formEmbedSnippets, methodExamples, signedWebhookExamples } from './intakeExamples';
import SubmitRequest from '@/pages/SubmitRequest';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const overview = {
  encryption: 'configured',
  publicBaseUrl: 'https://help.example.test',
  presets: [],
  methods: [
    { id: 'api', title: 'REST API', summary: 's', status: 'ready', detail: '1 key can create tickets.', tab: 'api' },
    { id: 'webhook', title: 'Webhooks from tools', summary: 's', status: 'partial', detail: 'Every webhook is paused.', tab: 'webhook' },
    { id: 'form', title: 'Web request form', summary: 's', status: 'off', detail: 'No form yet.', tab: 'form' },
    { id: 'email', title: 'E-mail', summary: 's', status: 'off', detail: 'Not turned on.', tab: 'email' },
    { id: 'slack', title: 'Slack /ticket command', summary: 's', status: 'off', detail: 'Not turned on.', tab: 'slack' },
    { id: 'teams', title: 'Microsoft Teams', summary: 's', status: 'off', detail: 'Not turned on.', tab: 'teams' },
    { id: 'mcp', title: 'AI assistants (MCP)', summary: 's', status: 'off', detail: 'No assistant connected.', tab: 'mcp' },
    { id: 'workflow', title: 'Workflow triggers', summary: 's', status: 'off', detail: 'None.', tab: 'workflow' },
  ],
};

vi.mock('@/services/inboundChannelsService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/inboundChannelsService')>();
  return { ...actual, inboundChannelsService: { ...actual.inboundChannelsService, connectOverview: vi.fn(async () => overview) } };
});

describe('examples', () => {
  it('never contain a real secret and use the helpdesk address', () => {
    const all = [
      ...apiCreateExamples('https://help.example.test'),
      ...signedWebhookExamples('https://help.example.test/api/inbound/webhooks/TOKEN'),
      ...Object.values(methodExamples('https://help.example.test')).flat(),
    ];
    expect(all.length).toBeGreaterThan(15);
    for (const e of all) expect(e.code, e.label).not.toMatch(/ft_[0-9a-f]{16}|whsec_/);
    expect(apiCreateExamples('https://help.example.test').map((e) => e.label)).toEqual(['curl', 'Node.js', 'Python', 'PowerShell', 'PHP']);
    expect(apiCreateExamples('https://help.example.test')[0].code).toContain('https://help.example.test/api/tickets');
  });

  it('form embed snippets carry the token and only add data-api when the API is on another address', () => {
    const same = formEmbedSnippets({ appOrigin: 'https://help.example.test', apiBase: 'https://help.example.test', token: 'TOK' });
    expect(same[0].code).toBe('https://help.example.test/submit/TOK');
    expect(same[1].code).toContain('/submit/TOK?embed=1');
    expect(same[2].code).not.toContain('data-api');
    const other = formEmbedSnippets({ appOrigin: 'https://app.example.test', apiBase: 'https://api.example.test', token: 'TOK' });
    expect(other[2].code).toContain('data-api="https://api.example.test"');
  });
});

describe('Connect your systems', () => {
  it('lists all eight ways with their status and opens the right place', async () => {
    const openTab = vi.fn();
    render(<MemoryRouter><ConnectYourSystems nav={{ openTab }} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('method-api')).toBeTruthy());
    expect(screen.getAllByRole('listitem').filter((li) => li.getAttribute('data-testid')?.startsWith('method-'))).toHaveLength(8);
    expect(screen.getByTestId('method-api').getAttribute('data-status')).toBe('ready');
    expect(screen.getByTestId('method-webhook').textContent).toContain('Needs attention');
    expect(screen.getByTestId('method-form').textContent).toContain('Not set up');
    expect(screen.getByText(/1 of 8/)).toBeTruthy();

    await userEvent.click(screen.getByTestId('method-form').querySelector('button')!);
    expect(openTab).toHaveBeenCalledWith('inbound', 'form');
    await userEvent.click(screen.getByTestId('method-mcp').querySelector('button')!);
    expect(openTab).toHaveBeenCalledWith('mcp', undefined);
  });

  it('shows a copyable example per way', async () => {
    render(<MemoryRouter><ConnectYourSystems nav={{ openTab: vi.fn() }} /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId('method-slack')).toBeTruthy());
    const card = screen.getByTestId('method-slack');
    await userEvent.click(Array.from(card.querySelectorAll('button')).find((b) => /Show example/.test(b.textContent || ''))!);
    expect(card.textContent).toContain('/ticket !high');
    expect(card.querySelector('button[aria-label^="Copy"]')).not.toBeNull();
  });
});

describe('public request form', () => {
  const definition = {
    success: true,
    session: 'v1.abcdefgh.1.mac',
    form: {
      title: 'IT help', intro: 'Tell us.', submitLabel: 'Send request', successMessage: 'Thanks, we will be in touch.',
      askName: true, askPriority: false, askCategory: true, categories: ['Hardware', 'Software'], customFields: [],
    },
  };
  const json = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const renderPage = () => render(
    <MemoryRouter initialEntries={['/submit/TOKEN123']}>
      <Routes><Route path="/submit/:token" element={<SubmitRequest />} /></Routes>
    </MemoryRouter>
  );

  it('explains problems before sending, then shows the reference after sending', async () => {
    fetchMock.mockImplementation((_url: string, init?: RequestInit) => (init?.method === 'POST' ? json(201, { success: true, reference: 'TICK-77' }) : json(200, definition)));
    renderPage();
    await screen.findByRole('heading', { name: 'IT help' });

    await userEvent.click(screen.getByRole('button', { name: 'Send request' }));
    expect(await screen.findByText('Please tell us your name.')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1); // nothing was sent

    await userEvent.type(screen.getByLabelText('Your name'), 'Ann');
    await userEvent.type(screen.getByLabelText('Your e-mail address'), 'ann@example.com');
    await userEvent.type(screen.getByLabelText('What do you need help with?'), 'Laptop broken');
    await userEvent.type(screen.getByLabelText('Tell us more'), 'It does not boot at all');
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'Hardware');
    await userEvent.click(screen.getByRole('button', { name: 'Send request' }));

    expect((await screen.findByTestId('ticket-reference')).textContent).toContain('TICK-77');
    expect(screen.getByText('Thanks, we will be in touch.')).toBeTruthy();
    const post = fetchMock.mock.calls.find((c) => (c[1] as RequestInit)?.method === 'POST')!;
    const body = JSON.parse((post[1] as RequestInit).body as string);
    expect(body).toMatchObject({ session: definition.session, email: 'ann@example.com', category: 'Hardware', website: '' });
    expect((post[1] as RequestInit).credentials).toBe('omit');
    expect(JSON.stringify((post[1] as RequestInit).headers)).not.toMatch(/authorization|x-tenant/i);
  });

  it('says plainly when the form does not exist', async () => {
    fetchMock.mockImplementation(() => json(404, { success: false, error: 'Unknown inbound endpoint' }));
    renderPage();
    expect(await screen.findByText('This form is not available')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('offers a retry when the server cannot be reached', async () => {
    fetchMock.mockImplementation(() => Promise.reject(new TypeError('offline')));
    renderPage();
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('shows server side answers next to the fields', async () => {
    fetchMock.mockImplementation((_u: string, init?: RequestInit) =>
      init?.method === 'POST' ? json(400, { success: false, code: 'INVALID', error: 'Please check', fields: { email: 'That e-mail address does not look right.' } }) : json(200, definition));
    renderPage();
    await screen.findByRole('heading', { name: 'IT help' });
    await userEvent.type(screen.getByLabelText('Your name'), 'Ann');
    await userEvent.type(screen.getByLabelText('Your e-mail address'), 'ann@example.com');
    await userEvent.type(screen.getByLabelText('What do you need help with?'), 'Laptop broken');
    await userEvent.type(screen.getByLabelText('Tell us more'), 'It does not boot at all');
    await userEvent.selectOptions(screen.getByLabelText('Category'), 'Software');
    await userEvent.click(screen.getByRole('button', { name: 'Send request' }));
    expect(await screen.findByText('That e-mail address does not look right.')).toBeTruthy();
  });
});

describe('public request form with attachments', () => {
  const definition = {
    success: true,
    session: 'v1.abcdefgh.1.mac',
    form: {
      title: 'IT help', intro: '', submitLabel: 'Send request', successMessage: 'Thanks.',
      askName: false, askPriority: false, askCategory: false, categories: [], customFields: [],
      attachments: { enabled: true, maxFiles: 2, maxFileBytes: 1024 * 1024, extensions: ['png', 'pdf', 'txt', 'log'], summary: 'images (PNG), PDF, text files (TXT, LOG)' },
    },
  };
  const json = (status: number, body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
  let sent: { body: FormData; url: string }[] = [];
  let reply: { status: number; body: unknown } = { status: 201, body: { success: true, reference: 'TICK-88' } };

  class FakeXhr {
    status = 0;
    responseText = '';
    withCredentials = true;
    timeout = 0;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    ontimeout: (() => void) | null = null;
    upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null };
    private url = '';
    open(_method: string, url: string) { this.url = url; }
    setRequestHeader() {}
    send(body: FormData) {
      sent.push({ body, url: this.url });
      this.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 10 });
      this.status = reply.status;
      this.responseText = JSON.stringify(reply.body);
      window.setTimeout(() => this.onload?.(), 0);
    }
  }

  beforeEach(() => {
    sent = [];
    reply = { status: 201, body: { success: true, reference: 'TICK-88' } };
    vi.stubGlobal('fetch', vi.fn(() => json(200, definition)));
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const renderPage = () => render(
    <MemoryRouter initialEntries={['/submit/TOKEN123']}>
      <Routes><Route path="/submit/:token" element={<SubmitRequest />} /></Routes>
    </MemoryRouter>
  );
  const fillIn = async () => {
    await userEvent.type(screen.getByLabelText('Your e-mail address'), 'ann@example.com');
    await userEvent.type(screen.getByLabelText('What do you need help with?'), 'Laptop broken');
    await userEvent.type(screen.getByLabelText('Tell us more'), 'It does not boot at all');
  };
  const fileInput = () => document.querySelector('input[type="file"]') as HTMLInputElement;

  it('offers attachments only when the form allows them, with the limits in plain words', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'IT help' });
    expect(screen.getByRole('button', { name: /Add files/ })).toBeTruthy();
    expect(screen.getByText(/Up to 2 files, 1 MB each/)).toBeTruthy();
    expect(fileInput().getAttribute('accept')).toBe('.png,.pdf,.txt,.log');
  });

  it('explains a refused file next to it, lets the person remove it, and blocks sending until then', async () => {
    renderPage();
    await screen.findByRole('heading', { name: 'IT help' });
    await fillIn();
    await userEvent.upload(fileInput(), [new File(['MZ'], 'setup.exe', { type: 'application/x-msdownload' }), new File(['hello'], 'notes.txt', { type: 'text/plain' })], { applyAccept: false });
    expect(await screen.findByText(/\.exe files aren't supported/)).toBeTruthy();
    expect(screen.getByText('notes.txt')).toBeTruthy();
    const removeExe = screen.getByRole('button', { name: 'Remove setup.exe' });
    expect(removeExe.className).toMatch(/h-11/); // 44 px target

    await userEvent.click(screen.getByRole('button', { name: 'Send request' }));
    expect(await screen.findByText(/Some files cannot be attached/)).toBeTruthy();
    expect(sent).toHaveLength(0);

    await userEvent.click(removeExe);
    expect(screen.queryByText('setup.exe')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Send request' }));
    expect((await screen.findByTestId('ticket-reference')).textContent).toContain('TICK-88');
    const files = sent[0].body.getAll('files') as File[];
    expect(files.map((f) => f.name)).toEqual(['notes.txt']);
    expect(sent[0].body.get('session')).toBe(definition.session);
    expect(sent[0].body.get('email')).toBe('ann@example.com');
  });

  it('shows the server\'s per-file answer on the file and keeps the answers', async () => {
    reply = { status: 400, body: { success: false, code: 'INVALID', error: 'Some files cannot be attached.', fields: {}, fileErrors: [{ index: 0, name: 'notes.txt', message: 'The content isn\'t plain text.' }] } };
    renderPage();
    await screen.findByRole('heading', { name: 'IT help' });
    await fillIn();
    await userEvent.upload(fileInput(), new File(['hello'], 'notes.txt', { type: 'text/plain' }));
    await userEvent.click(screen.getByRole('button', { name: 'Send request' }));
    expect(await screen.findByText("The content isn't plain text.")).toBeTruthy();
    expect((screen.getByLabelText('What do you need help with?') as HTMLInputElement).value).toBe('Laptop broken');
  });

  it('tells the person which files could not be attached after the request was accepted', async () => {
    reply = { status: 201, body: { success: true, reference: 'TICK-90', attachments: { stored: 1, skipped: [{ name: 'big.log', reason: 'There is no room for attachments right now.' }] } } };
    renderPage();
    await screen.findByRole('heading', { name: 'IT help' });
    await fillIn();
    await userEvent.upload(fileInput(), new File(['hello'], 'notes.txt', { type: 'text/plain' }));
    await userEvent.click(screen.getByRole('button', { name: 'Send request' }));
    expect((await screen.findByTestId('ticket-reference')).textContent).toContain('TICK-90');
    expect(screen.getByText(/1 file attached/)).toBeTruthy();
    expect(screen.getByText(/big\.log: There is no room for attachments right now\./)).toBeTruthy();
  });
});
