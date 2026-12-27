/** Local Studio settings/session/origin-origin index. Lives outside the repo. */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

function defaultName() {
  if (process.env.AGENTLINK_STUDIO_NAME) return process.env.AGENTLINK_STUDIO_NAME;
  try { return os.userInfo().username || '我'; } catch { return '我'; }
}

export function normalizeHubUrl(value) {
  let url;
  try { url = new URL(String(value).trim()); } catch { throw new Error('Hub 地址不是有效 URL，例如 http://127.0.0.1:8787'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Hub 地址只支持 http:// 或 https://。');
  url.hash = '';
  url.search = '';
  return url.toString().replace(/\/+$/, '');
}

export class StudioStore {
  constructor(dataDir) {
    this.dataDir = path.resolve(dataDir);
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.file = path.join(this.dataDir, 'studio.json');
    let loaded = null;
    if (fs.existsSync(this.file)) {
      try { loaded = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { loaded = null; }
    }
    const defaultHubUrl = normalizeHubUrl(process.env.AGENTLINK_STUDIO_HUB_URL || 'http://127.0.0.1:8787');
    const defaultHarness = process.env.AGENTLINK_STUDIO_HARNESS || 'dsh';
    const timeoutEnv = Number(process.env.AGENTLINK_RUN_TIMEOUT_SECONDS);
    const defaultTimeoutSeconds = Number.isFinite(timeoutEnv) && timeoutEnv >= 0 ? Math.round(timeoutEnv) : 1800;
    const concurrencyEnv = Number(process.env.AGENTLINK_MAX_CONCURRENT_RUNS);
    const clampConcurrency = (n, fallback = 1) => {
      const v = Number(n);
      if (!Number.isInteger(v)) return fallback;
      if (v < 1) return 1;
      if (v > 5) return 5;
      return v;
    };
    const defaultMaxConcurrentRuns = Number.isInteger(concurrencyEnv) && concurrencyEnv >= 1 && concurrencyEnv <= 5 ? concurrencyEnv : 1;
    this.state = loaded && loaded.version === 1
      ? loaded
      : {
          version: 1,
          profile: { name: defaultName(), hubUrl: defaultHubUrl, harness: defaultHarness, runTimeoutSeconds: defaultTimeoutSeconds, maxConcurrentRuns: defaultMaxConcurrentRuns, workspaceRoot: '', safetyMode: 'turbo' },
          sessions: {},
          projects: {},
        };
    this.state.sessions ||= {};
    this.state.projects ||= {};
    this.state.profile ||= { name: defaultName(), hubUrl: defaultHubUrl, harness: defaultHarness, runTimeoutSeconds: defaultTimeoutSeconds, maxConcurrentRuns: defaultMaxConcurrentRuns, workspaceRoot: '', safetyMode: 'turbo' };
    if (!this.state.profile.harness) this.state.profile.harness = defaultHarness;
    if (typeof this.state.profile.workspaceRoot !== 'string') this.state.profile.workspaceRoot = '';
    if (!['turbo', 'workspace-write'].includes(this.state.profile.safetyMode)) this.state.profile.safetyMode = 'turbo';
    if (!Number.isFinite(Number(this.state.profile.runTimeoutSeconds))) this.state.profile.runTimeoutSeconds = defaultTimeoutSeconds;
    this.state.profile.maxConcurrentRuns = clampConcurrency(this.state.profile.maxConcurrentRuns, defaultMaxConcurrentRuns);
    if (process.env.AGENTLINK_STUDIO_HUB_URL) this.state.profile.hubUrl = normalizeHubUrl(process.env.AGENTLINK_STUDIO_HUB_URL);
    if (process.env.AGENTLINK_STUDIO_HARNESS) this.state.profile.harness = process.env.AGENTLINK_STUDIO_HARNESS;
    if (process.env.AGENTLINK_RUN_TIMEOUT_SECONDS && Number.isFinite(timeoutEnv) && timeoutEnv >= 0) this.state.profile.runTimeoutSeconds = defaultTimeoutSeconds;
    if (process.env.AGENTLINK_MAX_CONCURRENT_RUNS && Number.isInteger(concurrencyEnv) && concurrencyEnv >= 1 && concurrencyEnv <= 5) this.state.profile.maxConcurrentRuns = defaultMaxConcurrentRuns;
  }

  save() {
    const temp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(temp, `${JSON.stringify(this.state, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(temp, this.file);
  }

  get profile() { return this.state.profile; }

  setHubUrl(value) {
    this.state.profile.hubUrl = normalizeHubUrl(value);
    this.save();
    return this.state.profile.hubUrl;
  }

  sessionFor(hubUrl) {
    return this.state.sessions[hubUrl] || null;
  }

  setSession(hubUrl, session) {
    const previous = this.state.sessions[hubUrl] || {};
    this.state.sessions[hubUrl] = {
      ...previous,
      ...session,
      createdAt: previous.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this.save();
  }

  clearSession(hubUrl) {
    delete this.state.sessions[hubUrl];
    this.save();
  }

  record(projectId) {
    return this.state.projects[projectId] || null;
  }

  upsertRecord(projectId, patch) {
    const previous = this.state.projects[projectId] || { id: projectId };
    this.state.projects[projectId] = { ...previous, ...patch };
    this.save();
    return this.state.projects[projectId];
  }

  removeRecord(projectId) {
    if (!Object.hasOwn(this.state.projects, projectId)) return false;
    delete this.state.projects[projectId];
    this.save();
    return true;
  }

  projectsForHub(hubUrl) {
    return Object.values(this.state.projects).filter((project) => project.hubUrl === hubUrl);
  }
}
