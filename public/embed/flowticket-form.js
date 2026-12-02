/*
 * FlowTicket request form widget.
 *
 *   <div id="flowticket-form"></div>
 *   <script src="https://YOUR-HELPDESK/embed/flowticket-form.js" data-form="FORM-TOKEN" async></script>
 *
 * Options (data attributes on the script tag):
 *   data-form    required. The token of the form (Settings > Integrations > Connect your systems > Web forms).
 *   data-api     address of the FlowTicket API when it differs from the address the script came from.
 *   data-target  id of the element to draw the form in (default: flowticket-form, created in place if missing).
 *   data-mode    "inline" (default) or "button": a floating "Get help" button that opens the form.
 *   data-button  label of that button (default: Get help).
 *
 * If the form's administrator allows attachments, the widget shows an "Add files" area (same file types and limits as the rest of
 * FlowTicket; files are sent only together with the request and are visible to your support team only).
 *
 * The page you put this on must be listed under "Websites allowed to embed it" in the form's settings, otherwise the
 * browser blocks the request. The form is drawn inside a shadow root, so it neither inherits nor breaks your page styles.
 * No cookies, no tracking, no third-party requests: it only talks to your FlowTicket.
 */
(function () {
  'use strict';
  var script = document.currentScript;
  if (!script) return;
  var token = script.getAttribute('data-form');
  if (!token) { console.error('FlowTicket form: data-form is missing'); return; }
  var api = (script.getAttribute('data-api') || new URL(script.src, location.href).origin).replace(/\/+$/, '');
  var url = api + '/api/inbound/forms/' + encodeURIComponent(token);
  var mode = script.getAttribute('data-mode') === 'button' ? 'button' : 'inline';

  var CSS = [
    ':host{all:initial;display:block;font:16px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;color:#1d1d1f}',
    '*{box-sizing:border-box}',
    '.box{max-width:640px;margin:0 auto;padding:20px;border:1px solid #d2d2d7;border-radius:14px;background:#fff}',
    'h2{margin:0 0 6px;font-size:22px;line-height:1.25}',
    'p{margin:0 0 14px;color:#515154}',
    'label{display:block;margin:14px 0 6px;font-weight:600;font-size:15px}',
    'label small{font-weight:400;color:#6e6e73}',
    'input,select,textarea{display:block;width:100%;min-height:44px;padding:10px 12px;border:1px solid #86868b;border-radius:10px;font:inherit;background:#fff;color:inherit}',
    'textarea{min-height:130px;resize:vertical}',
    'input:focus,select:focus,textarea:focus,button:focus-visible{outline:3px solid #0a64d8;outline-offset:2px}',
    '.err{margin:6px 0 0;color:#b3261e;font-size:14px}',
    '.fields-error{margin:16px 0 0;padding:10px 12px;border:1px solid #b3261e;border-radius:10px;color:#b3261e;background:#fdecea}',
    'button{min-height:44px;padding:0 20px;border:0;border-radius:10px;font:inherit;font-weight:600;background:#0a64d8;color:#fff;cursor:pointer}',
    'button[disabled]{opacity:.6;cursor:default}',
    'button.secondary{background:#f5f5f7;color:#1d1d1f;border:1px solid #d2d2d7}',
    '.row{margin-top:18px}',
    '.ref{font:600 26px ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.03em;margin:4px 0}',
    '.files{margin-top:14px;padding:14px;border:1px dashed #86868b;border-radius:10px}',
    '.files.drag{border-color:#0a64d8;background:rgba(10,100,216,.06)}',
    '.files p{margin:0 0 10px;font-size:14px}',
    '.files ul{list-style:none;margin:12px 0 0;padding:0}',
    '.files li{display:flex;align-items:flex-start;gap:8px;margin:0 0 8px;padding:4px 4px 4px 12px;border:1px solid #d2d2d7;border-radius:10px}',
    '.files li.bad{border-color:#b3261e}',
    '.files li .name{flex:1;min-width:0;padding:10px 0;word-break:break-word;font-size:15px}',
    '.files li .name small{color:#6e6e73}',
    '.files li .why{display:block;margin-top:2px;color:#b3261e;font-size:14px}',
    '.files li button{min-width:44px;padding:0;background:transparent;color:inherit;border:0;font-size:22px;line-height:1}',
    '.bar{height:8px;margin:12px 0 4px;border-radius:99px;background:#e5e5ea;overflow:hidden}',
    '.bar>div{height:100%;width:0;background:#0a64d8;transition:width .2s}',
    '.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}',
    '.note{margin:16px 0 0;padding:10px 12px;border:1px solid #b26a00;border-radius:10px;background:#fff4e0;color:#1d1d1f}',
    '.hp{position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}',
    '.fab{position:fixed;right:20px;bottom:20px;z-index:2147483000;box-shadow:0 6px 20px rgba(0,0,0,.25);border-radius:999px;padding:0 22px}',
    '.panel{position:fixed;right:20px;bottom:80px;z-index:2147483000;width:min(440px,calc(100vw - 24px));max-height:calc(100vh - 100px);overflow:auto;border-radius:14px;box-shadow:0 12px 40px rgba(0,0,0,.3)}',
    '@media (prefers-color-scheme:dark){.files li{border-color:#3a3a3c}.bar{background:#3a3a3c}.note{background:#3a2a10;color:#f5f5f7}:host{color:#f5f5f7}.box{background:#1c1c1e;border-color:#3a3a3c}p{color:#aeaeb2}input,select,textarea{background:#2c2c2e;border-color:#636366}button.secondary{background:#2c2c2e;color:#f5f5f7;border-color:#3a3a3c}label small{color:#aeaeb2}}'
  ].join('\n');

  var host, root, surface, formState = null, session = '';

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === 'text') node.textContent = attrs[k];
      else if (k === 'class') node.className = attrs[k];
      else node.setAttribute(k, attrs[k]);
    });
    (children || []).forEach(function (c) { if (c) node.appendChild(c); });
    return node;
  }

  function mount() {
    if (mode === 'button') {
      host = document.createElement('div');
      document.body.appendChild(host);
    } else {
      var targetId = script.getAttribute('data-target') || 'flowticket-form';
      host = document.getElementById(targetId);
      if (!host) {
        host = document.createElement('div');
        host.id = targetId;
        script.parentNode.insertBefore(host, script);
      }
    }
    root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    root.appendChild(el('style', { text: CSS }));
    surface = el('div');
    if (mode !== 'button') root.appendChild(surface);
  }

  function clear() {
    while (surface.firstChild) surface.removeChild(surface.firstChild);
  }

  function request(method, body) {
    return fetch(url, {
      method: method,
      credentials: 'omit',
      headers: method === 'POST' ? { 'Content-Type': 'application/json', Accept: 'application/json' } : { Accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { status: r.status, ok: r.ok, body: j }; }); });
  }

  function upload(body, files, onProgress) {
    return new Promise(function (resolve, reject) {
      var data = new FormData();
      Object.keys(body).forEach(function (k) {
        var v = body[k];
        if (v === undefined || v === null) return;
        data.append(k, k === 'custom_fields' ? JSON.stringify(v) : String(v));
      });
      files.forEach(function (f) { data.append('files', f, f.name); });
      var xhr = new XMLHttpRequest();
      xhr.open('POST', url);
      xhr.setRequestHeader('Accept', 'application/json');
      xhr.upload.onprogress = function (e) { if (e.lengthComputable) onProgress(Math.min(1, e.loaded / e.total)); };
      xhr.onerror = xhr.ontimeout = function () { reject(new Error('network')); };
      xhr.onload = function () {
        var j = {};
        try { j = JSON.parse(xhr.responseText); } catch (e) { j = {}; }
        resolve({ status: xhr.status, ok: xhr.status >= 200 && xhr.status < 300, body: j });
      };
      xhr.timeout = 600000;
      xhr.send(data);
    });
  }

  var BLOCKED = 'exe dll com bat cmd scr pif msi msp mst jar war class js mjs cjs jse vbs vbe wsf wsh ps1 psm1 psd1 hta lnk url reg cpl inf scf gadget chm sh bash zsh csh ksh command php php3 php4 php5 php7 phtml phar asp aspx jsp jspx cgi pl py rb html htm xhtml shtml svg svgz swf dmg pkg app deb rpm apk ipa iso img docm xlsm pptm dotm xltm potm sys ocx vb wsc'.split(' ');
  function fmtBytes(n) { return n >= 1048576 ? (Math.round(n / 104857.6) / 10) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' B'; }
  function fileProblem(file, a) {
    if (file.size === 0) return 'The file is empty (0 bytes).';
    if (file.size > a.maxFileBytes) return 'The file is ' + fmtBytes(file.size) + '. Files can be up to ' + fmtBytes(a.maxFileBytes) + '.';
    var parts = file.name.split('.');
    var ext = parts.length > 1 ? parts[parts.length - 1].toLowerCase() : '';
    if (!ext) return 'The file has no extension, so its type cannot be checked. Supported: ' + a.summary + '.';
    var inner = parts.slice(1, -1).map(function (p) { return p.trim().toLowerCase(); }).filter(function (p) { return BLOCKED.indexOf(p) >= 0; })[0];
    if (inner) return 'The name contains ".' + inner + '", which looks like a program or script. Rename the file and try again.';
    if (BLOCKED.indexOf(ext) >= 0 || a.extensions.indexOf(ext) < 0) return '.' + ext + ' files are not supported. Supported: ' + a.summary + '.';
    return null;
  }

  function load() {
    return request('GET').then(function (r) {
      if (!r.ok || !r.body.form) throw new Error(r.status === 403 ? 'This website is not allowed to use this form.' : r.status === 404 ? 'This form is not available.' : 'The form could not be loaded.');
      formState = r.body.form;
      session = r.body.session;
    });
  }

  function message(text, retry) {
    clear();
    var box = el('div', { class: 'box', role: 'alert' }, [el('p', { text: text })]);
    if (retry) {
      var b = el('button', { type: 'button', text: 'Try again' });
      b.onclick = start;
      box.appendChild(b);
    }
    return box;
  }

  function field(form, id, labelText, input, optional) {
    var l = el('label', { for: id }, [document.createTextNode(labelText)]);
    if (optional) l.appendChild(el('small', { text: ' (optional)' }));
    var err = el('p', { class: 'err', id: id + '-err', hidden: '' });
    input.id = id;
    input.setAttribute('aria-describedby', id + '-err');
    form.appendChild(l);
    form.appendChild(input);
    form.appendChild(err);
    return err;
  }

  function render() {
    clear();
    var f = formState;
    var box = el('div', { class: 'box' });
    box.appendChild(el('h2', { text: f.title }));
    if (f.intro) box.appendChild(el('p', { text: f.intro }));
    var form = el('form', { novalidate: '' });
    var inputs = {}, errors = {};
    function add(key, labelText, input, optional) { inputs[key] = input; errors[key] = field(form, 'ft-' + key, labelText, input, optional); }
    if (f.askName) add('name', 'Your name', el('input', { type: 'text', autocomplete: 'name', maxlength: '100' }));
    add('email', 'Your e-mail address', el('input', { type: 'email', autocomplete: 'email', maxlength: '254' }));
    add('subject', 'What do you need help with?', el('input', { type: 'text', maxlength: '200' }));
    add('description', 'Tell us more', el('textarea', { maxlength: '10000' }));
    if (f.askCategory) {
      var cat = el('select', {}, [el('option', { value: '', text: 'Choose a category' })].concat(f.categories.map(function (c) { return el('option', { value: c, text: c }); })));
      add('category', 'Category', cat);
    }
    if (f.askPriority) {
      var pr = el('select', {}, [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['critical', 'Urgent']].map(function (p) { return el('option', { value: p[0], text: p[1] }); }));
      pr.value = 'medium';
      add('priority', 'How urgent is it?', pr);
    }
    (f.customFields || []).forEach(function (c) {
      var input;
      if (c.type === 'select') input = el('select', {}, [el('option', { value: '', text: 'Choose one' })].concat(c.options.map(function (o) { return el('option', { value: o, text: o }); })));
      else if (c.type === 'textarea') input = el('textarea', { maxlength: '1000' });
      else input = el('input', { type: c.type === 'email' || c.type === 'date' ? c.type : 'text', maxlength: '1000' });
      add('cf.' + c.name, c.label, input, !c.required);
    });
    var att = f.attachments && f.attachments.enabled ? f.attachments : null;
    var picked = [], idSeq = 0, progressBar = null, progressText = null, announce = null, addBtn = null, list = null;
    if (att) {
      var fileInput = el('input', { type: 'file', multiple: '', accept: att.extensions.map(function (e) { return '.' + e; }).join(','), tabindex: '-1', 'aria-hidden': 'true', class: 'sr' });
      addBtn = el('button', { type: 'button', class: 'secondary', text: 'Add files' });
      list = el('ul', { 'aria-label': 'Files to send' });
      list.hidden = true;
      progressBar = el('div', { class: 'bar', role: 'progressbar', 'aria-label': 'Upload progress', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': '0' }, [el('div')]);
      progressBar.hidden = true;
      progressText = el('p', { hidden: '' });
      announce = el('p', { class: 'sr', role: 'status', 'aria-live': 'polite' });
      var zone = el('div', { class: 'files', role: 'group', 'aria-labelledby': 'ft-files-label' }, [
        el('label', { id: 'ft-files-label', text: 'Attachments' }),
        el('p', { text: 'Screenshots, logs or documents help us solve it faster. Up to ' + att.maxFiles + ' file' + (att.maxFiles === 1 ? '' : 's') + ', ' + fmtBytes(att.maxFileBytes) + ' each. Supported: ' + att.summary + '.' }),
        addBtn, fileInput, list, progressBar, progressText, announce
      ]);
      zone.querySelector('label').appendChild(el('small', { text: ' (optional)' }));
      var renderList = function () {
        while (list.firstChild) list.removeChild(list.firstChild);
        list.hidden = picked.length === 0;
        picked.forEach(function (p) {
          var name = el('div', { class: 'name' }, [document.createTextNode(p.name)]);
          if (p.file) name.appendChild(el('small', { text: ' (' + fmtBytes(p.size) + ')' }));
          if (p.error) name.appendChild(el('span', { class: 'why', text: p.error }));
          var rm = el('button', { type: 'button', 'aria-label': 'Remove ' + p.name, text: '\u00d7' });
          rm.onclick = function () {
            picked = picked.filter(function (x) { return x !== p; });
            announce.textContent = 'File removed.';
            renderList();
            addBtn.focus();
          };
          list.appendChild(el('li', { class: p.error ? 'bad' : '' }, [name, rm]));
        });
        addBtn.disabled = picked.filter(function (p) { return p.file; }).length >= att.maxFiles;
      };
      var addFiles = function (fileList) {
        Array.prototype.slice.call(fileList || []).forEach(function (file) {
          var count = picked.filter(function (p) { return p.file; }).length;
          var why = fileProblem(file, att) || (count >= att.maxFiles ? 'Only ' + att.maxFiles + ' file' + (att.maxFiles === 1 ? '' : 's') + ' can be attached at once.' : null);
          picked.push(why ? { name: file.name, size: 0, error: why } : { name: file.name, size: file.size, file: file });
        });
        announce.textContent = 'File added.';
        renderList();
        fileInput.value = '';
      };
      addBtn.onclick = function () { fileInput.click(); };
      fileInput.onchange = function () { addFiles(fileInput.files); };
      zone.ondragover = function (e) { e.preventDefault(); zone.classList.add('drag'); };
      zone.ondragleave = function () { zone.classList.remove('drag'); };
      zone.ondrop = function (e) { e.preventDefault(); zone.classList.remove('drag'); addFiles(e.dataTransfer && e.dataTransfer.files); };
      form.appendChild(zone);
    }
    var hp = el('div', { class: 'hp', 'aria-hidden': 'true' }, [el('label', { for: 'ft-website', text: 'Leave this empty' }), el('input', { id: 'ft-website', type: 'text', tabindex: '-1', autocomplete: 'off' })]);
    form.appendChild(hp);
    var summary = el('p', { class: 'fields-error', role: 'alert', hidden: '' });
    form.appendChild(summary);
    var submit = el('button', { type: 'submit', text: f.submitLabel });
    form.appendChild(el('div', { class: 'row' }, [submit]));

    function showErrors(map) {
      var first = null;
      Object.keys(errors).forEach(function (k) { errors[k].hidden = true; errors[k].textContent = ''; inputs[k].removeAttribute('aria-invalid'); });
      Object.keys(map).forEach(function (k) {
        var key = k.indexOf('custom_fields.') === 0 ? 'cf.' + k.slice(14) : k;
        if (errors[key]) { errors[key].hidden = false; errors[key].textContent = map[k]; inputs[key].setAttribute('aria-invalid', 'true'); first = first || inputs[key]; }
      });
      summary.hidden = !first;
      summary.textContent = first ? 'Please check the highlighted answers.' : '';
      if (first) first.focus();
    }

    function values() {
      var cf = {};
      (f.customFields || []).forEach(function (c) { cf[c.name] = inputs['cf.' + c.name].value; });
      return {
        name: inputs.name ? inputs.name.value : '', email: inputs.email.value, subject: inputs.subject.value, description: inputs.description.value,
        category: inputs.category ? inputs.category.value : '', priority: inputs.priority ? inputs.priority.value : undefined,
        custom_fields: cf, website: hp.querySelector('input').value
      };
    }

    function local(v) {
      var m = {};
      if (f.askName && !v.name.trim()) m.name = 'Please tell us your name.';
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.email.trim())) m.email = v.email.trim() ? 'That e-mail address does not look right.' : 'Please enter your e-mail address so we can reach you.';
      if (v.subject.trim().length < 3) m.subject = 'Please give your request a short title (at least 3 characters).';
      if (v.description.trim().length < 5) m.description = 'Please describe what you need (at least a few words).';
      if (f.askCategory && !v.category) m.category = 'Please choose a category.';
      (f.customFields || []).forEach(function (c) { if (c.required && !String(v.custom_fields[c.name] || '').trim()) m['custom_fields.' + c.name] = c.label + ' is required.'; });
      return m;
    }

    function send(v, attempt) {
      var body = {}; Object.keys(v).forEach(function (k) { body[k] = v[k]; }); body.session = session;
      var sendable = picked.filter(function (p) { return p.file; });
      var go = sendable.length
        ? upload(body, sendable.map(function (p) { return p.file; }), function (x) {
            var pct = Math.round(x * 100);
            progressBar.hidden = false; progressText.hidden = false;
            progressBar.setAttribute('aria-valuenow', String(pct));
            progressBar.firstChild.style.width = pct + '%';
            progressText.textContent = pct < 100 ? 'Sending files\u2026 ' + pct + '%' : 'Files sent. Creating your request\u2026';
          })
        : request('POST', body);
      return go.then(function (r) {
        if (progressBar) { progressBar.hidden = true; progressText.hidden = true; }
        if (r.ok && r.body.reference) return done(r.body.reference, r.body.attachments);
        if (r.status === 400 && r.body.code === 'SESSION' && attempt === 0) {
          return load().then(function () { return new Promise(function (res) { setTimeout(res, 2300); }); }).then(function () { return send(v, 1); });
        }
        if (r.status === 400 && r.body.code === 'INVALID') {
          showErrors(r.body.fields || {});
          if (Array.isArray(r.body.fileErrors) && r.body.fileErrors.length) {
            r.body.fileErrors.forEach(function (fe) { if (sendable[fe.index]) sendable[fe.index].error = fe.message; });
            picked.forEach(function (p) { if (p.error && p.file) { p.file = null; p.size = 0; } });
            renderList();
            summary.hidden = false;
            summary.textContent = 'Some files cannot be attached. Remove them (or choose other files), then send again.';
            list.querySelector('button').focus();
          }
          return null;
        }
        summary.hidden = false;
        summary.textContent = r.status === 403 ? 'This website is not allowed to use this form.' : (r.body.error || 'Something went wrong. Please try again.');
        return null;
      });
    }

    form.onsubmit = function (e) {
      e.preventDefault();
      if (picked.some(function (p) { return p.error; })) {
        summary.hidden = false;
        summary.textContent = 'Some files cannot be attached. Remove them (or choose other files), then send again.';
        list.querySelector('button').focus();
        return;
      }
      var v = values();
      var m = local(v);
      showErrors(m);
      if (Object.keys(m).length) return;
      submit.disabled = true; submit.textContent = 'Sending…';
      send(v, 0).catch(function () { if (progressBar) { progressBar.hidden = true; progressText.hidden = true; } summary.hidden = false; summary.textContent = 'We could not reach the server. Your answers are still here: try again.'; })
        .then(function () { if (submit.isConnected) { submit.disabled = false; submit.textContent = f.submitLabel; } });
    };
    box.appendChild(form);
    surface.appendChild(box);
    return box;
  }

  function done(reference, attachments) {
    clear();
    var h = el('h2', { text: 'Request sent', tabindex: '-1' });
    var box = el('div', { class: 'box', role: 'status' }, [
      h, el('p', { text: formState.successMessage }), el('p', { text: 'Your reference' }), el('p', { class: 'ref', text: reference }),
      el('p', { text: 'Quote this if you contact us about your request.' })
    ]);
    if (attachments && attachments.skipped && attachments.skipped.length) {
      var note = el('div', { class: 'note', role: 'alert' }, [el('strong', { text: 'Your request was sent, but we could not attach ' + (attachments.skipped.length === 1 ? 'this file' : 'these files') + ':' })]);
      var ul = el('ul');
      attachments.skipped.forEach(function (x) { ul.appendChild(el('li', { text: x.name + ': ' + x.reason })); });
      note.appendChild(ul);
      box.appendChild(note);
    }
    var again = el('button', { type: 'button', class: 'secondary', text: 'Send another request' });
    again.onclick = start;
    box.appendChild(again);
    surface.appendChild(box);
    h.focus();
  }

  function start() {
    clear();
    surface.appendChild(el('div', { class: 'box', 'aria-busy': 'true' }, [el('p', { text: 'Loading…' })]));
    load().then(function () { return render(); }).catch(function (e) { surface.appendChild(message(e instanceof TypeError ? 'The form could not be loaded. Check your connection. If you run this website, make sure it is listed under "Websites allowed to embed it" in the form settings.' : e.message, true)); });
  }

  function init() {
    mount();
    if (mode === 'button') {
      var open = false;
      var fab = el('button', { type: 'button', class: 'fab', 'aria-expanded': 'false', text: script.getAttribute('data-button') || 'Get help' });
      root.appendChild(fab);
      fab.onclick = function () {
        open = !open;
        fab.setAttribute('aria-expanded', String(open));
        if (open) {
          surface = el('div', { class: 'panel', role: 'dialog', 'aria-label': 'Request form' });
          root.appendChild(surface);
          start();
        } else if (surface.parentNode) {
          surface.parentNode.removeChild(surface);
        }
      };
    } else {
      start();
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
