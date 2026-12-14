import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeUtf8Base64, encodeUtf8Base64 } from '../edge/shared/encoding.js';
import { GitHubContentsClient, GitHubConflictError, GitHubApiError } from '../edge/shared/github-client.js';

function response(status, data) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() { return data == null ? '' : JSON.stringify(data); },
  };
}

const privateRepo = {
  full_name: 'LuQiRay/luqi-bookmark-vault',
  private: true,
  default_branch: 'main',
  permissions: { pull: true, push: true },
};

test('verifyPrivateRepository rejects public vaults', async () => {
  const client = new GitHubContentsClient({
    owner: 'owner', repo: 'vault', token: 'test-token',
    fetchImpl: async () => response(200, { ...privateRepo, private: false }),
  });
  await assert.rejects(() => client.verifyPrivateRepository(), /必须是 Private 私有仓库/);
});

test('readFile decodes UTF-8 content and returns SHA', async () => {
  const content = '加密信封内容';
  const client = new GitHubContentsClient({
    owner: 'owner', repo: 'vault', token: 'test-token',
    fetchImpl: async () => response(200, {
      type: 'file', content: encodeUtf8Base64(content), sha: 'blob-sha', size: 18,
    }),
  });
  const result = await client.readFile();
  assert.equal(result.text, content);
  assert.equal(result.sha, 'blob-sha');
  assert.equal(decodeUtf8Base64(encodeUtf8Base64('Edge → Safari')), 'Edge → Safari');
});

test('putVault verifies private repository and creates file if absent', async () => {
  const calls = [];
  const client = new GitHubContentsClient({
    owner: 'owner', repo: 'vault', token: 'test-token',
    fetchImpl: async (url, options = {}) => {
      calls.push({ url, options });
      if (url.endsWith('/repos/owner/vault')) return response(200, privateRepo);
      if (options.method === 'PUT') {
        const body = JSON.parse(options.body);
        assert.equal(body.sha, undefined);
        assert.equal(decodeUtf8Base64(body.content), 'encrypted payload');
        return response(201, { commit: { sha: 'commit-sha' }, content: { sha: 'new-blob-sha' } });
      }
      return response(404, { message: 'Not Found' });
    },
  });
  const result = await client.putVault('encrypted payload');
  assert.equal(result.commitSha, 'commit-sha');
  assert.equal(calls.filter((call) => call.options.method === 'PUT').length, 1);
});

test('writeFile reports stale SHA conflicts without retrying destructively', async () => {
  const client = new GitHubContentsClient({
    owner: 'owner', repo: 'vault', token: 'test-token',
    fetchImpl: async () => response(409, { message: 'sha does not match' }),
  });
  await assert.rejects(() => client.writeFile('ciphertext', { sha: 'stale-sha' }), GitHubConflictError);
});

test('write permission is required for Edge upload', async () => {
  const client = new GitHubContentsClient({
    owner: 'owner', repo: 'vault', token: 'read-only-token',
    fetchImpl: async () => response(200, { ...privateRepo, permissions: { pull: true, push: false } }),
  });
  await assert.rejects(() => client.verifyPrivateRepository({ requireWrite: true }), GitHubApiError);
});

test('readFile reports Contents API files whose content is omitted due to size', async () => {
  const client = new GitHubContentsClient({
    owner: 'owner', repo: 'vault', token: 'test-token',
    fetchImpl: async () => response(200, { type: 'file', content: '', sha: 'large-sha', size: 1_500_000, encoding: 'none' }),
  });
  await assert.rejects(() => client.readFile(), /超过 GitHub Contents API/);
});
