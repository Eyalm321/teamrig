import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CHAT } from '../config/defaults.ts';
import type { ChatCapsConfig, ChatConfig } from '../config/types.ts';
import { SecretScanner } from '../core/secrets.ts';
import { TimeZone } from '../core/zone.ts';
import { FakeChat } from '../testing/fake-chat.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import type { NoticeKind } from './kind.ts';
import type { NoticeInput } from './notice.ts';
import { ChatNotices, connectorsFor, senderOfSession, type ChatNoticeDeps, type NoticeSender } from './service.ts';
import { startChats } from './start.ts';
import { NOTICE_TABLE_KEEP_DAYS, noticeTablePath, readNoticeRows } from './table.ts';

/** #2473 slice 1: who sends, where each kind goes, the caps and digests, and what a connector's answer leads to. */
const ZONE = TimeZone.of('America/New_York');
assert.ok(ZONE !== undefined);
const DIR = '/state/chat';
const MINUTE = 60_000;
const LEAD: NoticeSender = { kind: 'lead', session: 'lead', sessionId: 's-lead' };

function world(over: { notices?: ChatConfig['notices']; caps?: Partial<ChatCapsConfig>; connectors?: string[] } = {}) {
  const clock = new FakeClock('2026-11-30T22:05:00Z');
  const files = new MemoryFiles({}, clock);
  const chats = Object.fromEntries((over.connectors ?? ['phone']).map((id) => [id, new FakeChat()]));
  const told: string[] = [];
  const deps: ChatNoticeDeps = {
    files,
    lock: new InlineMutex(),
    clock,
    dir: DIR,
    caps: { ...DEFAULT_CHAT.caps, ...over.caps },
    notices: over.notices ?? {},
    connectors: chats,
    tellLead: (line) => {
      told.push(line);
      return Promise.resolve();
    },
    scanner: new SecretScanner(),
    hostNames: [],
    zone: ZONE ?? assert.fail(),
    aliases: {},
  };
  const chat = (id = 'phone'): FakeChat => chats[id] ?? assert.fail(id);
  return { clock, files, chat, told, deps, service: new ChatNotices(deps) };
}

function notice(kind: NoticeKind, fields: NoticeInput['fields'] = {}, session = 'lead'): NoticeInput {
  return { kind, team: 'shop', session, task: 'T42', fields };
}

const BLOCKER = notice('blocker', { title: 'CI red' });
const DECISION = notice('decision', { question: 'Ship it?' });

describe('who sends a chat notice (#2473 D1)', () => {
  it("refuses a worker, so it reaches the user through its leader; the team's lead and the alert jobs send", async () => {
    const { service, chat } = world();
    assert.deepEqual(senderOfSession('dev', 's-dev', 'lead'), { kind: 'worker', session: 'dev' });
    const refused = await service.raise(senderOfSession('dev', 's-dev', 'lead'), notice('blocker', { title: 'x' }, 'dev'));
    assert.equal(refused.kind, 'refused');
    assert.match(refused.kind === 'refused' ? refused.reason : '', /a worker reaches the user through its leader/);
    assert.equal((await service.raise(senderOfSession('lead', 's-lead', 'lead'), BLOCKER)).kind, 'queued');
    assert.equal((await service.raise({ kind: 'alerts' }, { kind: 'page', team: 'shop', session: 'alerts', fields: { source: 'github', hours: 24 } })).kind, 'queued');
    assert.equal(chat().sent.length, 2);
  });

  it('refuses a lead sending as another session', async () => {
    const { service } = world();
    assert.equal((await service.raise(LEAD, notice('blocker', {}, 'dev'))).kind, 'refused');
  });
});

describe('where each kind goes (#2473 option C)', () => {
  it('sends each notice to each connector its kind names and to no other', async () => {
    const { service, chat } = world({ connectors: ['phone', 'desk'], notices: { blocker: ['phone', 'desk'], decision: ['desk'] } });
    await service.raise(LEAD, BLOCKER);
    await service.raise(LEAD, DECISION);
    assert.equal(chat('phone').sent.length, 1);
    assert.equal(chat('desk').sent.length, 2);
    assert.equal((await service.raise(LEAD, notice('answer', { text: 'yes' }))).kind, 'unrouted');
  });

  it('sends every kind to the one chat connector when the map is empty, and none with two and no map', () => {
    assert.deepEqual(connectorsFor('meeting', {}, ['phone']), ['phone']);
    assert.deepEqual(connectorsFor('meeting', {}, ['phone', 'desk']), []);
    assert.deepEqual(connectorsFor('blocker', { blocker: ['gone', 'phone'] }, ['phone']), ['phone']);
  });

  it('refuses a notice whose text fails the check, tells the lead, and sends nothing', async () => {
    const { deps, chat, told } = world();
    // A scanner whose redaction misses what its check finds: the check after the redaction holds the notice.
    const leaky: SecretScanner = Object.assign(Object.create(new SecretScanner(['zebra'])) as SecretScanner, { redact: (text: string) => text });
    const strict = new ChatNotices({ ...deps, scanner: leaky });
    assert.equal((await strict.raise(LEAD, notice('answer', { text: 'a zebra' }))).kind, 'refused');
    assert.equal(chat().sent.length, 0);
    assert.equal(told.length, 1);
    assert.ok(!(told[0] ?? '').includes('zebra'));
  });
});

