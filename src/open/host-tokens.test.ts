import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeFiles } from '../core/files.ts';
import { realSleep, type Mutex } from '../core/lock.ts';
import { BusyMutex } from '../testing/busy-mutex.ts';
import { HostTokens, nodeHostTokenFile, parseHostTokens, type HostToken, type HostTokenFile } from './host-tokens.ts';
import { mintWakeToken } from './open-tab.ts';

const ALPHA: HostToken = { team: 'app', session: 'alpha', host: 'tiles', pane: 'p-7', token: mintWakeToken() };
const OTHER_TEAM: HostToken = { ...ALPHA, team: 'site', token: mintWakeToken() };

const FREE: Mutex = { run: (task) => task() };

/** The token file held in memory; `text` is what it holds. */
class HeldFile implements HostTokenFile {
  text: string | undefined;
  writes = 0;

  constructor(text?: string) {
    this.text = text;
  }

  async read(): Promise<string | undefined> {
    return this.text;
  }

  async writePrivate(text: string): Promise<void> {
    this.text = text;
    this.writes += 1;
  }

  held(): readonly HostToken[] | undefined {
    return parseHostTokens(this.text ?? '');
  }
}

describe('HostTokens', () => {
  it("keeps one token for each session of every team, the latest pane's", async () => {
    const file = new HeldFile();
    const tokens = new HostTokens(file, FREE);
    assert.deepEqual(await tokens.put(ALPHA), { kind: 'done' });
    await tokens.put(OTHER_TEAM);
    const next = { ...ALPHA, pane: 'p-8', token: mintWakeToken() };
    await tokens.put(next);
    assert.deepEqual(file.held(), [OTHER_TEAM, next]);
  });

  it('keeps no token that is short, of plain words or no base64url text, and repeats none', async () => {
    const minted = mintWakeToken();
    for (const token of ['', minted.slice(0, 42), 'wake-the-pane-of-the-session-named-alpha-in-its-host', `${minted}\n`, `${minted} x`]) {
      const file = new HeldFile();
      assert.deepEqual(await new HostTokens(file, FREE).put({ ...ALPHA, token }), { kind: 'refused', why: 'it is not a random one of 32 bytes or more' });
      assert.equal(file.text, undefined);
    }
  });

  it("drops the token of the pane that ended, never a newer pane's, another host's or another team's", async () => {
    const file = new HeldFile();
    const tokens = new HostTokens(file, FREE);
    await tokens.put(ALPHA);
    await tokens.put(OTHER_TEAM);
    const writes = file.writes;
    await tokens.drop({ ...ALPHA, pane: 'p-6' });
    await tokens.drop({ ...ALPHA, host: 'other' });
    await tokens.drop({ ...ALPHA, session: 'bravo' });
    assert.equal(file.writes, writes);
    assert.deepEqual(await tokens.drop(ALPHA), { kind: 'done' });
    assert.deepEqual(file.held(), [OTHER_TEAM]);
  });

  it('leaves a file it cannot read as it is, and says so without a word of what it holds', async () => {
    for (const text of ['wake-secret', '[]', '{"version":2,"tokens":[]}', '{"version":1}', JSON.stringify({ version: 1, tokens: [{ ...ALPHA, token: '' }] }), JSON.stringify({ version: 1, tokens: ['wake-secret'] })]) {
      const file = new HeldFile(text);
      const tokens = new HostTokens(file, FREE);
      const unreadable = { kind: 'unreadable', why: "teamrig's file of wake tokens is not one it can read" };
      assert.deepEqual(await tokens.put(ALPHA), unreadable, text);
      assert.deepEqual(await tokens.drop(ALPHA), unreadable, text);
      assert.equal(file.text, text);
    }
  });

  it('writes nothing while another process holds the lock', async () => {
    const file = new HeldFile();
    await assert.rejects(new HostTokens(file, new BusyMutex()).put(ALPHA), /is held by another process/);
    assert.equal(file.text, undefined);
  });
});

describe('nodeHostTokenFile', () => {
  let folder = '';
  before(async () => {
    folder = await mkdtemp(join(tmpdir(), 'teamrig-host-tokens-'));
  });
  after(() => rm(folder, { recursive: true, force: true }));

  it('writes a file only the user reads, and leaves no other beside it', async () => {
    const path = join(folder, 'tokens.json');
    const file = nodeHostTokenFile(path, nodeFiles(realSleep), realSleep);
    assert.equal(await file.read(), undefined);
    await new HostTokens(file, FREE).put(ALPHA);
    await new HostTokens(file, FREE).put(OTHER_TEAM);
    assert.deepEqual(parseHostTokens((await file.read()) ?? ''), [ALPHA, OTHER_TEAM]);
    assert.deepEqual(await readdir(folder), ['tokens.json']);
    if (process.platform !== 'win32') {
      assert.equal((await stat(path)).mode & 0o777, 0o600);
    }
  });
});
