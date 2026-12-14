import { decodeUtf8Base64, encodeUtf8Base64 } from './encoding.js';

const API_ROOT = 'https://api.github.com';
const API_VERSION = '2022-11-28';

export class GitHubApiError extends Error {
  constructor(message, { status, details, response } = {}) {
    super(message);
    this.name = 'GitHubApiError';
    this.status = status;
    this.details = details;
    this.response = response;
  }
}

export class GitHubConflictError extends GitHubApiError {
  constructor(message, options = {}) {
    super(message, options);
    this.name = 'GitHubConflictError';
  }
}

function validateConfig({ owner, repo, token, branch, path }) {
  for (const [name, value] of Object.entries({ owner, repo, token, branch, path })) {
    if (typeof value !== 'string' || value.trim() === '') throw new TypeError(`${name} is required`);
  }
  if (owner.includes('/') || repo.includes('/')) throw new TypeError('owner and repo must be single path segments');
  if (path.startsWith('/') || path.split('/').includes('..')) throw new TypeError('path must be a safe repository-relative path');
}

export class GitHubContentsClient {
  constructor({ owner, repo, token, branch = 'main', path = 'bookmarks/edge-v1.enc.json', fetchImpl = globalThis.fetch }) {
    validateConfig({ owner, repo, token, branch, path });
    if (typeof fetchImpl !== 'function') throw new TypeError('fetch implementation is required');
    this.owner = owner;
    this.repo = repo;
    this.token = token;
    this.branch = branch;
    this.path = path;
    this.fetchImpl = fetchImpl;
    this.writeQueue = Promise.resolve();
  }

  get repositoryUrl() {
    return `${API_ROOT}/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}`;
  }

  get contentUrl() {
    return `${this.repositoryUrl}/contents/${this.path.split('/').map(encodeURIComponent).join('/')}`;
  }

  async request(url, { method = 'GET', body } = {}) {
    const response = await this.fetchImpl(url, {
      method,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${this.token}`,
        'X-GitHub-Api-Version': API_VERSION,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });

    const raw = await response.text();
    let data = null;
    if (raw) {
      try { data = JSON.parse(raw); } catch { data = { message: raw }; }
    }
    if (!response.ok) {
      const message = data?.message || `GitHub API request failed (${response.status})`;
      const options = { status: response.status, details: data, response };
      if (response.status === 409 || response.status === 422) {
        throw new GitHubConflictError(message, options);
      }
      throw new GitHubApiError(message, options);
    }
    return data;
  }

  /** Refuse public repositories; the vault is expected to be private. */
  async verifyPrivateRepository({ requireWrite = false } = {}) {
    const repository = await this.request(this.repositoryUrl);
    if (repository?.private !== true) {
      throw new GitHubApiError('安全检查失败：书签 Vault 必须是 Private 私有仓库');
    }
    if (requireWrite && repository?.permissions?.push !== true) {
      throw new GitHubApiError('当前 GitHub Token 没有此仓库的 Contents 写入权限');
    }
    return {
      fullName: repository.full_name,
      defaultBranch: repository.default_branch,
      private: repository.private,
      permissions: repository.permissions ?? null,
    };
  }

  /** Return null only when the file is absent in a repository already verified by caller. */
  async readFile() {
    let data;
    try {
      data = await this.request(`${this.contentUrl}?ref=${encodeURIComponent(this.branch)}`);
    } catch (error) {
      if (error instanceof GitHubApiError && error.status === 404) return null;
      throw error;
    }
    if (data?.type !== 'file' || typeof data.content !== 'string' || typeof data.sha !== 'string') {
      throw new GitHubApiError('GitHub 返回的 Vault 文件结构不完整');
    }
    if (data.size > 0 && data.content.trim() === '') {
      throw new GitHubApiError('Vault 文件超过 GitHub Contents API 的内嵌读取限制；当前版本暂不支持该大小，请先缩减书签数据，后续版本将加入分片存储');
    }
    return {
      text: decodeUtf8Base64(data.content),
      sha: data.sha,
      size: data.size ?? null,
      htmlUrl: data.html_url ?? null,
    };
  }

  /**
   * Serialize writes within this client instance. GitHub's SHA precondition remains
   * the final guard against another device/process writing concurrently.
   */
  writeFile(text, { sha = null, message = 'Sync encrypted Edge bookmarks' } = {}) {
    const operation = this.writeQueue.then(() => this.#writeFileNow(text, { sha, message }));
    this.writeQueue = operation.catch(() => undefined);
    return operation;
  }

  async #writeFileNow(text, { sha, message }) {
    if (typeof text !== 'string' || text.length === 0) throw new TypeError('Vault content cannot be empty');
    const body = {
      message,
      content: encodeUtf8Base64(text),
      branch: this.branch,
      ...(sha ? { sha } : {}),
    };
    const data = await this.request(this.contentUrl, { method: 'PUT', body });
    return {
      commitSha: data?.commit?.sha ?? null,
      contentSha: data?.content?.sha ?? null,
      htmlUrl: data?.content?.html_url ?? null,
    };
  }

  /** Read current SHA and create/update in sequence. A stale SHA raises a conflict. */
  async putVault(text, { message } = {}) {
    await this.verifyPrivateRepository({ requireWrite: true });
    const current = await this.readFile();
    return this.writeFile(text, { sha: current?.sha ?? null, message });
  }
}
