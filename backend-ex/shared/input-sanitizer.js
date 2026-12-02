/**
 * XSS sanitising of request input, shared by the API gateway (every /api request) and the MCP server (tool arguments
 * never pass through the gateway's /api middleware chain, so they get the very same treatment before they reach a service).
 *
 * Strings are passed through `xss` and trimmed. Credential-like fields (password, token, secret, ...) are left
 * byte-for-byte: HTML-escaping a password would silently change it.
 */
import xss from 'xss';

const RAW_FIELDS = /^(password|currentPassword|newPassword|confirmPassword|oldPassword|token|refreshToken|accessToken|secret|client_secret|code)$/i;

/**
 * xss escapes every `<` and `>` it does not recognise as markup, so ordinary text such as "Login -> loop" or
 * "CPU < 90" came back as "Login -&gt; loop". A `>` can never open a tag and a `<` followed by anything but a letter,
 * `/`, `!` or `?` cannot either, so those are restored; everything that could start a tag stays escaped
 * ("<script>" is still "&lt;script>"; the HTML parser shows it as text).
 */
export function restoreHarmlessAngles(text) {
  return text.replace(/&gt;/g, '>').replace(/&lt;(?![A-Za-z/!?])/g, '<');
}

export function sanitizeValue(value) {
  if (typeof value === 'string') return restoreHarmlessAngles(xss(value)).trim();
  if (Array.isArray(value)) return value.map(sanitizeValue);
  if (value && typeof value === 'object') {
    const sanitized = {};
    for (const key of Object.keys(value)) {
      sanitized[key] = RAW_FIELDS.test(key) && typeof value[key] === 'string' ? value[key] : sanitizeValue(value[key]);
    }
    return sanitized;
  }
  return value;
}
