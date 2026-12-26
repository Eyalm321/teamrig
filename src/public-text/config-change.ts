import type { LineRuns, ProgramRun } from '../package-guard/programs.ts';
import { subcommandOf } from '../package-guard/runners.ts';
import { writesFile } from '../push-guard/held-reread.ts';
import { GIT_VALUED_OPTIONS } from '../push-guard/invocations.ts';
import type { Redirection } from '../push-guard/tokenizer.ts';

/**
 * Whether what a line runs may change git's config other than through `git config` and the like, for the public-text
 * check (#3599 slice 2a): by a file of git's config a program or a redirection may write, or by commands the check
 * cannot read, which the line's own shell runs.
 */
export function mayChangeGitConfig(runs: LineRuns): boolean {
  return (
    runs.unreadEvals.length > 0 ||
    runs.programs.some((run) => sourcesFile(run) || writesConfig(run)) ||
    runs.opaque.some((run) => run.args.some((word) => namesConfig(word.text, undefined))) ||
    runs.programs.some((run) => writesInto(run.redirections, run.dir)) ||
    [...runs.bare.map((run) => run.redirections), runs.loneRedirections].some((redirections) => writesInto(redirections, undefined))
  );
}

/** True when one of `redirections` writes a file of git's config, named from `dir`. */
function writesInto(redirections: readonly Redirection[], dir: string | undefined): boolean {
  return redirections.some((redirection) => writesFile(redirection) && namesConfig(redirection.target?.text ?? '', dir));
}

/** Programs that write no file they name, whatever their options. */
const READERS: ReadonlySet<string> = new Set([
  ...['cat', 'bat', 'head', 'tail', 'less', 'more', 'grep', 'egrep', 'fgrep', 'rg', 'ls', 'stat', 'file', 'wc', 'diff', 'echo', 'printf', 'test', '[', '[[', 'gh'],
  ...['type', 'dir', 'gc', 'get-content', 'select-string', 'test-path', 'write-output', 'write-host'],
]);
/** Git commands that write no file of the working tree they name, or whose words are messages and names of refs. */
const GIT_READERS: ReadonlySet<string> = new Set([
  ...['add', 'commit', 'tag', 'branch', 'push', 'fetch', 'pull', 'switch', 'merge', 'rebase', 'status', 'log', 'diff', 'show', 'blame', 'grep'],
  ...['ls-files', 'rev-parse', 'cat-file', 'check-ignore'],
]);

/** True when the line's own shell runs the commands of a file. */
function sourcesFile({ name, dialect }: ProgramRun): boolean {
  return dialect === 'bash' && (name === 'source' || name === '.');
}

/** True for a program that names a file of git's config, unless it is known to only read what it names. */
function writesConfig({ name, args, stdin, dir }: ProgramRun): boolean {
  const reads = name === 'git' ? GIT_READERS.has(subcommandOf(args, GIT_VALUED_OPTIONS).name ?? '') : READERS.has(name);
  return !reads && [...args, ...(stdin === undefined ? [] : [stdin])].some((word) => namesConfig(word.text, dir));
}

const CONFIG_FILE = /(?:^|[^\w-])gitconfig|config\.worktree|(?:^|[^\w-])git[\\/]+config(?![\w-]|\.\w)/i;
const CONFIG_IN_FOLDER = /[\\/]config(?![\w-]|\.\w)/i;

/** True when `text`, or the path it names from `dir`, holds the name of a file git reads its config from. */
function namesConfig(text: string, dir: string | undefined): boolean {
  return [text, ...(dir === undefined ? [] : [`${dir}/${text}`])].some((path) => {
    const folder = path.search(/\.git[\\/]/i);
    return CONFIG_FILE.test(path) || (folder !== -1 && CONFIG_IN_FOLDER.test(path.slice(folder)));
  });
}