describe('caps and digests (#2473 rule 7)', () => {
  it('sends urgent kinds one by one at once, and folds the rest into one digest per sender per window', async () => {
    const { service, chat, clock } = world();
    await service.raise(LEAD, DECISION);
    await service.raise(LEAD, BLOCKER);
    await service.raise(LEAD, BLOCKER);
    await service.raise(LEAD, notice('meeting', { stage: 'soon' }));
    await service.raise(LEAD, notice('answer', { text: 'done' }));
    assert.equal(chat().sent.length, 3, 'the first decision, then each blocker');
    clock.advance(9 * MINUTE);
    await service.flush();
    assert.equal(chat().sent.length, 3, 'the digest waits out its window');
    clock.advance(MINUTE);
    await service.flush();
    assert.equal(chat().sent.length, 4);
    assert.match(chat().texts()[3] ?? '', /^shop · lead · 2 notices · 17:15 EST\nN4 · T42 · Meeting: soon\nN5 · T42 · Answer: done$/);
  });

  it('holds and counts notices past the sender cap, and sends them once the hour has room', async () => {
    const { service, chat, clock, files } = world({ caps: { perSenderPerHour: 2, treePerHour: 2 } });
    for (let index = 0; index < 4; index += 1) {
      await service.raise(LEAD, BLOCKER);
    }
    assert.equal(chat().sent.length, 2);
    const outbox = JSON.parse((await files.read(`${DIR}/outbox.json`)) ?? '{}') as { held: Record<string, number>; pending: unknown[] };
    assert.deepEqual(outbox.held, { 'shop/lead': 2 });
    assert.equal(outbox.pending.length, 2, 'held, never dropped');
    clock.advance(60 * MINUTE + 1);
    await service.flush();
    assert.equal(chat().sent.length, 4);
  });
});

describe("a connector's answer (#2473)", () => {
  it('waits out retry-after, then sends; reports refused and failed once and never sends them again', async () => {
    const { service, chat, clock, told } = world();
    chat().answersNext({ kind: 'retry-after', seconds: 30 });
    await service.raise(LEAD, BLOCKER);
    assert.equal(chat().sent.length, 0);
    clock.advance(29_000);
    await service.flush();
    assert.equal(chat().sent.length, 0);
    clock.advance(1_000);
    await service.flush();
    assert.equal(chat().sent.length, 1);
    chat().answersNext({ kind: 'refused', reason: 'chat not found' }, { kind: 'failed', reason: 'timeout' });
    await service.raise(LEAD, BLOCKER);
    await service.raise(LEAD, BLOCKER);
    clock.advance(60 * MINUTE);
    await service.flush();
    await service.flush();
    assert.equal(chat().sent.length, 1);
    assert.deepEqual(told, [
      'chat connector phone did not take N2 (refused: chat not found); it is not sent again',
      'chat connector phone did not take N3 (failed: timeout); it is not sent again',
    ]);
  });

  it('reports a connector still asking to wait after its tries as failed, once', async () => {
    const { service, chat, clock, told } = world();
    chat().answersNext({ kind: 'retry-after', seconds: 1 }, { kind: 'retry-after', seconds: 1 }, { kind: 'retry-after', seconds: 1 });
    await service.raise(LEAD, BLOCKER);
    for (let index = 0; index < 5; index += 1) {
      clock.advance(1_000);
      await service.flush();
    }
    assert.equal(chat().sent.length, 0);
    assert.deepEqual(told, ['chat connector phone did not take N1 (still asked to wait after 3 tries); it is not sent again']);
  });
});

describe('the notice table (#2473)', () => {
  it('keeps one row per message a connector took, ids only, keyed by the session id', async () => {
    const { service, files } = world();
    await service.raise(LEAD, BLOCKER);
    const rows = await readNoticeRows(files, DIR);
    assert.deepEqual(rows, [{ at: '2026-11-30T22:05:00.000Z', session: 's-lead', team: 'shop', notice: 'N1', kind: 'blocker', task: 'T42', connector: 'phone', messages: ['1'] }]);
    assert.ok(!(await files.read(noticeTablePath(DIR)) ?? '').includes('CI red'), 'no text in the table');
  });

  it('drops rows past 30 days once the oldest is past its slack, and numbers on past the table when the outbox is lost', async () => {
    const { service, files, clock } = world();
    await service.raise(LEAD, BLOCKER);
    clock.advance((NOTICE_TABLE_KEEP_DAYS + 2) * 24 * 60 * MINUTE);
    await files.write(`${DIR}/outbox.json`, 'not json');
    await service.raise(LEAD, BLOCKER);
    const rows = await readNoticeRows(files, DIR);
    assert.deepEqual(rows.map((row) => row.notice), ['N2']);
  });
});

describe('starting the chat connectors (#2473)', () => {
  it("tells the three credential results apart: only a refused one ends the connector", async () => {
    const chats = {
      ready: new FakeChat(),
      missing: new FakeChat().startsWith({ kind: 'credential-missing', name: 'teamrig-chat-missing' }),
      locked: new FakeChat().startsWith({ kind: 'credential-locked', reason: 'keyring locked' }),
      refused: new FakeChat().startsWith({ kind: 'credential-refused', reason: '401' }),
      conflict: new FakeChat().startsWith({ kind: 'conflict', reason: '409' }),
    };
    const started = await startChats(chats);
    assert.deepEqual(Object.keys(started.ready), ['ready']);
    assert.deepEqual(started.outcomes, { ready: 'ready', missing: 'waits', locked: 'waits', refused: 'ended', conflict: 'waits' });
    assert.equal(started.lines.length, 4);
    assert.match(started.lines.find((line) => line.includes('refused:') || line.startsWith('chat connector refused')) ?? '', /until the owner replaces it/);
  });
});
