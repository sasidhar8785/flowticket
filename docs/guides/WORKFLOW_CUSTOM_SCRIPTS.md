# Workflow custom scripts and data transforms

## data_transform (safe, always available)

A declarative mapping, no code is executed. Result goes to a workflow variable (`targetVariable`) that later nodes read as `{{name}}`.

| type | settings |
|---|---|
| extract | `sourceField` (`ticket.title`, `payload.items[0].name`, `$.vars.total`), optional `defaultValue` |
| format | `template` with `{{path | filter | filter:arg}}`; filters: `upper lower trim title truncate:N default:X date json join:SEP length number:N urlencode` |
| calculate | `expression`: numbers, paths, `+ - * / % ( )`, `round floor ceil abs min max sum`; optional `precision` |
| lookup | `sourceField`, `lookupTable` (JSON object), `defaultValue`, optional `failIfMissing` |
| map | `mappings`: JSON list of `{to, from | value | template, op?}`, `op`: `copy upper lower trim string number boolean length join first last` |

Limits: paths at most 10 deep, templates 4000 characters, expressions 500, 1000 lookup entries, 50 mappings, 64 KB result. There is
no eval, no `Function` and no regular expression built from workflow data.

## custom_script (powerful, OFF by default)

`custom_script` runs a JavaScript function body written by a workflow editor. **It only runs when a workspace admin turns on
"Allow custom scripts" in Workflows > Settings** (`PUT /api/workflows/settings {"customScriptsEnabled": true}`; stored in
`tenant_settings.settings.workflowCustomScriptsEnabled`). With the switch off the node fails with
`SCRIPTS_DISABLED`; test runs obey the same switch.

What a script gets: `ticket`, `vars`, `trigger`, `payload` (frozen JSON copies, read-only) and a `console` whose output
(max 50 lines) is kept in the run log. It `return`s a JSON value, stored in `targetVariable` (default `script_result`).
Scripts are synchronous (no `await`, no timers), have no `require`, `process`, `fetch`, `Buffer`, file system or network,
cannot change the ticket (use the other actions with the script's result), and `eval` / `new Function` / WebAssembly
compilation are disabled.

Limits per run: 1 s wall clock by default (`timeoutMs` 50 to 5000), 64 MB heap, 20,000 characters of script,
64 KB result, 512 KB input, at most 4 scripts at once.

### How it is isolated, and the risk that remains

Each run starts a fresh worker thread (own V8 isolate with a hard heap cap, empty environment, no inherited secrets) that builds a
`node:vm` context containing nothing but objects created inside that context from JSON, so the script never holds a reference to
an object of the service's realm (the usual `this.constructor.constructor("return process")()` escape only reaches the
sandbox's own `Function`). The timeout covers parsing, running and serialising; a hard `terminate()` backs it up.

`node:vm` is **not** a security boundary on its own, and the Node.js documentation says so. A vulnerability in V8 or Node could let a
malicious script escape the context; inside the worker it would still be inside the workflow service process (same user, same
network, same files). Therefore:

* leave scripts off unless the people who can edit workflows are trusted as much as an admin of the service;
* turn them on per workspace, not globally; the setting change is logged (`[workflow-settings]`);
* keep Node.js patched; for untrusted authors run the workflow service in a container without credentials for other systems;
* prefer `data_transform` and the built-in actions, which cover most needs without code.
