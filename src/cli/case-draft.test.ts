import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { parseCaseFile } from '../cases/record.ts';
import { STAMP_UNKNOWN } from '../core/stamp.ts';
import { CLAUDE_SESSION, CliHarness, KIT, TEAM_HOME } from '../testing/cli-harness.ts';
import { EXIT } from './runtime.ts';

const CASES = join(TEAM_HOME, 'cases');
const REVIEW = ['--cause', 'the parser skipped blank rows', '--how', 'a refactor dropped the guard', '--prevent', 'the reader refuses blank rows', '--missed-test', 'no spec fed blank rows', '--missed-monitor', 'no monitor sees skipped rows', '--missed-log', 'the skip now logs a line'];
const CLOSE = ['--note', 'fixed', '--evidence', 'https://example.com/pull/7', '--skill', 'none', '--followups', 'none', '--session', 'alpha'];

async function added(kit: CliHarness, ...more: string[]): Promise<void> {
  const result = await kit.run(['add', '--title', 'Fix the blank-row skip', '--description', 'what and why', '--priority', 'p2', '--owner', 'alpha', '--session', 'alpha', ...more]);
  assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
}

async function done(kit: CliHarness, ...more: string[]): Promise<readonly string[]> {
  const result = await kit.run(['set', 'T1', '--status', 'done', ...CLOSE, ...more]);
  assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
  return result.stdout;
}

async function records(kit: CliHarness): Promise<Array<{ name: string; kind: string; status: string; tasks: readonly string[] }>> {
  const names = (await kit.files.list(CASES)).sort();
  return Promise.all(
    names.map(async (name) => {
      const read = parseCaseFile((await kit.files.read(join(CASES, name))) ?? '');
      assert.equal(read.state, 'read');
      const { header } = read.state === 'read' ? read.record : assert.fail();
      return { name, kind: header.kind, status: header.status, tasks: header.tasks };
    }),
  );
}

describe('runCli set done: a draft case record (#2931)', () => {
  it('drafts a bug record when a bug is set done, and names it', async () => {
    const kit = new CliHarness();
    await added(kit, '--type', 'bug');
    const stdout = await done(kit, ...REVIEW);
    assert.ok(stdout.some((line) => /^CASE C1 drafted \(bug\) from T1: alpha confirms it with teamrig case confirm C1 --why/.test(line)), stdout.join('\n'));
    assert.deepEqual(await records(kit), [{ name: 'C1-fix-the-blank-row-skip.md', kind: 'bug', status: 'draft', tasks: ['T1'] }]);
  });

  it('drafts an incident record for a critical bug', async () => {
    const kit = new CliHarness();
    await added(kit, '--type', 'bug', '--critical');
    await done(kit, ...REVIEW, '--harden', 'no further hardening fits');
    assert.equal((await records(kit))[0]?.kind, 'incident');
  });

  it('drafts a reopen record when a task done before is done again', async () => {
    const kit = new CliHarness();
    await added(kit);
    await done(kit);
    assert.deepEqual(await records(kit), []);
    assert.equal((await kit.run(['set', 'T1', '--status', 'in-progress', '--session', 'alpha'])).code, EXIT.ok);
    await done(kit);
    assert.equal((await records(kit))[0]?.kind, 'reopen');
  });

  it("drafts a decision record, decided by the owner, for the owner's own request", async () => {
    const kit = new CliHarness();
    await added(kit, '--source', 'owner');
    await done(kit);
    const [record] = await records(kit);
    assert.equal(record?.kind, 'decision');
    const read = parseCaseFile((await kit.files.read(join(CASES, record?.name ?? ''))) ?? '');
    assert.equal(read.state === 'read' ? read.record.header.decidedBy : undefined, 'owner');
  });

  it('has check name a draft left unconfirmed past register.check.caseDraftAfterHours, and no longer once confirmed', async () => {
    const kit = new CliHarness();
    await added(kit, '--type', 'bug');
    await done(kit, ...REVIEW);
    const flagged = async (): Promise<readonly string[]> => (await kit.run(['check', '--session', 'lead'])).stdout.filter((line) => line.includes('CASE-UNCONFIRMED'));
    assert.deepEqual(await flagged(), []);
    kit.clock.advance(25 * 3_600_000);
    const [line, ...more] = await flagged();
    assert.deepEqual(more, []);
    assert.match(line ?? '', /^CASE-UNCONFIRMED 1 \(case record C1 \(bug\) Fix the blank-row skip is a draft 25 h after it was written: alpha confirms it with case confirm C1/);
    assert.equal((await kit.run(['case', 'confirm', 'C1', '--why', 'A refactor dropped the blank-row guard', '--session', 'alpha'])).code, EXIT.ok);
    assert.deepEqual(await flagged(), []);
  });

  it("names the session's model and AI CLI in the record's context, from its status snapshot, and unknown without one", async () => {
    const context = async (snapshot: string | null): Promise<unknown> => {
      const kit = new CliHarness();
      if (snapshot !== null) {
        await kit.files.write(join(KIT, 'usage', 'live', `${CLAUDE_SESSION}.json`), snapshot);
      }
      await added(kit, '--type', 'bug');
      const result = await kit.run(['set', 'T1', '--status', 'done', ...CLOSE, ...REVIEW], { env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION } });
      assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
      const [name] = await kit.files.list(CASES);
      const read = parseCaseFile((await kit.files.read(join(CASES, name ?? ''))) ?? '');
      return read.state === 'read' ? read.record.header.context : assert.fail(read.state);
    };
    const snapshot = JSON.stringify({ ts: '2030-01-01T00:00:00.000Z', session_id: CLAUDE_SESSION, model: 'Opus 5.5', effort: 'high', host_version: '3.1.0' });
    assert.deepEqual(await context(snapshot), { model: 'Opus 5.5', cli: 'Claude Code 3.1.0', teamSize: 3 });
    assert.deepEqual(await context(null), { model: STAMP_UNKNOWN, cli: `Claude Code ${STAMP_UNKNOWN}`, teamSize: 3 });
  });

  it('warns and keeps the done when the record cannot be written', async () => {
    const kit = new CliHarness();
    await added(kit, '--type', 'bug');
    await kit.files.write(CASES, 'a file where the folder goes\n');
    const result = await kit.run(['set', 'T1', '--status', 'done', ...CLOSE, ...REVIEW]);
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.equal(result.stdout.some((line) => line.startsWith('CASE ')), false);
    assert.ok(result.stderr.some((line) => line.startsWith('WARN T1 is done, but its case record was not drafted: ')), result.stderr.join('\n'));
    assert.equal((await kit.run(['set', 'T1', '--status', 'done', ...CLOSE, ...REVIEW])).code, EXIT.ok);
  });

  it('drafts no record for another finished task, nor for a done set again', async () => {
    const kit = new CliHarness();
    await added(kit);
    const stdout = await done(kit);
    assert.equal(stdout.some((line) => line.startsWith('CASE ')), false);
    await done(kit);
    assert.deepEqual(await records(kit), []);
  });
});
