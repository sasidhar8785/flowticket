/**
 * HTTP surface of the inbound channels.
 *
 *   publicRouter  (no JWT; the unguessable URL token identifies the tenant, then a signature is verified where the
 *                  sender offers one)
 *     POST /api/inbound/email/sendgrid/:token    SendGrid Inbound Parse (multipart/form-data)
 *     POST /api/inbound/email/mailgun/:token     Mailgun route "forward" (multipart or urlencoded, signature verified)
 *     POST /api/inbound/email/postmark/:token    Postmark inbound (JSON)
 *     POST /api/inbound/webhooks/:token          generic JSON webhook, HMAC + timestamp (X-Webhook-Signature)
 *     POST /api/inbound/slack/:token             Slack slash command (verifySlackSignature)
 *     POST /api/inbound/teams/:token             Microsoft Teams outgoing webhook ("@FlowTicket <text>"; Authorization: HMAC <base64>)
 *     GET|POST|OPTIONS /api/inbound/forms/:token public "Submit a request" form: config + form session, submission, CORS preflight
 *                                                (browser origins must be the app itself or listed by the tenant admin)
 *   MUST be mounted BEFORE any global body parser: HMAC verification needs the raw bytes.
 *
 *   adminRouter   (tenant admin JWT) channel management under /api/v2/inbound-channels (gateway: /api/inbound-channels)
 */

import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import { isEncryptionConfigured, EncryptionNotConfiguredError } from '../credentials.js';
import { normalizeSendGrid, normalizeMailgun, normalizePostmark, cleanEmailBody, cleanSubject } from './email.js';
import { verifyMailgunSignature } from './signatures.js';
import { TicketClientError } from './ticket-client.js';
import { VALID_PRIORITIES } from './webhook-mapping.js';
import { signWebhookBody } from '../../../../shared/webhook-signature.js';
import { describeChannel, generateAddressSlug, generateSecret, generateToken } from './store.js';
import { inboundAddress } from '../../../../shared/inbound-email.js';
import { PRESET_IDS, getPreset, describePresets, authHeadersFor } from './presets.js';
import {
  DEFAULT_MAX_PER_HOUR, DEFAULT_MAX_PER_IP_PER_HOUR, answersFromFields, attachmentCapProblem, attachmentSettings, checkSession, clientHash,
  inspectAttachments, issueSession, normalizeAttachmentCaps, normalizeFormConfig, originAllowed, publicAttachmentInfo, readAllowedOrigins,
  readAttachmentCaps, readFormConfigInput, validateSubmission
} from './form.js';
import { loadMethodCounts, buildMethods } from './overview.js';
import { readSecurityToken, signTeamsBody } from './teams.js';
import { createRequire } from 'node:module';

