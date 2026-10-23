import { createHash, randomBytes } from 'node:crypto';

export function createWsseHeader(username, password, nonce = randomBytes(16).toString('hex'), created = new Date().toISOString()) {
  // Emarsys legacy WSSE uses base64 of the SHA-1 HEX text, not raw digest bytes.
  const hex = createHash('sha1').update(nonce + created + password).digest('hex');
  const digest = Buffer.from(hex).toString('base64');
  return `UsernameToken Username="${username}", PasswordDigest="${digest}", Nonce="${nonce}", Created="${created}"`;
}

const numericCode = value => /^(?:0|[1-9]\d{0,5})$/.test(String(value)) ? Number(value) : undefined;

// The existing deletion integration represents per-contact errors as {"2008": "..."}.
function rejectionCodes(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const explicit = value.errorCode ?? value.replyCode ?? value.code;
    if (explicit !== undefined) return [numericCode(explicit)].filter(code => code !== undefined);
    return Object.keys(value).map(numericCode).filter(code => code !== undefined);
  }
  return [numericCode(value)].filter(code => code !== undefined);
}
function isAbsent(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  // Only the known code-keyed response is accepted; unknown shapes still fail.
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0] === '2008';
}

export class EmarsysRequestError extends Error {
  constructor(message, operation, status, result, partial = false) {
    super(message);
    const errors = partial && result?.data?.errors;
    this.diagnostics = {
      service: 'emarsys', operation,
      httpStatus: numericCode(status), replyCode: numericCode(result?.replyCode),
      rejectedCount: errors ? Object.keys(errors).length : undefined,
      rejectionCodes: errors ? [...new Set(Object.values(errors).flatMap(rejectionCodes))] : undefined,
    };
  }
}

export async function getEmarsys(credentials, fetchImpl = fetch) {
  const { API_USERNAME, API_PASSWORD } = credentials || {};
  if (typeof API_USERNAME !== 'string' || !API_USERNAME || /["\r\n]/.test(API_USERNAME) || typeof API_PASSWORD !== 'string' || !API_PASSWORD) {
    throw new Error('Invalid Emarsys credentials');
  }
  async function request(method, path, payload) {
    const operation = path === '/contact/delete' ? 'deleteContacts' : 'upsertContacts';
    const response = await fetchImpl(`https://api.emarsys.net/api/v2${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-WSSE': createWsseHeader(API_USERNAME, API_PASSWORD) },
      body: JSON.stringify(payload),
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
    });
    // Read error bodies only in memory; retain numeric codes, never replyText or contact keys.
    let result;
    try { result = await response.json(); } catch {
      throw new EmarsysRequestError('Invalid Emarsys JSON response', operation, response.status);
    }
    if (!response.ok) throw new EmarsysRequestError(`Emarsys HTTP ${response.status}`, operation, response.status, result);
    if (operation === 'deleteContacts' && payload['3'].length === 1 && numericCode(result?.replyCode) === 2008) {
      return { replyCode: 0, data: { errors: {} }, alreadyAbsent: 1 };
    }
    if (result?.replyCode !== 0 && result?.replyCode !== '0') {
      throw new EmarsysRequestError('Emarsys rejected contact batch', operation, response.status, result);
    }
    return result;
  }
  return {
    async put(path, payload) {
      if (path !== '/contact/?create_if_not_exists=1') throw new Error('Unsupported Emarsys endpoint');
      return request('PUT', path, payload);
    },
    async deleteContactsByEmail(emails) {
      if (!Array.isArray(emails) || !emails.length || emails.length > 1000 ||
          emails.some(email => typeof email !== 'string' || !email.trim()) ||
          new Set(emails).size !== emails.length) {
        throw new Error('Expected 1 to 1000 unique non-empty contact emails');
      }
      const result = await request('POST', '/contact/delete', { key_id: '3', '3': emails });
      const errors = result.data?.errors || {};
      const entries = Object.entries(errors);
      // Accept only rejections mapped to a submitted email (or its batch index).
      const knownMissing = entries.every(([key, value]) =>
        (emails.includes(key) || (/^(0|[1-9]\d*)$/.test(key) && Number(key) < emails.length)) && isAbsent(value));
      if (entries.length && !knownMissing) {
        throw new EmarsysRequestError('Emarsys rejected one or more contact deletions', 'deleteContacts', undefined, result, true);
      }
      result.alreadyAbsent = (result.alreadyAbsent || 0) + entries.length;
      return result;
    },
  };
}
