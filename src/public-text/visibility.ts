import { isRecord } from '../core/guards.ts';
import type { HttpClient } from '../core/http.ts';

/**
 * Whether a GitHub repository is public, for the public-text check (#3599 slice 1). It never fails open: only a
 * "private" answer from GitHub counts as private, and it is kept an hour at most; no key, an error, a timeout or
 * being offline counts as public. The lookup uses the key the team saved, never a prompt, and waits well under the
 * hook's own limit.
 */

export type Visibility = 'public' | 'private';

/** What GitHub said, or that it said nothing the check can trust. */
export type VisibilityAnswer = Visibility | 'unknown';

/** How long a "private" answer is kept: a repository made public within the hour is seen within the hour. */
export const PRIVATE_KEEP_MS = 3_600_000;

/** How long the lookup waits for GitHub: the guard's hook runs within 15 s, with other guards beside it. */
export const LOOKUP_TIMEOUT_MS = 2_000;

/** The kept "private" answers: each repository (`owner/name`, lowercase) to the time, in epoch ms, it is kept until. */
export interface VisibilityCache {
  read(): Readonly<Record<string, number>>;
  write(entries: Readonly<Record<string, number>>): void;
}

/** What the check reads besides the repository. */
export interface VisibilityDeps {
  readonly now: () => number;
  readonly cache: VisibilityCache;
  readonly lookup: (repo: string) => Promise<VisibilityAnswer>;
}

/**
 * Whether `repo` is public: a kept "private" answer still in its hour, else GitHub's answer. A kept time more than an
 * hour ahead is no answer the check wrote, so it is not trusted.
 */
export async function repoVisibility(repo: string, deps: VisibilityDeps): Promise<Visibility> {
  const key = repo.toLowerCase();
  const now = deps.now();
  let kept: Readonly<Record<string, number>> = {};
  try {
    kept = deps.cache.read();
  } catch {
    kept = {};
  }
  const until = kept[key];
  if (typeof until === 'number' && until > now && until - now <= PRIVATE_KEEP_MS) {
    return 'private';
  }
  let answer: VisibilityAnswer;
  try {
    answer = await deps.lookup(key);
  } catch {
    answer = 'unknown';
  }
  if (answer !== 'private') {
    return 'public';
  }
  const fresh = Object.fromEntries(Object.entries(kept).filter(([, time]) => typeof time === 'number' && time > now));
  try {
    deps.cache.write({ ...fresh, [key]: now + PRIVATE_KEEP_MS });
  } catch {
    // A cache that cannot be written only means the next call asks GitHub again.
  }
  return 'private';
}

/** GitHub's REST address for a repository. */
export function repoUrlOf(repo: string): string {
  const [owner = '', name = ''] = repo.split('/');
  return `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
}

/**
 * Asks GitHub whether `repo` is private, with `key` when the team saved one for its owner, else without one (a
 * private repository then answers 404, which counts as public). Only an answer whose `private` field is a boolean
 * counts.
 */
export async function githubVisibility(http: HttpClient, repo: string, key: string | undefined): Promise<VisibilityAnswer> {
  const result = await http.send({
    method: 'GET',
    url: repoUrlOf(repo),
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'teamrig', 'x-github-api-version': '2022-11-28', ...(key === undefined ? {} : { authorization: `Bearer ${key}` }) },
  });
  if (result.kind !== 'answered' || result.status !== 200) {
    return 'unknown';
  }
  let body: unknown;
  try {
    body = JSON.parse(result.body);
  } catch {
    return 'unknown';
  }
  if (!isRecord(body) || typeof body['private'] !== 'boolean') {
    return 'unknown';
  }
  return body['private'] ? 'private' : 'public';
}