const nodeRequire = createRequire(import.meta.url);
const uploadPolicy = nodeRequire('../../../../shared/upload-policy.cjs');
const uploadScan = nodeRequire('../../../../shared/upload-scan.cjs');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export function createInboundRoutes({ store, processor, ticketClient, env = process.env, authenticate, requireAdmin, requireEncryption, pool = null, audit = async () => {} }) {
  const publicRouter = express.Router();
  const adminRouter = express.Router();

  // ===============================================================================================================
  // Public receivers
  // ===============================================================================================================
  const perIp = rateLimit({
    windowMs: 60_000,
    limit: Number(env.INBOUND_IP_RATE_LIMIT_PER_MIN) || 600,
    standardHeaders: true,
    legacyHeaders: false,
    // Behind the gateway the socket peer is always the gateway; it sets X-Forwarded-For from the real connection.
    keyGenerator: (req) => `ip:${String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim()}`,
    message: { success: false, error: 'Too many requests' }
  });
  const perToken = rateLimit({
    windowMs: 60_000,
    limit: Number(env.INBOUND_TOKEN_RATE_LIMIT_PER_MIN) || 300,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => `t:${String(req.params.token).slice(0, 64)}`,
    message: { success: false, error: 'Too many requests for this inbound address' }
  });

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_ATTACHMENT_BYTES, files: 30, fields: 200, fieldSize: 10 * 1024 * 1024, parts: 260 }
  }).any();

  const formParser = (req, res, next) => {
    if (req.is('multipart/form-data')) return upload(req, res, next);
    return express.urlencoded({ extended: false, limit: '10mb', parameterLimit: 500 })(req, res, next);
  };

  const ready = (req, res, next) => {
    if (isEncryptionConfigured(env)) return next();
    return res.status(503).json({ success: false, error: 'Inbound channels are disabled: INTEGRATION_ENCRYPTION_KEY is not set on the server' });
  };

  const unknownEndpoint = (res) => res.status(404).json({ success: false, error: 'Unknown inbound endpoint' });

  function sendFailure(res, error, label) {
    if (error instanceof TicketClientError && error.retryable) {
      res.set('Retry-After', '60');
      return res.status(503).json({ success: false, error: 'Temporarily unable to create the ticket, please retry' });
    }
    console.error(`inbound ${label} error: ${error.message}`);
    return res.status(500).json({ success: false, error: 'Inbound processing failed' });
  }

  const emailHandler = (provider) => async (req, res) => {
    try {
      const channel = await store.findByToken(req.params.token, 'email');
      if (!channel) return unknownEndpoint(res);
      const secrets = store.decrypt(channel);

      let email;
      if (provider === 'sendgrid') email = normalizeSendGrid(req.body || {}, req.files || []);
      else if (provider === 'mailgun') {
        const check = verifyMailgunSignature({
          timestamp: req.body?.timestamp,
          token: req.body?.token,
          signature: req.body?.signature,
          signingKey: secrets.mailgun_signing_key
        });
        if (!check.valid) return res.status(401).json({ success: false, error: `Mailgun signature rejected: ${check.reason}` });
        email = normalizeMailgun(req.body || {}, req.files || []);
      } else email = normalizePostmark(req.body || {});

      const result = await processor.processEmail({ channel, email });
      return res.status(200).json({ success: true, ...result });
    } catch (error) {
      return sendFailure(res, error, `email/${provider}`);
    }
  };

  publicRouter.post('/api/inbound/email/sendgrid/:token', perIp, perToken, ready, formParser, emailHandler('sendgrid'));
  publicRouter.post('/api/inbound/email/mailgun/:token', perIp, perToken, ready, formParser, emailHandler('mailgun'));
  publicRouter.post('/api/inbound/email/postmark/:token', perIp, perToken, ready, express.json({ limit: '40mb' }), emailHandler('postmark'));

  const rawBody = express.raw({ type: () => true, limit: '256kb' });
  const rawText = (req) => (Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '');

  publicRouter.post('/api/inbound/webhooks/:token', perIp, perToken, ready, rawBody, async (req, res) => {
    try {
      const channel = await store.findByToken(req.params.token, 'webhook');
      if (!channel) return unknownEndpoint(res);
      const result = await processor.processWebhook({ channel, secrets: store.decrypt(channel), rawBody: rawText(req), headers: req.headers });
      switch (result.outcome) {
        case 'unauthorized':
          return res.status(401).json({ success: false, error: `Signature rejected: ${result.reason}` });
        case 'rate_limited':
          res.set('Retry-After', '60');
          return res.status(429).json({ success: false, error: result.reason });
        case 'invalid':
          return res.status(400).json({ success: false, errors: result.errors });
        case 'duplicate':
          return res.status(200).json({ success: true, duplicate: true });
        case 'ignored':
          return res.status(200).json({ success: true, ignored: true, reason: result.reason });
        case 'confirmed':
          return res.status(200).json({ success: true, confirmed: true });
        case 'failed':
          return res.status(result.code === 'LIMIT_REACHED' ? 402 : 422).json({ success: false, error: result.reason, code: result.code });
        default:
          return res.status(result.outcome === 'created' ? 201 : 200).json({
            success: true,
            action: result.action,
            ticket_id: result.ticketId,
            external_id: result.externalId,
            ...(result.results ? { results: result.results.map((r) => ({ action: r.action, ticket_id: r.ticketId, external_id: r.externalId })) } : {})
          });
      }
    } catch (error) {
      return sendFailure(res, error, 'webhook');
    }
  });

  publicRouter.post('/api/inbound/slack/:token', perIp, perToken, ready, rawBody, async (req, res) => {
    const ephemeral = (text) => res.status(200).json({ response_type: 'ephemeral', text });
    try {
      const channel = await store.findByToken(req.params.token, 'slack');
      if (!channel) return unknownEndpoint(res);
      const result = await processor.processSlack({ channel, rawBody: rawText(req), headers: req.headers });
      switch (result.outcome) {
        case 'unauthorized':
          return res.status(401).json({ success: false, error: `Signature rejected: ${result.reason}` });
        case 'not_configured':
          return ephemeral(`Flow Ticket Verse: ${result.reason}.`);
        case 'help':
          return ephemeral('Usage: `/ticket [!low|!high|!critical] <title> | <optional description>`');
        case 'duplicate':
          return ephemeral('That request was already handled.');
        case 'failed':
          return ephemeral(`The ticket could not be created: ${result.reason}`);
        default:
          return ephemeral(`Created ticket ${result.ticketId}: ${result.title}`);
      }
    } catch (error) {
      if (error instanceof TicketClientError && error.retryable) return ephemeral('Ticketing is temporarily unavailable, please try again in a minute.');
      console.error(`inbound slack error: ${error.message}`);
      return ephemeral('Something went wrong creating the ticket.');
    }
  });

  // Microsoft Teams outgoing webhook: Teams signs the raw body with the security token (HMAC-SHA256, key = base64-decoded token).
  // Only a message in the channel can reach this; the answer is the reply Teams shows to the writer.
  publicRouter.post('/api/inbound/teams/:token', perIp, perToken, ready, rawBody, async (req, res) => {
    try {
      const channel = await store.findByToken(req.params.token, 'teams');
      if (!channel) return unknownEndpoint(res);
      const result = await processor.processTeams({ channel, secrets: store.decrypt(channel), rawBody: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), headers: req.headers });
      if (result.outcome === 'unauthorized') return res.status(401).json({ success: false, error: `Request rejected: ${result.reason}` });
      return res.status(200).json(result.reply);
    } catch (error) {
      if (error instanceof TicketClientError && error.retryable) return res.status(200).json({ type: 'message', text: 'Ticketing is temporarily unavailable, please try again in a minute.' });
      console.error(`inbound teams error: ${error.message}`);
      return res.status(200).json({ type: 'message', text: 'Something went wrong creating the ticket.' });
    }
  });

  // ---------------------------------------------------------------------------------------------------------------
  // Public web form. Public by design: the unguessable token is the only identifier; see form.js for the layered
  // abuse protection (origin, form session, honeypot, per-visitor and per-form limits).
  // ---------------------------------------------------------------------------------------------------------------
  const formJson = express.json({ limit: '32kb' });

  /** Applies the origin rule. Returns true when the request may continue (CORS headers are set for allowed browsers). */
  function formOrigin(req, res, channel) {
    const origin = req.headers.origin;
    const firstParty = req.headers['x-ft-first-party-origin'] === '1';
    const allowed = originAllowed(origin, channel.config?.allowed_origins || [], { firstParty });
    res.set('Vary', 'Origin');
    if (origin && allowed) {
      res.set({ 'Access-Control-Allow-Origin': origin, 'Access-Control-Expose-Headers': 'Retry-After' });
    }
    if (!allowed) {
      res.status(403).json({ success: false, code: 'ORIGIN_NOT_ALLOWED', error: 'This website is not allowed to use this form.' });
    }
    return allowed;
  }

  const formSecret = () => env.INTEGRATION_ENCRYPTION_KEY || '';

  // ---- attachments on the public form (off unless the admin turns them on for that form) ----
  const uploadLimits = () => uploadPolicy.resolveLimits(env);
  const MAX_ATTEMPTS_PER_HOUR = Number(env.INBOUND_FORM_ATTACH_ATTEMPTS_PER_HOUR) || 30; // uploads tried by one visitor, accepted or not
  const MAX_PARALLEL_UPLOADS = Number(env.INBOUND_FORM_ATTACH_CONCURRENCY) || 8; // multipart bodies being buffered at the same moment
  const attempts = new Map();
  let parsing = 0;
  const tooManyAttempts = (hash) => {
    const now = Date.now();
    const recent = (attempts.get(hash) || []).filter((t) => now - t < 3_600_000);
    if (attempts.size > 5000) for (const [k, v] of attempts) if (!v.some((t) => now - t < 3_600_000)) attempts.delete(k);
    recent.push(now);
    attempts.set(hash, recent);
    return recent.length > MAX_ATTEMPTS_PER_HOUR;
  };
  const readMultipart = (req, res, settings) => new Promise((resolve, reject) => {
    multer({
      storage: multer.memoryStorage(),
      // the client-sent type is never trusted: every file is inspected (form.js inspectAttachments)
      limits: { fileSize: settings.maxFileBytes, files: settings.maxFiles, fields: 40, fieldSize: 64 * 1024, parts: settings.maxFiles + 40 }
    }).array('files', settings.maxFiles)(req, res, (err) => (err ? reject(err) : resolve()));
  });
  const multipartProblem = (error, settings) => {
    if (error?.code === 'LIMIT_FILE_SIZE') return { status: 413, message: `A file is larger than ${uploadPolicy.formatBytes(settings.maxFileBytes)}. Please choose a smaller file.` };
    if (error?.code === 'LIMIT_FILE_COUNT' || error?.code === 'LIMIT_UNEXPECTED_FILE') return { status: 400, message: `You can attach up to ${settings.maxFiles} file${settings.maxFiles === 1 ? '' : 's'}.` };
    return { status: 400, message: 'The files could not be read. Please try again.' };
  };

  async function loadFormChannel(req, res) {
    const channel = await store.findByToken(req.params.token, 'form');
    if (!channel) {
      unknownEndpoint(res);
      return null;
    }
    return formOrigin(req, res, channel) ? channel : null;
  }

  async function loadDefinitions(tenantId, names) {
    if (!pool || !names.length) return [];
    const { rows } = await pool.query(
      `SELECT name, field_type, options, required FROM custom_field_definitions WHERE tenant_id = $1 AND LOWER(name) = ANY($2::text[])`,
      [tenantId, names.map((n) => n.toLowerCase())]
    );
    return rows;
  }

  publicRouter.options('/api/inbound/forms/:token', perIp, perToken, async (req, res) => {
    try {
      const channel = await store.findByToken(req.params.token, 'form');
      if (!channel) return unknownEndpoint(res);
      if (!formOrigin(req, res, channel)) return undefined;
      res.set({ 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600' });
      return res.status(204).end();
    } catch (error) {
      return sendFailure(res, error, 'form/options');
    }
  });

  publicRouter.get('/api/inbound/forms/:token', perIp, perToken, ready, async (req, res) => {
    try {
      const channel = await loadFormChannel(req, res);
      if (!channel) return undefined;
      const form = normalizeFormConfig(channel.config?.form);
      const definitions = await loadDefinitions(channel.tenant_id, form.customFields.map((c) => c.name));
      const customFields = form.customFields
        .map((c) => {
          const def = definitions.find((d) => d.name.toLowerCase() === c.name.toLowerCase());
          if (!def) return null;
          const options = Array.isArray(def.options) ? def.options.map((o) => String(o?.label ?? o?.value ?? o)).slice(0, 100) : [];
          const type = def.field_type === 'select' && options.length ? 'select' : ['number', 'email', 'textarea', 'date'].includes(def.field_type) ? def.field_type : 'text';
          return { name: def.name, label: c.label, required: c.required || def.required === true, type, options };
        })
        .filter(Boolean);
      res.set('Cache-Control', 'no-store');
      return res.json({
        success: true,
        form: {
          title: form.title, intro: form.intro, submitLabel: form.submitLabel, successMessage: form.successMessage,
          askName: form.askName, askPriority: form.askPriority, askCategory: form.askCategory, categories: form.categories, customFields,
          attachments: publicAttachmentInfo(attachmentSettings(channel.config?.form, channel.config, uploadLimits()), uploadLimits())
        },
        session: issueSession({ channelId: channel.id, secret: formSecret() })
      });
    } catch (error) {
      return sendFailure(res, error, 'form/config');
    }
  });

  publicRouter.post('/api/inbound/forms/:token', perIp, perToken, ready, formJson, async (req, res) => {
    let parsingHere = false;
    try {
      const channel = await loadFormChannel(req, res);
      if (!channel) return undefined;
      const cfg = channel.config || {};
      const reload = (status, error, extra = {}) => res.status(status).json({ success: false, error, ...extra });
      const hash = clientHash(req.headers['x-forwarded-for']?.toString().split(',')[0] || req.socket.remoteAddress, channel.id);
      const limits = uploadLimits();
      const settings = attachmentSettings(cfg.form, cfg, limits);

      let body = req.body && typeof req.body === 'object' ? req.body : {};
      let files = [];
      if (req.is('multipart/form-data')) {
        // Attachments: refuse cheaply, before anything is buffered, whenever the form or the visitor may not send files.
        if (!settings.enabled) {
          res.set('Connection', 'close');
          return reload(400, 'This form does not take attachments.', { code: 'ATTACHMENTS_OFF' });
        }
        const declared = Number(req.headers['content-length']);
        if (Number.isFinite(declared) && declared > settings.requestBytes + 256 * 1024) {
          res.set('Connection', 'close');
          return reload(413, `The files are too large. You can attach up to ${settings.maxFiles} file${settings.maxFiles === 1 ? '' : 's'} of ${uploadPolicy.formatBytes(settings.maxFileBytes)} each.`, { code: 'ATTACHMENT_LIMIT' });
        }
        if (tooManyAttempts(hash)) {
          res.set('Retry-After', '600');
          return reload(429, 'You have tried to send a lot of attachments. Please try again a little later.', { code: 'RATE_LIMITED' });
        }
        const before = await store.sumAttachments({ tenantId: channel.tenant_id, channelId: channel.id, clientHash: hash, seconds: 3600 });
        const early = attachmentCapProblem({ used: before, add: { files: 0, bytes: Number.isFinite(declared) ? declared : 0 }, settings, scope: 'visitor' });
        if (early) {
          res.set('Retry-After', '600');
          return reload(429, early, { code: 'ATTACHMENT_LIMIT' });
        }
        if (parsing >= MAX_PARALLEL_UPLOADS) {
          res.set('Retry-After', '30');
          return reload(503, 'The form is busy receiving files. Please try again in a minute.', { code: 'UNAVAILABLE' });
        }
        parsing += 1;
        parsingHere = true;
        try {
          await readMultipart(req, res, settings);
        } catch (error) {
          const problem = multipartProblem(error, settings);
          return reload(problem.status, problem.message, { code: 'ATTACHMENT_LIMIT' });
        } finally {
          parsing -= 1;
          parsingHere = false;
        }
        body = answersFromFields(req.body);
        files = req.files || [];
      }

      const checked = checkSession({ session: body.session, channelId: channel.id, secret: formSecret(), minSeconds: Number(env.INBOUND_FORM_MIN_SECONDS ?? 2) });
      if (!checked.valid) return reload(400, checked.reason, { code: 'SESSION' });

      // Honeypot: a field that is hidden from people. Answer like a success so bots learn nothing, create nothing (files are dropped).
      if (typeof body.website === 'string' && body.website.trim()) {
        await processor.recordIgnoredForm({ channel, session: checked.nonce, clientHash: hash, reason: 'honeypot field was filled in' });
        return res.status(201).json({ success: true, reference: 'REQ-RECEIVED' });
      }

      const perIpLimit = cfg.max_per_ip_per_hour || DEFAULT_MAX_PER_IP_PER_HOUR;
      const perFormLimit = cfg.max_per_hour || DEFAULT_MAX_PER_HOUR;
      if ((await store.countRecent({ tenantId: channel.tenant_id, channelId: channel.id, clientHash: hash, seconds: 3600 })) >= perIpLimit) {
        res.set('Retry-After', '600');
        return reload(429, 'You have sent several requests already. Please try again a little later.', { code: 'RATE_LIMITED' });
      }
      if ((await store.countRecent({ tenantId: channel.tenant_id, channelId: channel.id, seconds: 3600 })) >= perFormLimit) {
        res.set('Retry-After', '600');
        return reload(429, 'This form is receiving a lot of requests right now. Please try again in a few minutes.', { code: 'RATE_LIMITED' });
      }

      const form = normalizeFormConfig(cfg.form);
      const definitions = await loadDefinitions(channel.tenant_id, form.customFields.map((c) => c.name));
      const validation = validateSubmission(body, form, definitions);
      const inspected = files.length
        ? await inspectAttachments(files, settings, { limits, scan: (buffer, name) => uploadScan.scanUpload(buffer, name, env) })
        : { files: [], problems: [] };
      if (!validation.ok || inspected.problems.length) {
        return reload(400, validation.ok ? 'Some files cannot be attached.' : 'Please check the highlighted answers.', {
          code: 'INVALID', fields: validation.ok ? {} : validation.errors, ...(inspected.problems.length ? { fileErrors: inspected.problems } : {})
        });
      }

      const add = { files: inspected.files.length, bytes: inspected.files.reduce((sum, f) => sum + f.size, 0) };
      if (add.files > 0) {
        for (const scope of ['visitor', 'form']) {
          const used = await store.sumAttachments({ tenantId: channel.tenant_id, channelId: channel.id, clientHash: scope === 'visitor' ? hash : null, seconds: 3600 });
          const problem = attachmentCapProblem({ used, add, settings, scope });
          if (problem) {
            res.set('Retry-After', '600');
            return reload(429, problem, { code: 'ATTACHMENT_LIMIT' });
          }
        }
      }

      const result = await processor.processForm({ channel, values: validation.values, session: checked.nonce, clientHash: hash, attachments: inspected.files });
      if (result.outcome === 'failed') {
        return reload(result.code === 'LIMIT_REACHED' ? 503 : 422, result.code === 'LIMIT_REACHED' ? 'We cannot take new requests right now. Please try again later or contact us another way.' : 'Your request could not be saved. Please try again.', { code: result.code });
      }
      return res.status(201).json({
        success: true,
        reference: result.ticketId,
        ...(result.outcome === 'duplicate' ? { duplicate: true } : {}),
        ...(result.attachments ? { attachments: result.attachments } : {})
      });
    } catch (error) {
      if (error instanceof TicketClientError && error.retryable) {
        res.set('Retry-After', '60');
        return res.status(503).json({ success: false, error: 'We are busy at the moment. Please try again in a minute.', code: 'UNAVAILABLE' });
      }
      console.error(`inbound form error: ${error.message}`);
      return res.status(500).json({ success: false, error: 'Something went wrong. Please try again.' });
    } finally {
      if (parsingHere) parsing -= 1;
    }
  });

  // Body parser failures on any public receiver: answer JSON, never a stack trace.
  publicRouter.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error?.type === 'entity.too.large' || error?.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ success: false, error: 'Payload too large' });
    if (error?.type === 'entity.parse.failed') return res.status(400).json({ success: false, errors: ['body is not valid JSON'] });
    if (error?.name === 'MulterError') return res.status(400).json({ success: false, error: 'Malformed upload' });
    return next(error);
  });

  // ===============================================================================================================
  // Admin API
  // ===============================================================================================================
  const guard = [authenticate, requireAdmin];
  const fail = (res, status, error) => res.status(status).json({ success: false, error });
  const onError = (res, error, fallback) => {
    if (error instanceof EncryptionNotConfiguredError) return fail(res, 503, error.message);
    console.error(`${fallback}: ${error.message}`);
    return fail(res, 500, fallback);
  };

  /** Validate + normalise the editable config fields. Returns { config, errors }. */
  function readConfig(body = {}) {
    const config = {};
    const errors = [];
    const has = (k) => body[k] !== undefined;
    if (has('defaultCategory')) {
      if (body.defaultCategory === null || body.defaultCategory === '') config.default_category = null;
      else if (typeof body.defaultCategory === 'string' && body.defaultCategory.trim().length <= 100) config.default_category = body.defaultCategory.trim();
      else errors.push('defaultCategory must be a string of at most 100 characters');
    }
    if (has('defaultPriority')) {
      if (body.defaultPriority === null || body.defaultPriority === '') config.default_priority = null;
      else if (VALID_PRIORITIES.includes(body.defaultPriority)) config.default_priority = body.defaultPriority;
      else errors.push(`defaultPriority must be one of: ${VALID_PRIORITIES.join(', ')}`);
    }
    if (has('defaultCreatorId')) {
      if (body.defaultCreatorId === null || body.defaultCreatorId === '') config.default_creator_id = null;
      else if (typeof body.defaultCreatorId === 'string' && UUID_RE.test(body.defaultCreatorId)) config.default_creator_id = body.defaultCreatorId;
      else errors.push('defaultCreatorId must be a user id');
    }
    if (has('customAddress')) {
      if (body.customAddress === null || body.customAddress === '') config.custom_address = null;
      else if (typeof body.customAddress === 'string' && EMAIL_RE.test(body.customAddress.trim())) config.custom_address = body.customAddress.trim().toLowerCase();
      else errors.push('customAddress must be an e-mail address');
    }
    if (has('allowedSenderDomains')) {
      const list = Array.isArray(body.allowedSenderDomains) ? body.allowedSenderDomains.map((d) => String(d).trim().toLowerCase().replace(/^@/, '')).filter(Boolean) : null;
      if (list && list.length <= 100 && list.every((d) => DOMAIN_RE.test(d))) config.allowed_sender_domains = list;
      else errors.push('allowedSenderDomains must be a list of domains');
    }
    if (has('blockedSenders')) {
      const list = Array.isArray(body.blockedSenders) ? body.blockedSenders.map((d) => String(d).trim().toLowerCase()).filter(Boolean) : null;
      if (list && list.length <= 500 && list.every((d) => EMAIL_RE.test(d) || (d.startsWith('@') && DOMAIN_RE.test(d.slice(1))))) config.blocked_senders = list;
      else errors.push('blockedSenders must be a list of e-mail addresses or @domains');
    }
    if (has('preset')) {
      if (PRESET_IDS.includes(body.preset)) config.preset = body.preset;
      else errors.push(`preset must be one of: ${PRESET_IDS.join(', ')}`);
    }
    if (has('allowedOrigins')) {
      const r = readAllowedOrigins(body.allowedOrigins);
      if (r.errors.length) errors.push(...r.errors);
      else config.allowed_origins = r.origins;
    }
    for (const [key, column, max] of [['maxPerIpPerHour', 'max_per_ip_per_hour', 100], ['maxPerHour', 'max_per_hour', 5000]]) {
      if (!has(key)) continue;
      const n = Number(body[key]);
      if (body[key] === null || body[key] === '') config[column] = null;
      else if (Number.isInteger(n) && n >= 1 && n <= max) config[column] = n;
      else errors.push(`${key} must be between 1 and ${max}`);
    }
    if (has('form')) {
      const r = readFormConfigInput(body.form, { limits: uploadLimits() });
      if (r.errors.length) errors.push(...r.errors);
      else config.form = r.form;
    }
    if (has('attachmentCaps')) {
      const r = readAttachmentCaps(body.attachmentCaps);
      if (r.errors.length) errors.push(...r.errors);
      else config.attachment_caps = r.caps;
    }
    if (has('maxPerSenderPerHour')) {
      const n = Number(body.maxPerSenderPerHour);
      if (body.maxPerSenderPerHour === null || body.maxPerSenderPerHour === '') config.max_per_sender_per_hour = null;
      else if (Number.isInteger(n) && n >= 1 && n <= 1000) config.max_per_sender_per_hour = n;
      else errors.push('maxPerSenderPerHour must be between 1 and 1000');
    }
    return { config, errors };
  }

  const view = (row, secrets) => describeChannel(row, secrets, env);

  adminRouter.get('/api/v2/inbound-channels', ...guard, async (req, res) => {
    try {
      const rows = await store.listChannels(req.user.tenantId);
      const canDecrypt = isEncryptionConfigured(env);
      const channels = rows.map((row) => {
        try {
          return view(row, canDecrypt ? store.decrypt(row) : null);
        } catch {
          return { ...view(row, null), error: 'Stored secrets cannot be decrypted; rotate the secret to recover' };
        }
      });
      let slack = { connected: false, signingSecretSet: false };
      if (canDecrypt) {
        try {
          const creds = await store.loadSlackCredentials(req.user.tenantId);
          slack = { connected: Boolean(creds), signingSecretSet: Boolean(creds?.signing_secret) };
        } catch {
          // undecryptable slack credentials are reported by the integrations list
        }
      }
      res.json({
        success: true,
        encryption: canDecrypt ? 'configured' : 'not_configured',
        publicBaseUrl: env.PUBLIC_API_URL || env.API_PUBLIC_URL || null,
        inboundEmailDomain: env.INBOUND_EMAIL_DOMAIN || null,
        outboundEmailConfigured: Boolean(env.SENDGRID_API_KEY || env.SMTP_HOST),
        slack,
        presets: describePresets(),
        uploadLimits: { maxFileBytes: uploadLimits().maxFileBytes, maxFiles: uploadLimits().maxFiles, maxRequestBytes: uploadLimits().maxRequestBytes },
        channels
      });
    } catch (error) {
      onError(res, error, 'Failed to list inbound channels');
    }
  });

  adminRouter.post('/api/v2/inbound-channels/email', ...guard, requireEncryption, async (req, res) => {
    try {
      const existing = (await store.listChannels(req.user.tenantId)).find((c) => c.channel_type === 'email');
      if (existing) return fail(res, 409, 'E-mail-to-ticket is already enabled for this tenant');
      const { config, errors } = readConfig(req.body);
      if (errors.length) return res.status(400).json({ success: false, errors });
      const secrets = {};
      if (typeof req.body?.mailgunSigningKey === 'string' && req.body.mailgunSigningKey.trim()) secrets.mailgun_signing_key = req.body.mailgunSigningKey.trim();
      const created = await store.createChannel({
        tenantId: req.user.tenantId,
        channelType: 'email',
        name: 'default',
        config: { address_slug: generateAddressSlug(), default_creator_id: req.user.id || null, ...config },
        secrets,
        createdBy: req.user.id
      });
      res.status(201).json({ success: true, channel: view(created.row, created.secrets) });
    } catch (error) {
      onError(res, error, 'Failed to enable e-mail-to-ticket');
    }
  });

  adminRouter.post('/api/v2/inbound-channels/webhooks', ...guard, requireEncryption, async (req, res) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      if (!name || name.length > 100) return fail(res, 400, 'name is required (max 100 characters)');
      const { config, errors } = readConfig(req.body);
      if (errors.length) return res.status(400).json({ success: false, errors });
      const preset = getPreset(config.preset);
      // Sentry and GitHub generate or ask for their own secret: the admin may paste it instead of using a generated one.
      let secret = generateSecret();
      if (req.body?.secret !== undefined && req.body.secret !== '') {
        if (!preset.acceptsOwnSecret) return fail(res, 400, `${preset.label} uses the secret FlowTicket generates; leave "secret" out`);
        if (typeof req.body.secret !== 'string' || req.body.secret.trim().length < 16 || req.body.secret.trim().length > 200) return fail(res, 400, 'secret must be 16 to 200 characters');
        secret = req.body.secret.trim();
      }
      const created = await store.createChannel({
        tenantId: req.user.tenantId,
        channelType: 'webhook',
        name,
        config: { default_creator_id: req.user.id || null, preset: preset.id, ...config },
        secrets: { secret },
        createdBy: req.user.id
      });
      await audit(req, 'inbound_webhook_created', 'inbound_channel', { channelId: created.row.id, name, preset: preset.id });
      // The secret is shown exactly once.
      res.status(201).json({ success: true, channel: view(created.row, created.secrets), secret: created.secrets.secret });
    } catch (error) {
      if (error?.code === '23505') return fail(res, 409, 'A webhook with that name already exists');
      onError(res, error, 'Failed to create inbound webhook');
    }
  });

  adminRouter.post('/api/v2/inbound-channels/forms', ...guard, requireEncryption, async (req, res) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      if (!name || name.length > 100) return fail(res, 400, 'name is required (max 100 characters)');
      const { config, errors } = readConfig(req.body);
      if (errors.length) return res.status(400).json({ success: false, errors });
      const created = await store.createChannel({
        tenantId: req.user.tenantId,
        channelType: 'form',
        name,
        config: { default_creator_id: req.user.id || null, allowed_origins: [], form: {}, ...config },
        secrets: {},
        createdBy: req.user.id
      });
      await audit(req, 'inbound_form_created', 'inbound_channel', { channelId: created.row.id, name });
      res.status(201).json({ success: true, channel: view(created.row, created.secrets) });
    } catch (error) {
      if (error?.code === '23505') return fail(res, 409, 'A form with that name already exists');
      onError(res, error, 'Failed to create the form');
    }
  });

  // Custom fields a form can ask for (names only; the definitions stay owned by the custom fields settings).
  adminRouter.get('/api/v2/inbound-channels/form-options', ...guard, async (req, res) => {
    try {
      const rows = pool
        ? (await pool.query('SELECT name, field_type, required FROM custom_field_definitions WHERE tenant_id = $1 ORDER BY order_index, name LIMIT 200', [req.user.tenantId])).rows
        : [];
      res.json({ success: true, customFields: rows.map((r) => ({ name: r.name, type: r.field_type, required: r.required === true })) });
    } catch (error) {
      onError(res, error, 'Failed to load form options');
    }
  });

  // One status line per way of raising tickets (Settings > Integrations > Connect your systems).
  adminRouter.get('/api/v2/inbound-channels/overview', ...guard, async (req, res) => {
    try {
      const canDecrypt = isEncryptionConfigured(env);
      const rows = await store.listChannels(req.user.tenantId);
      const channels = rows.map((row) => {
        try {
          return view(row, canDecrypt ? store.decrypt(row) : null);
        } catch {
          return { ...view(row, null), error: 'unreadable' };
        }
      });
      let slack = { connected: false, signingSecretSet: false };
      if (canDecrypt) {
        try {
          const creds = await store.loadSlackCredentials(req.user.tenantId);
          slack = { connected: Boolean(creds), signingSecretSet: Boolean(creds?.signing_secret) };
        } catch { /* reported by the integrations list */ }
      }
      const counts = pool ? await loadMethodCounts(pool, req.user.tenantId) : {};
      res.json({
        success: true,
        encryption: canDecrypt ? 'configured' : 'not_configured',
        publicBaseUrl: env.PUBLIC_API_URL || env.API_PUBLIC_URL || null,
        methods: buildMethods({ channels, counts, slack, env }),
        presets: describePresets()
      });
    } catch (error) {
      onError(res, error, 'Failed to load the overview');
    }
  });

  // Microsoft Teams outgoing webhook: creating it gives the callback URL for Teams; the security token that Teams then shows is
  // pasted back with PUT /:id { securityToken } and stored sealed (never returned).
  adminRouter.post('/api/v2/inbound-channels/teams', ...guard, requireEncryption, async (req, res) => {
    try {
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      if (!name || name.length > 100) return fail(res, 400, 'name is required (max 100 characters)');
      const { config, errors } = readConfig(req.body);
      const secrets = {};
      if (req.body?.securityToken !== undefined && req.body.securityToken !== '') {
        const parsed = readSecurityToken(req.body.securityToken);
        if (parsed.error) errors.push(parsed.error);
        else secrets.security_token = parsed.token;
      }
      if (errors.length) return res.status(400).json({ success: false, errors });
      const created = await store.createChannel({
        tenantId: req.user.tenantId,
        channelType: 'teams',
        name,
        config: { default_creator_id: req.user.id || null, ...config },
        secrets,
        createdBy: req.user.id
      });
      await audit(req, 'inbound_teams_created', 'inbound_channel', { channelId: created.row.id, name, securityTokenSet: Boolean(secrets.security_token) });
      res.status(201).json({ success: true, channel: view(created.row, created.secrets) });
    } catch (error) {
      if (error?.code === '23505') return fail(res, 409, 'A Teams webhook with that name already exists');
      onError(res, error, 'Failed to create the Teams webhook');
    }
  });

  adminRouter.post('/api/v2/inbound-channels/slack', ...guard, requireEncryption, async (req, res) => {
    try {
      const existing = (await store.listChannels(req.user.tenantId)).find((c) => c.channel_type === 'slack');
      if (existing) return fail(res, 409, 'The Slack slash command is already enabled for this tenant');
      const { config, errors } = readConfig(req.body);
      if (errors.length) return res.status(400).json({ success: false, errors });
      const created = await store.createChannel({
        tenantId: req.user.tenantId,
        channelType: 'slack',
        name: 'default',
        config: { default_creator_id: req.user.id || null, ...config },
        createdBy: req.user.id
      });
      res.status(201).json({ success: true, channel: view(created.row, created.secrets) });
    } catch (error) {
      onError(res, error, 'Failed to enable the Slack slash command');
    }
  });

  adminRouter.put('/api/v2/inbound-channels/:id', ...guard, requireEncryption, async (req, res) => {
    try {
      if (!UUID_RE.test(req.params.id)) return fail(res, 404, 'Channel not found');
      const { config, errors } = readConfig(req.body);
      if (errors.length) return res.status(400).json({ success: false, errors });
      const secrets = {};
      if (typeof req.body?.mailgunSigningKey === 'string') {
        secrets.mailgun_signing_key = req.body.mailgunSigningKey.trim() || undefined; // blank clears it
      }
      let teamsTokenChanged = false;
      if (req.body?.securityToken !== undefined) {
        const current = await store.getChannel(req.user.tenantId, req.params.id);
        if (!current) return fail(res, 404, 'Channel not found');
        if (current.channel_type !== 'teams') return fail(res, 400, 'Only Microsoft Teams channels have a security token');
        if (req.body.securityToken === '' || req.body.securityToken === null) secrets.security_token = undefined; // blank clears it
        else {
          const parsed = readSecurityToken(req.body.securityToken);
          if (parsed.error) return res.status(400).json({ success: false, errors: [parsed.error] });
          secrets.security_token = parsed.token;
        }
        teamsTokenChanged = true;
      }
      if (config.form) {
        // Editing part of the form keeps the rest of it.
        const current = await store.getChannel(req.user.tenantId, req.params.id);
        if (!current) return fail(res, 404, 'Channel not found');
        config.form = { ...(current.config?.form || {}), ...config.form };
        if (config.form.askCategory === true && !(config.form.categories || []).length) return fail(res, 400, 'Add at least one category, or turn off "Let the sender choose a category"');
        const names = (config.form.customFields || []).map((c) => c.name.toLowerCase());
        if (names.length && pool) {
          const known = (await pool.query('SELECT LOWER(name) AS name FROM custom_field_definitions WHERE tenant_id = $1 AND LOWER(name) = ANY($2::text[])', [req.user.tenantId, names])).rows.map((r) => r.name);
          const missing = config.form.customFields.filter((c) => !known.includes(c.name.toLowerCase())).map((c) => c.name);
          if (missing.length) return fail(res, 400, `Unknown custom field: ${missing.join(', ')}`);
        }
      }
      if (config.attachment_caps) {
        const current = await store.getChannel(req.user.tenantId, req.params.id);
        if (!current) return fail(res, 404, 'Channel not found');
        config.attachment_caps = { ...(current.config?.attachment_caps || {}), ...config.attachment_caps };
      }
      const updated = await store.updateChannel(req.user.tenantId, req.params.id, {
        config,
        secrets: Object.keys(secrets).length ? secrets : undefined,
        isActive: typeof req.body?.isActive === 'boolean' ? req.body.isActive : undefined
      });
      if (!updated) return fail(res, 404, 'Channel not found');
      await audit(req, 'inbound_channel_updated', 'inbound_channel', { channelId: updated.row.id, type: updated.row.channel_type, name: updated.row.name, fields: Object.keys(req.body || {}).filter((k) => !/key|secret|token/i.test(k) || typeof req.body[k] === 'boolean'), ...(teamsTokenChanged ? { securityTokenChanged: true, securityTokenSet: Boolean(updated.secrets?.security_token) } : {}), isActive: updated.row.is_active });
      res.json({ success: true, channel: view(updated.row, updated.secrets) });
    } catch (error) {
      onError(res, error, 'Failed to update the channel');
    }
  });

  // Rotate the URL token (all provider URLs change at once) or, for webhooks, the HMAC secret.
  adminRouter.post('/api/v2/inbound-channels/:id/rotate', ...guard, requireEncryption, async (req, res) => {
    try {
      if (!UUID_RE.test(req.params.id)) return fail(res, 404, 'Channel not found');
      const target = req.body?.target === 'secret' ? 'secret' : 'token';
      const channel = await store.getChannel(req.user.tenantId, req.params.id);
      if (!channel) return fail(res, 404, 'Channel not found');
      if (target === 'secret' && channel.channel_type !== 'webhook') return fail(res, 400, 'Only webhook channels have an HMAC secret');
      const patch = target === 'secret' ? { secrets: { secret: generateSecret() } } : { token: generateToken() };
      const updated = await store.updateChannel(req.user.tenantId, channel.id, patch);
      await audit(req, 'inbound_channel_rotated', 'inbound_channel', { channelId: channel.id, type: channel.channel_type, name: channel.name, rotated: target });
      res.json({ success: true, rotated: target, channel: view(updated.row, updated.secrets), ...(target === 'secret' ? { secret: updated.secrets.secret } : {}) });
    } catch (error) {
      onError(res, error, 'Failed to rotate');
    }
  });

  adminRouter.delete('/api/v2/inbound-channels/:id', ...guard, async (req, res) => {
    try {
      if (!UUID_RE.test(req.params.id)) return fail(res, 404, 'Channel not found');
      const removed = await store.deleteChannel(req.user.tenantId, req.params.id);
      if (!removed) return fail(res, 404, 'Channel not found');
      await audit(req, 'inbound_channel_deleted', 'inbound_channel', { channelId: req.params.id });
      res.json({ success: true });
    } catch (error) {
      onError(res, error, 'Failed to delete the channel');
    }
  });

  adminRouter.get('/api/v2/inbound-channels/:id/activity', ...guard, async (req, res) => {
    try {
      if (!UUID_RE.test(req.params.id)) return fail(res, 404, 'Channel not found');
      const channel = await store.getChannel(req.user.tenantId, req.params.id);
      if (!channel) return fail(res, 404, 'Channel not found');
      const rows = await store.recentActivity(req.user.tenantId, channel.id, 15);
      res.json({
        success: true,
        data: rows.map((r) => ({ source: r.source, sender: r.sender, status: r.status, reason: r.reason, ticketId: r.ticket_id, at: r.created_at }))
      });
    } catch (error) {
      onError(res, error, 'Failed to load channel activity');
    }
  });

  /**
   * Setup check. Always returns a list of checks; with { createTicket: true } it also pushes a synthetic message through
   * the real pipeline (so a ticket appears) - for webhooks the request is signed with the channel's own secret.
   */
  adminRouter.post('/api/v2/inbound-channels/:id/test', ...guard, requireEncryption, async (req, res) => {
    try {
      if (!UUID_RE.test(req.params.id)) return fail(res, 404, 'Channel not found');
      const channel = await store.getChannel(req.user.tenantId, req.params.id);
      if (!channel) return fail(res, 404, 'Channel not found');
      const secrets = store.decrypt(channel);
      const checks = [{ name: 'Channel is active', ok: channel.is_active, detail: channel.is_active ? 'Receiving' : 'Disabled: incoming messages are rejected' }];
      let result = null;

      if (channel.channel_type === 'email') {
        const address = inboundAddress(channel.config, env);
        checks.push({
          name: 'Inbound address',
          ok: Boolean(address),
          detail: address ? `Replies are addressed to ${address}` : 'Set INBOUND_EMAIL_DOMAIN on the server or enter a custom address, otherwise outgoing mail has no Reply-To'
        });
        checks.push({
          name: 'Outgoing e-mail',
          ok: Boolean(env.SENDGRID_API_KEY || env.SMTP_HOST),
          detail: env.SENDGRID_API_KEY || env.SMTP_HOST ? 'SendGrid or SMTP is configured on the server' : 'Not configured: customers will not receive notifications'
        });
        checks.push({
          name: 'Mailgun signature',
          ok: Boolean(secrets.mailgun_signing_key),
          detail: secrets.mailgun_signing_key ? 'Signing key stored' : 'No signing key: the Mailgun URL rejects every request until one is set'
        });
        if (req.body?.createTicket) {
          const sample = {
            provider: 'test',
            messageId: `test-${Date.now()}-${generateToken().slice(0, 8)}@inbound-test.local`,
            inReplyTo: [], references: [],
            from: { email: 'inbound-setup-test@example.com', name: 'Inbound setup test' },
            to: [address || 'support@example.com'],
            subject: 'Test ticket from e-mail setup',
            text: 'This ticket was created by the "Send test" button in Settings > Integrations > Inbound.\n\n-- \nTest signature',
            html: '', headers: {}, attachments: [], auth: 'unknown'
          };
          const outcome = await processor.processEmail({ channel, email: sample, test: true });
          result = { outcome: outcome.outcome, ticketId: outcome.ticketId || null, reason: outcome.reason || null };
          checks.push({ name: 'Ticket created', ok: outcome.outcome === 'created', detail: outcome.ticketId ? `Created ${outcome.ticketId}` : outcome.reason || outcome.outcome });
        } else {
          result = { preview: { title: cleanSubject('Re: [#TICK-1] Printer is broken'), body: cleanEmailBody({ text: 'Thanks!\n\nOn Mon, 3 Mar 2025, Support wrote:\n> quoted' }) } };
        }
      } else if (channel.channel_type === 'webhook') {
        const preset = getPreset(channel.config?.preset);
        const sample = preset.sample;
        const mapped = preset.transform(sample, preset.sampleHeaders || {});
        const mappedOk = !mapped.errors?.length && (mapped.items?.length || mapped.action === 'subscribe');
        checks.push({ name: 'Payload mapping', ok: Boolean(mappedOk), detail: mappedOk ? `A sample ${preset.label} message maps to a valid ticket` : (mapped.errors || [mapped.ignored || 'nothing to map']).join('; ') });
        checks.push({
          name: 'Sender authentication',
          ok: true,
          detail: { hmac: 'Signed requests (X-Webhook-Signature) are required', token: 'The secret must be sent as "Authorization: Bearer <secret>" or "X-Webhook-Token"', sentry: 'Requests are verified with the Sentry signature header', github: 'Requests are verified with the X-Hub-Signature-256 header', url: 'This tool cannot send a secret header, so the secret URL is the credential: treat it like a password' }[preset.auth]
        });
        if (req.body?.createTicket) {
          const raw = JSON.stringify({ ...sample, _flowticket_test: generateToken() });
          const outcome = await processor.processWebhook({
            channel, secrets, rawBody: raw, test: true,
            headers: { ...(preset.sampleHeaders || {}), ...authHeadersFor({ preset, rawBody: raw, secret: secrets.secret }) }
          });
          result = { outcome: outcome.outcome, ticketId: outcome.ticketId || null, reason: outcome.reason || outcome.errors?.join('; ') || null };
          checks.push({ name: 'Test message accepted', ok: outcome.outcome === 'created', detail: outcome.ticketId ? `Created ${outcome.ticketId}, labelled [Test]` : outcome.reason || outcome.errors?.join('; ') || outcome.outcome });
        }
      } else if (channel.channel_type === 'form') {
        const form = normalizeFormConfig(channel.config?.form);
        checks.push({
          name: 'Form page',
          ok: true,
          detail: `Visitors see "${form.title}"${form.askCategory ? ', can pick a category' : ''}${form.askPriority ? ' and an urgency' : ''}${form.customFields.length ? `, plus ${form.customFields.length} extra question(s)` : ''}`
        });
        const attach = attachmentSettings(channel.config?.form, channel.config, uploadLimits());
        checks.push({
          name: 'Attachments',
          ok: true,
          detail: attach.enabled
            ? `Visitors can attach up to ${attach.maxFiles} file${attach.maxFiles === 1 ? '' : 's'} of ${uploadPolicy.formatBytes(attach.maxFileBytes)} each (same file types as the rest of the app). Hourly caps: ${uploadPolicy.formatBytes(attach.visitorBytes)} per visitor, ${uploadPolicy.formatBytes(attach.formBytes)} for the whole form.`
            : 'Off: the form takes no files. Turn on "Allow attachments" to let people add screenshots or logs.'
        });
        const origins = channel.config?.allowed_origins || [];
        checks.push({
          name: 'Websites allowed to embed it',
          ok: true,
          detail: origins.length ? origins.join(', ') : 'None listed: the hosted page works; list your website to embed the form there'
        });
        if (req.body?.createTicket) {
          const outcome = await processor.processForm({
            channel, test: true, session: `test-${generateToken()}`,
            values: { subject: 'Test request from the web form', description: 'This ticket was created by the "Send test" button in Settings > Integrations.', email: 'form-setup-test@example.com', name: 'Form setup test', customFields: {} }
          });
          result = { outcome: outcome.outcome, ticketId: outcome.ticketId || null, reason: outcome.reason || null };
          checks.push({ name: 'Test request accepted', ok: outcome.outcome === 'created', detail: outcome.ticketId ? `Created ${outcome.ticketId}, labelled [Test]` : outcome.reason || outcome.outcome });
        }
      } else if (channel.channel_type === 'teams') {
        checks.push({
          name: 'Security token',
          ok: Boolean(secrets.security_token),
          detail: secrets.security_token ? 'Stored. Requests are accepted only when they are signed with it.' : 'Not set: every request is refused until you paste the security token that Teams showed when you created the outgoing webhook'
        });
        if (req.body?.createTicket && secrets.security_token) {
          // The request Teams would send, signed with the stored token, through the real pipeline (no call to Microsoft).
          const raw = Buffer.from(JSON.stringify({
            type: 'message', id: `test-${generateToken()}`, timestamp: new Date().toISOString(), channelId: 'msteams',
            from: { id: 'test-user', name: 'Setup test' }, text: '<at>FlowTicket</at> Test ticket from the Teams setup\nSent by the "Send test" button.'
          }), 'utf8');
          const outcome = await processor.processTeams({ channel, secrets, rawBody: raw, headers: { authorization: signTeamsBody(raw, secrets.security_token) }, test: true });
          result = { outcome: outcome.outcome, ticketId: outcome.ticketId || null, reason: outcome.reason || null };
          checks.push({ name: 'Test message accepted', ok: outcome.outcome === 'created', detail: outcome.ticketId ? `Created ${outcome.ticketId}, labelled [Test]` : outcome.reason || outcome.outcome });
        }
      } else {
        const creds = await store.loadSlackCredentials(req.user.tenantId);
        checks.push({ name: 'Slack connected', ok: Boolean(creds), detail: creds ? 'Bot token stored' : 'Connect Slack in the integrations list first' });
        checks.push({
          name: 'Signing secret',
          ok: Boolean(creds?.signing_secret),
          detail: creds?.signing_secret ? 'Requests are verified with your signing secret' : 'Add the Slack app Signing Secret to the Slack integration; unsigned requests are always rejected'
        });
        if (req.body?.createTicket && creds?.signing_secret) {
          // Same request Slack would send, signed with the stored signing secret, through the real pipeline (no call to Slack).
          const ts = Math.floor(Date.now() / 1000);
          const raw = new URLSearchParams({ command: '/ticket', text: 'Test ticket from the Slack setup | Sent by the "Send test" button.', user_name: 'setup-test', user_id: 'USETUP', team_id: 'TSETUP', trigger_id: `test-${generateToken()}` }).toString();
          const sig = `v0=${crypto.createHmac('sha256', creds.signing_secret).update(`v0:${ts}:${raw}`).digest('hex')}`;
          const outcome = await processor.processSlack({ channel, rawBody: raw, headers: { 'x-slack-signature': sig, 'x-slack-request-timestamp': String(ts) }, test: true });
          result = { outcome: outcome.outcome, ticketId: outcome.ticketId || null, reason: outcome.reason || null };
          checks.push({ name: 'Test command accepted', ok: outcome.outcome === 'created', detail: outcome.ticketId ? `Created ${outcome.ticketId}, labelled [Test]` : outcome.reason || outcome.outcome });
        }
      }
      if (req.body?.createTicket) await audit(req, 'inbound_channel_tested', 'inbound_channel', { channelId: channel.id, type: channel.channel_type, name: channel.name, outcome: result?.outcome || null });
      res.json({ success: checks.every((c) => c.ok), checks, result });
    } catch (error) {
      if (error instanceof TicketClientError) return res.json({ success: false, checks: [{ name: 'Ticket service', ok: false, detail: error.message }], result: null });
      onError(res, error, 'Channel test failed');
    }
  });

  return { publicRouter, adminRouter };
}
