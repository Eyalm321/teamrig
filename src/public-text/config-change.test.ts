import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { runsOf } from '../package-guard/programs.ts';
import type { ShellDialect } from '../push-guard/tokenizer.ts';
import { mayChangeGitConfig } from './config-change.ts';

/** The home folder as a line spells it, apart from the path after it, which the scrub would take for a real one. */
const HOME = '~';

function expectChange(expected: boolean, lines: readonly string[], dialect: ShellDialect = 'bash'): void {
  for (const line of lines) {
    assert.equal(mayChangeGitConfig(runsOf(line, { cwd: resolve('/', 'work', 'app'), home: resolve('/', 'u'), dialect })), expected, line);
  }
}

describe('mayChangeGitConfig', () => {
  it('counts a program that may write a file of git config, named from the folder it runs in', () => {
    expectChange(true, [
      ...['cp x .git/config', `install -m 600 x ${HOME}/.gitconfig`, 'ln -sf x .git/modules/lib/config', 'tee .git/config.worktree', `vi ${HOME}/.config/git/config`, 'rm /etc/gitconfig'],
      ...['cd .git && mv x config', 'dd of=.git/config', '$TOOL .git/config', "python3 - <<'E'\nopen('.git/config', 'w')\nE", 'git checkout x -- .gitconfig'],
    ]);
  });

  it('counts a redirection into one, by a command that starts no program too', () => {
    expectChange(true, ['cat x > .git/config', '> .git/config', 'cd .git; echo x >> config']);
  });

  it('counts commands the shell itself runs that the line does not show', () => {
    expectChange(true, ['source ./env.sh', '. ./env.sh', 'eval "$X"', 'eval "git $X"']);
    expectChange(false, ["eval 'npm test'", 'bash ./env.sh', "trap \"$X\" EXIT"]);
  });

  it('counts no program that only reads one, and no other file', () => {
    expectChange(false, [
      ...['cat .git/config', 'grep url < .git/config', 'cat .git/config 2>/dev/null', 'git add .gitconfig', 'git commit -m "read .git/config"', 'echo .git/config'],
      ...['cp a src/config.ts', 'vi config', 'cp a .git/config.txt', 'npm run config', 'rm .git/index.lock', 'cp a my-git/config-old'],
    ]);
  });

  it('reads PowerShell the same way', () => {
    expectChange(true, [String.raw`Set-Content .git\config x`, 'Invoke-Expression $x'], 'powershell');
    expectChange(false, [String.raw`Get-Content .git\config`], 'powershell');
  });
});
