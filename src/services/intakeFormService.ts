import { API_BASE_URL } from '@/lib/api-client';

/**
 * Public "Submit a request" form (no login). The unguessable token in the address selects the tenant's form; the server
 * hands out a short-lived form session with the definition and checks it again on submit (backend-ex integration-engine,
 * docs/guides/INTAKE_CHANNELS.md). Plain fetch on purpose: this page must never send a session token or tenant header.
 */

export interface PublicFormField {
  name: string;
  label: string;
  required: boolean;
  type: 'text' | 'textarea' | 'number' | 'email' | 'date' | 'select';
  options: string[];
}

/** Attachment rules of one public form (the server also checks every file's real content). */
export interface PublicFormAttachments {
  enabled: boolean;
  maxFiles?: number;
  maxFileBytes?: number;
  /** allowed extensions without the dot */
  extensions?: string[];
  summary?: string;
}

export interface PublicForm {
  title: string;
  intro: string;
  submitLabel: string;
  successMessage: string;
  askName: boolean;
  askPriority: boolean;
  askCategory: boolean;
  categories: string[];
  customFields: PublicFormField[];
  attachments?: PublicFormAttachments;
}

export interface PublicFormDefinition {
  form: PublicForm;
  session: string;
}

export interface FormAnswers {
  name: string;
  email: string;
  subject: string;
  description: string;
  category: string;
  priority: string;
  custom_fields: Record<string, string>;
  /** Honeypot: people never see this field. */
  website: string;
}

/** A file the server refused, by position in the list that was sent. */
export interface FileError {
  index: number;
  name: string;
  message: string;
}

export interface SubmitResult {
  reference: string;
  attachments?: { stored: number; skipped: { name: string; reason: string }[] };
}

export class IntakeFormError extends Error {
  constructor(
    message: string,
    public readonly kind: 'not_found' | 'forbidden' | 'invalid' | 'session' | 'rate_limited' | 'unavailable' | 'network' | 'attachments',
    public readonly fields: Record<string, string> = {},
    public readonly fileErrors: FileError[] = []
  ) {
    super(message);
    this.name = 'IntakeFormError';
  }
}

const url = (token: string) => `${API_BASE_URL}/api/inbound/forms/${encodeURIComponent(token)}`;

async function read(response: Response): Promise<Record<string, any>> {
  try {
    return await response.json();
  } catch {
    return {};
  }
}

function fail(response: Response, body: Record<string, any>): never {
  const message = typeof body.error === 'string' ? body.error : '';
  if (response.status === 404) throw new IntakeFormError('This form is not available. The link may have changed.', 'not_found');
  if (response.status === 403) throw new IntakeFormError('This form cannot be used from this website.', 'forbidden');
  if (response.status === 429) throw new IntakeFormError(message || 'Too many requests. Please try again a little later.', 'rate_limited');
  if (response.status === 400 && body.code === 'SESSION') throw new IntakeFormError(message || 'Please try again.', 'session');
  if (response.status === 400 && body.code === 'INVALID') throw new IntakeFormError(message || 'Please check your answers.', 'invalid', body.fields || {}, Array.isArray(body.fileErrors) ? body.fileErrors : []);
  if (body.code === 'ATTACHMENT_LIMIT' || body.code === 'ATTACHMENTS_OFF') throw new IntakeFormError(message || 'The files could not be sent.', 'attachments');
  if (response.status === 413) throw new IntakeFormError(message || 'The files are too large.', 'attachments');
  throw new IntakeFormError(message || 'Something went wrong. Please try again in a minute.', 'unavailable');
}

export const intakeFormService = {
  async load(token: string): Promise<PublicFormDefinition> {
    let response: Response;
    try {
      response = await fetch(url(token), { method: 'GET', headers: { Accept: 'application/json' }, credentials: 'omit' });
    } catch {
      throw new IntakeFormError('We could not reach the server. Check your connection and try again.', 'network');
    }
    const body = await read(response);
    if (!response.ok || !body.form || !body.session) fail(response, body);
    return { form: body.form as PublicForm, session: body.session as string };
  },

  /** Sends the answers (and optional files) and returns the ticket reference. Files go as multipart so the browser can report progress. */
  async submit(token: string, session: string, answers: FormAnswers, files: File[] = [], onProgress?: (fraction: number) => void): Promise<SubmitResult> {
    const result = (response: Response, body: Record<string, any>): SubmitResult => {
      if (!response.ok || !body.reference) fail(response, body);
      return { reference: String(body.reference), ...(body.attachments ? { attachments: body.attachments } : {}) };
    };
    if (files.length === 0) {
      let response: Response;
      try {
        response = await fetch(url(token), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          credentials: 'omit',
          body: JSON.stringify({ ...answers, session }),
        });
      } catch {
        throw new IntakeFormError('We could not reach the server. Your answers are still here: try again.', 'network');
      }
      return result(response, await read(response));
    }

    const data = new FormData();
    for (const [key, value] of Object.entries({ ...answers, session })) {
      if (key === 'custom_fields') data.append(key, JSON.stringify(value));
      else data.append(key, String(value ?? ''));
    }
    for (const file of files) data.append('files', file, file.name);
    return new Promise<SubmitResult>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', url(token));
      xhr.setRequestHeader('Accept', 'application/json');
      xhr.withCredentials = false;
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && onProgress) onProgress(Math.min(1, event.loaded / event.total));
      };
      xhr.onerror = () => reject(new IntakeFormError('We could not reach the server. Your answers and files are still here: try again.', 'network'));
      xhr.ontimeout = xhr.onerror;
      xhr.onload = () => {
        let body: Record<string, any> = {};
        try {
          body = JSON.parse(xhr.responseText);
        } catch {
          body = {};
        }
        try {
          resolve(result({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status } as Response, body));
        } catch (error) {
          reject(error);
        }
      };
      xhr.timeout = 10 * 60 * 1000;
      xhr.send(data);
    });
  },
};
