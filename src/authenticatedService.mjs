import { createHash, randomBytes } from 'node:crypto';

export function createWsseHeader(username, password, nonce = randomBytes(16).toString('hex'), created = new Date().toISOString()) {
  // Emarsys legacy WSSE uses base64 of the SHA-1 HEX text, not raw digest bytes.
  const hex = createHash('sha1').update(nonce + created + password).digest('hex');
  const digest = Buffer.from(hex).toString('base64');
  return `UsernameToken Username="${username}", PasswordDigest="${digest}", Nonce="${nonce}", Created="${created}"`;
}

export async function getEmarsys(credentials, fetchImpl = fetch) {
  const { API_USERNAME, API_PASSWORD } = credentials || {};
  if (typeof API_USERNAME !== 'string' || !API_USERNAME || /["\r\n]/.test(API_USERNAME) || typeof API_PASSWORD !== 'string' || !API_PASSWORD) {
    throw new Error('Invalid Emarsys credentials');
  }
  return {
    async put(path, payload) {
      if (path !== '/contact/?create_if_not_exists=1') throw new Error('Unsupported Emarsys endpoint');
      const response = await fetchImpl(`https://api.emarsys.net/api/v2${path}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', 'X-WSSE': createWsseHeader(API_USERNAME, API_PASSWORD) },
        body: JSON.stringify(payload),
        redirect: 'error',
        signal: AbortSignal.timeout(60_000),
      });
      // Do not include response bodies: errors may contain contact PII.
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`Emarsys HTTP ${response.status}`);
      }
      let result;
      try { result = await response.json(); } catch { throw new Error('Invalid Emarsys JSON response'); }
      if (result.replyCode !== 0 && result.replyCode !== '0') throw new Error('Emarsys rejected contact batch');
      return result;
    },
  };
}
