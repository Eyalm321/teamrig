import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { MemoryFiles } from '../testing/memory-files.ts';
import { takeLate } from './late-take.ts';
import type { RefreshState } from './state.ts';
import { RefreshStore } from './store.ts';

const PATHS = { refresh: join('/', 'team', 'state', 'refresh'), handover: join('/', 'team', 'handover') };
const READY_AT = '2030-01-08T09:59:59.000Z';
const NOW = '2030-01-08T10:01:30.000Z';
const READY: RefreshState = { phase: 'ready', task: 'T3', at: READY_AT, tokens: null, noticed: true, transcript: null, claudePid: 4100 };
const ON = { enabled: true };
const NO_NOTE = async (): Promise<readonly string[]> => [];
const PROMPT = `You were started fresh after your context refresh at T3: read your handover ${join(PATHS.handover, 'alpha', 'alpha.md')} now, take over what the SessionStart note lists, then carry on with its next steps.`;

function storeOf(files = new MemoryFiles()): RefreshStore {
  return new RefreshStore(files, PATHS);
}

describe('takeLate (#2999)', () => {
  it("takes a ready refresh as the SessionStart hook would, clears the lead's request and returns the wake prompt", async () => {
    const store = storeOf();
    await store.setState('alpha', READY);
    await store.setRequest('alpha', { by: 'lead', at: READY_AT });
    assert.equal(await takeLate(store, 'alpha', NOW, ON, NO_NOTE), PROMPT);
    assert.deepEqual(await store.state('alpha'), { phase: 'refreshed', task: 'T3', at: NOW, baseline: null });
    assert.equal(await store.request('alpha'), undefined);
  });

  it('of two takers at the same moment, only one takes it and gets the prompt', async () => {
    const store = storeOf();
    await store.setState('alpha', READY);
    const prompts = await Promise.all([takeLate(store, 'alpha', NOW, ON, NO_NOTE), takeLate(store, 'alpha', NOW, ON, NO_NOTE)]);
    assert.deepEqual(prompts.filter((prompt) => prompt !== undefined), [PROMPT]);
    assert.equal((await store.state('alpha'))?.phase, 'refreshed');
  });

  it('takes nothing once the refresh was taken, or when none is ready, and leaves no claim behind', async () => {
    const files = new MemoryFiles();
    const store = storeOf(files);
    assert.equal(await takeLate(store, 'alpha', NOW, ON, NO_NOTE), undefined, 'no state');
    await store.setState('alpha', READY);
    assert.equal(await takeLate(store, 'alpha', NOW, ON, NO_NOTE), PROMPT);
    assert.equal(await takeLate(store, 'alpha', NOW, ON, NO_NOTE), undefined, 'taken already');
    assert.deepEqual((await files.list(PATHS.refresh)).filter((name) => name.includes('late-take')), []);
  });

  it('takes nothing with the refresh off, as the SessionStart hook would not, and leaves the request', async () => {
    const store = storeOf();
    await store.setState('alpha', READY);
    await store.setRequest('alpha', { by: 'lead', at: READY_AT });
    assert.equal(await takeLate(store, 'alpha', NOW, { enabled: false }, NO_NOTE), undefined);
    assert.deepEqual(await store.state('alpha'), READY);
    assert.deepEqual(await store.request('alpha'), { by: 'lead', at: READY_AT });
  });

  it("writes the rest of the start note beside the handover for the ready refresh it took, and the prompt names it", async () => {
    const files = new MemoryFiles();
    const store = storeOf(files);
    await store.setState('alpha', READY);
    const asked: RefreshState[] = [];
    const lines = ['Make these scheduled jobs again: CronCreate every 30 minutes.', 'Your old session read 1 inbox line(s) after your handover was written.'];
    const prompt = await takeLate(store, 'alpha', NOW, ON, async (ready) => {
      asked.push(ready);
      return lines;
    });
    const note = join(PATHS.handover, 'alpha.start.md');
    assert.equal(prompt, `${PROMPT} Your SessionStart hook ran out of time, so the rest of its note is in ${note}: read it after your handover.`);
    assert.deepEqual(asked, [READY], 'read for the ready refresh, as the SessionStart hook reads it');
    assert.equal(files.get(note), `${lines.join('\n')}\n`);
  });

  it('still wakes, saying so, when the rest of the note cannot be read', async () => {
    const store = storeOf();
    await store.setState('alpha', READY);
    const prompt = await takeLate(store, 'alpha', NOW, ON, async () => {
      throw new Error('disk gone');
    });
    assert.equal(prompt, `${PROMPT} teamrig could not give the rest of your start note (disk gone): check CronList and your inbox against your handover.`);
    assert.equal((await store.state('alpha'))?.phase, 'refreshed');
  });

  it("is not blocked by the claim a stopped taker left for an earlier refresh, and waits out a taker of this one's", async () => {
    const store = storeOf();
    await store.setState('alpha', READY);
    assert.equal(await store.claimLateTake('alpha', '2030-01-07T08:00:00.000Z'), true, 'an earlier refresh');
    assert.equal(await store.claimLateTake('alpha', READY_AT), true, "this refresh's, held");
    assert.equal(await takeLate(store, 'alpha', NOW, ON, NO_NOTE), undefined, 'another taker holds it');
    assert.equal((await store.state('alpha'))?.phase, 'ready');
    await store.releaseLateTake('alpha', READY_AT);
    assert.equal(await takeLate(store, 'alpha', NOW, ON, NO_NOTE), PROMPT);
  });
});
