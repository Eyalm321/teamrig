import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { HttpClient, HttpRequest, HttpResult } from '../core/http.ts';
import { githubVisibility, PRIVATE_KEEP_MS, repoVisibility, type VisibilityAnswer, type VisibilityCache, type VisibilityDeps } from './visibility.ts';

const NOW = 1_700_000_000_000;

/** A cache held in memory, counting writes. */
function memoryCache(start: Record<string, number> = {}): VisibilityCache & { entries: Record<string, number>; writes: number } {
  const cache = {
    entries: { ...start },
    writes: 0,
    read: () => cache.entries,
    write: (entries: Readonly<Record<string, number>>) => {
      cache.entries = { ...entries };
      cache.writes += 1;
    },
  };
  return cache;
}

function deps(answer: VisibilityAnswer | Error, cache: VisibilityCache = memoryCache(), asked: string[] = []): VisibilityDeps {
  return {
    now: () => NOW,
    cache,
    lookup: (repo) => {
      asked.push(repo);
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  };
}

describe('repoVisibility: never fails open (#3599 slice 1, condition 4)', () => {
  it('counts only a "private" answer as private, and keeps it for an hour', async () => {
    const cache = memoryCache();
    assert.equal(await repoVisibility('Acme/Web', deps('private', cache)), 'private');
    assert.deepEqual(cache.entries, { 'acme/web': NOW + PRIVATE_KEEP_MS });
  });

  it('counts an error, an unknown answer or a public one as public, and keeps none', async () => {
    for (const answer of [new Error('offline'), 'unknown', 'public'] as const) {
      const cache = memoryCache();
      assert.equal(await repoVisibility('acme/web', deps(answer, cache)), 'public', String(answer));
      assert.equal(cache.writes, 0, String(answer));
    }
  });

  it('answers from a kept "private" within its hour without asking', async () => {
    const asked: string[] = [];
    const cache = memoryCache({ 'acme/web': NOW + 60_000 });
    assert.equal(await repoVisibility('acme/web', deps('public', cache, asked)), 'private');
    assert.deepEqual(asked, []);
  });

  it('asks again once the hour is over, and a repository made public is public', async () => {
    const asked: string[] = [];
    const cache = memoryCache({ 'acme/web': NOW - 1 });
    assert.equal(await repoVisibility('acme/web', deps('public', cache, asked)), 'public');
    assert.deepEqual(asked, ['acme/web']);
  });

  it('distrusts a kept time more than an hour ahead, which the check never writes', async () => {
    const asked: string[] = [];
    const cache = memoryCache({ 'acme/web': NOW + PRIVATE_KEEP_MS + 1 });
    assert.equal(await repoVisibility('acme/web', deps(new Error('timeout'), cache, asked)), 'public');
    assert.deepEqual(asked, ['acme/web']);
  });

  it('treats a cache that cannot be read or written as empty', async () => {
    const broken: VisibilityCache = {
      read: () => {
        throw new Error('unreadable');
      },
      write: () => {
        throw new Error('read-only');
      },
    };
    assert.equal(await repoVisibility('acme/web', deps('private', broken)), 'private');
    assert.equal(await repoVisibility('acme/web', deps('unknown', broken)), 'public');
  });
});

/** An HTTP client that answers every request with `result`, keeping the requests. */
function answering(result: HttpResult, sent: HttpRequest[] = []): HttpClient {
  return {
    send: (request) => {
      sent.push(request);
      return Promise.resolve(result);
    },
  };
}

const ok = (body: string): HttpResult => ({ kind: 'answered', status: 200, headers: {}, body });

describe('githubVisibility: what GitHub says of a repository', () => {
  it('reads the private field of a 200 answer, sending the saved key only when there is one', async () => {
    const sent: HttpRequest[] = [];
    assert.equal(await githubVisibility(answering(ok('{"private":true}'), sent), 'acme/web', 'k'), 'private');
    assert.equal(await githubVisibility(answering(ok('{"private":false}'), sent), 'acme/web', undefined), 'public');
    assert.equal(sent[0]?.url, 'https://api.github.com/repos/acme/web');
    assert.equal(sent[0]?.headers?.['authorization'], 'Bearer k');
    assert.equal(sent[1]?.headers?.['authorization'], undefined);
  });

  it('gives unknown for a failure, any other status, or a body it cannot read', async () => {
    for (const result of [
      { kind: 'failed', reason: 'timeout' },
      { kind: 'answered', status: 404, headers: {}, body: '{}' },
      ok('not json'),
      ok('{"private":"yes"}'),
    ] as const satisfies readonly HttpResult[]) {
      assert.equal(await githubVisibility(answering(result), 'acme/web', 'k'), 'unknown', JSON.stringify(result));
    }
  });
});
