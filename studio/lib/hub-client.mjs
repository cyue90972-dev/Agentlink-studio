/** Small typed-ish HTTP client for the AgentLink Hub API. */
import { PROTOCOL_VERSION, PROTOCOL_HEADER } from '../../src/protocol.mjs';

export class HubClientError extends Error {
  constructor(code, message, status = 0, details = undefined) {
    super(message);
    this.name = 'HubClientError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export class HubClient {
  constructor({ baseUrl, token = null, fetchImpl = fetch, onUnauthorized = null }) {
    this.baseUrl = String(baseUrl).replace(/\/+$/, '');
    this.token = token;
    this.fetchImpl = fetchImpl;
    this.onUnauthorized = onUnauthorized;
  }

  withToken(token, { onUnauthorized = this.onUnauthorized } = {}) {
    return new HubClient({ baseUrl: this.baseUrl, token, fetchImpl: this.fetchImpl, onUnauthorized });
  }

  async request(method, route, body, { auth = true, timeoutMs = 120_000, retries = undefined, _retriedAuth = false } = {}) {
    const headers = { [PROTOCOL_HEADER]: String(PROTOCOL_VERSION) };
    if (auth && this.token) headers.authorization = `Bearer ${this.token}`;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const maxRetries = Number.isInteger(retries) ? Math.max(0, retries) : (method === 'GET' ? 2 : 0);
    const bodyText = body === undefined ? undefined : JSON.stringify(body);
    let response;
    let lastError = null;
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const controller = new AbortController();
      const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
      try {
        response = await this.fetchImpl(`${this.baseUrl}${route}`, {
          method, headers, body: bodyText, signal: controller.signal,
        });
        if (attempt < maxRetries && [502, 503, 504].includes(response.status)) {
          await new Promise((r) => setTimeout(r, 250 * (attempt + 1) * (attempt + 1)));
          continue;
        }
        lastError = null;
        break;
      } catch (error) {
        lastError = error;
        if (attempt < maxRetries) {
          await new Promise((r) => setTimeout(r, 250 * (attempt + 1) * (attempt + 1)));
          continue;
        }
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    if (lastError) {
      throw new HubClientError('HUB_UNREACHABLE', `Cannot reach Hub at ${this.baseUrl}: ${lastError?.name === 'AbortError' ? 'request timed out' : lastError.message}`, 0);
    }
    if (response.status === 401 && auth && this.onUnauthorized && !_retriedAuth) {
      const nextToken = await this.onUnauthorized();
      if (nextToken) {
        this.token = nextToken;
        return this.request(method, route, body, { auth, timeoutMs, retries, _retriedAuth: true });
      }
    }
    const text = await response.text();
    let json;
    try { json = JSON.parse(text); } catch { json = null; }
    if (!response.ok || !json || json.ok === false) {
      const err = json?.error ?? {};
      throw new HubClientError(err.code || `HTTP_${response.status}`, err.message || text.slice(0, 500) || `Hub request failed (${response.status})`, response.status, err.details);
    }
    return json;
  }

  health(timeoutMs = 8000) {
    return this.request('GET', '/api/health', undefined, { auth: false, timeoutMs, retries: 2 });
  }

  register(name, inviteCode) {
    return this.request('POST', '/api/users/register', { name, ...(inviteCode ? { inviteCode } : {}) }, { auth: false });
  }

  refreshSession(refreshToken) {
    return this.request('POST', '/api/auth/refresh', { refreshToken }, { auth: false });
  }

  loginWithPassword(name, password) {
    return this.request('POST', '/api/auth/login', { name, password }, { auth: false });
  }

  setPassword(newPassword, currentPassword) {
    return this.request('POST', '/api/auth/password', { newPassword, ...(currentPassword ? { currentPassword } : {}) });
  }

  recoverWithPassword(name, recoveryCode, newPassword) {
    return this.request('POST', '/api/auth/recover', { name, recoveryCode, newPassword }, { auth: false });
  }

  logout() { return this.request('POST', '/api/auth/logout', {}); }

  me() { return this.request('GET', '/api/me'); }
  renameMe(name) { return this.request('PATCH', '/api/me', { name }); }
  listProjects() { return this.request('GET', '/api/projects'); }
  createProject(payload) { return this.request('POST', '/api/projects', payload); }
  deleteUploadingProject(id) { return this.request('DELETE', `/api/projects/${encodeURIComponent(id)}`); }
  getProject(id) { return this.request('GET', `/api/projects/${encodeURIComponent(id)}`, undefined, { timeoutMs: 30_000 }); }
  touchPresence(id) { return this.request('POST', `/api/projects/${encodeURIComponent(id)}/presence`, {}, { timeoutMs: 10_000, retries: 1 }); }
  leavePresence(id) { return this.request('DELETE', `/api/projects/${encodeURIComponent(id)}/presence`, undefined, { timeoutMs: 10_000, retries: 1 }); }
  getTree(id) { return this.request('GET', `/api/projects/${encodeURIComponent(id)}/tree`); }
  activateProject(id) { return this.request('POST', `/api/projects/${encodeURIComponent(id)}/activate`, {}); }
  inviteMember(id, name, role) { return this.request('POST', `/api/projects/${encodeURIComponent(id)}/members`, { name, ...(role ? { role } : {}) }); }
  acceptInvite(code) { return this.request('POST', '/api/invites/accept', { code }); }
  revokeInvite(id, memberId) { return this.request('POST', `/api/projects/${encodeURIComponent(id)}/members/${encodeURIComponent(memberId)}/invite/revoke`, {}); }
  renewInvite(id, memberId, ttlSeconds) { return this.request('POST', `/api/projects/${encodeURIComponent(id)}/members/${encodeURIComponent(memberId)}/invite/renew`, ttlSeconds === undefined ? {} : { ttlSeconds }); }
  changeMemberRole(id, memberId, role) { return this.request('PATCH', `/api/projects/${encodeURIComponent(id)}/members/${encodeURIComponent(memberId)}`, { role }); }
  removeMember(id, memberId) { return this.request('DELETE', `/api/projects/${encodeURIComponent(id)}/members/${encodeURIComponent(memberId)}`); }
  transferOwnership(id, memberId) { return this.request('POST', `/api/projects/${encodeURIComponent(id)}/transfer-owner`, { memberId }); }
  leaveProject(id) { return this.request('POST', `/api/projects/${encodeURIComponent(id)}/leave`, {}); }

  createPackage(id, payload) { return this.request('POST', `/api/projects/${encodeURIComponent(id)}/packages`, payload); }
  updatePackage(id, pkgId, payload) { return this.request('PATCH', `/api/projects/${encodeURIComponent(id)}/packages/${encodeURIComponent(pkgId)}`, payload); }
  deletePackage(id, pkgId, expectedRevision) {
    const qs = expectedRevision !== undefined && expectedRevision !== null ? `?expectedRevision=${encodeURIComponent(expectedRevision)}` : '';
    return this.request('DELETE', `/api/projects/${encodeURIComponent(id)}/packages/${encodeURIComponent(pkgId)}${qs}`);
  }

  claimPackage(id, pkgId, payload = {}) { return this.request('POST', `/api/projects/${encodeURIComponent(id)}/packages/${encodeURIComponent(pkgId)}/claim`, payload, { timeoutMs: 30_000 }); }
  renewLease(id, pkgId, token, ttlSeconds) { return this.request('POST', `/api/projects/${encodeURIComponent(id)}/packages/${encodeURIComponent(pkgId)}/renew`, { token, ...(ttlSeconds ? { ttlSeconds } : {}) }); }
  releaseLease(id, pkgId, token) { return this.request('POST', `/api/projects/${encodeURIComponent(id)}/packages/${encodeURIComponent(pkgId)}/release`, { token }); }
  submitPackage(id, pkgId, payload) { return this.request('POST', `/api/projects/${encodeURIComponent(id)}/packages/${encodeURIComponent(pkgId)}/submit`, payload, { timeoutMs: 600_000 }); }
  integratePackage(id, pkgId) { return this.request('POST', `/api/projects/${encodeURIComponent(id)}/packages/${encodeURIComponent(pkgId)}/integrate`, {}, { timeoutMs: 120_000 }); }
}
