import { OWNER_DECIDER } from '../../cases/draft.ts';
import { CASE_ID, type CaseRecord } from '../../cases/record.ts';
import { CaseStoreError } from '../../cases/store.ts';
import { SecretScanner } from '../../core/secrets.ts';
import type { Register } from '../../register/register.ts';
import { onePositional, requiredFlag, UsageError, type ParsedArgs } from '../args.ts';
import { caseStoreOf } from '../case-draft.ts';
import { callerOf } from '../inputs.ts';
import { sessionIdOf } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { openTeam } from './register-team.ts';

/** The longest why a confirm takes, in characters: a few sentences, which a later reader weighs the record by. */
export const CASE_WHY_MAX = 2000;

/**
 * The session a record is the owning session's of: its first task's owner, read from the working set and then the
 * archive; the session that decided it when the task is gone, and none when only the owner did.
 */
async function owningSession(register: Register, record: CaseRecord): Promise<string | undefined> {
  const task = record.header.tasks[0];
  if (task !== undefined) {
    const owner = (await register.snapshot()).state.tasks.get(task)?.owner ?? (await register.history()).state.tasks.get(task)?.owner;
    if (owner !== undefined) {
      return owner;
    }
  }
  return record.header.decidedBy === OWNER_DECIDER ? undefined : record.header.decidedBy;
}

/** `case confirm <C<n>> --why "<why>"`: the owning session confirms a draft case record, adding the why, in one step. */
export async function caseConfirm(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const id = onePositional(args, 'case id').trim().toUpperCase();
  if (!CASE_ID.test(id)) {
    throw new UsageError(`${id} is no case id: a case record's id is C<n>, such as C3`);
  }
  const why = requiredFlag(args.flags, 'why').trim();
  if (why === '' || [...why].length > CASE_WHY_MAX) {
    throw new UsageError(`--why is the reason the case went as it did, 1 to ${CASE_WHY_MAX} characters`);
  }
  const team = await openTeam(runtime, 'write');
  const refusal = new SecretScanner(team.config.register.secretPatterns).refusal('--why', why);
  if (refusal !== undefined) {
    throw new RefusedError(refusal);
  }
  const by = sessionIdOf(team.roster, callerOf(args.flags, runtime.env));
  const store = caseStoreOf(runtime, team);
  const record = await store.read(id);
  if (record === undefined) {
    throw new RefusedError(`there is no readable case record ${id}`);
  }
  const owner = await owningSession(team.register, record);
  if (owner !== by) {
    throw new RefusedError(`${id} is confirmed by its owning session, ${owner ?? 'the owner of its task'}, not ${by}`);
  }
  try {
    const confirmed = await store.update(id, { confirm: { why } });
    runtime.out.stdout(`CONFIRMED ${id} (${confirmed.header.kind}) ${confirmed.header.title}`);
    return EXIT.ok;
  } catch (error) {
    if (error instanceof CaseStoreError) {
      throw new RefusedError(error.message);
    }
    throw error;
  }
}
