import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ShellWord } from '../push-guard/tokenizer.ts';
import { ghTextsOf } from './gh-text.ts';

/** Words as the shell reader gives them; a word starting with `$` is only known when the line runs. */
const words = (...texts: string[]): ShellWord[] => texts.map((text) => ({ text, dynamic: text.includes('$') }));

describe('ghTextsOf: every body source a gh call sends (#3599 slice 1, condition 3)', () => {
  it('reads --body and --title, attached or apart, long or short', () => {
    assert.deepEqual(ghTextsOf(words('issue', 'create', '--title', 'a', '-b', 'b')), [
      { kind: 'text', source: '--title', text: 'a' },
      { kind: 'text', source: '--body', text: 'b' },
    ]);
    assert.deepEqual(ghTextsOf(words('pr', 'comment', '7', '--body=c', '-td')), [
      { kind: 'text', source: '--body', text: 'c' },
      { kind: 'text', source: '--title', text: 'd' },
    ]);
  });

  it('reads --body-file and -F as a file to read at call time', () => {
    assert.deepEqual(ghTextsOf(words('issue', 'comment', '7', '--body-file', 'note.md')), [{ kind: 'file', source: '--body-file', path: 'note.md' }]);
    assert.deepEqual(ghTextsOf(words('pr', 'create', '-F', 'body.md')), [{ kind: 'file', source: '--body-file', path: 'body.md' }]);
    assert.deepEqual(ghTextsOf(words('release', 'create', 'v1', '--notes-file', 'n.md', '-n', 'x')), [
      { kind: 'file', source: '--notes-file', path: 'n.md' },
      { kind: 'text', source: '--notes', text: 'x' },
    ]);
  });

  it('reads gh api fields: -f as text, -F as text or an @file, --input as a file', () => {
    assert.deepEqual(ghTextsOf(words('api', 'repos/acme/web/issues', '-f', 'title=a', '-F', 'body=@b.md', '--field=labels=x', '--input', 'in.json')), [
      { kind: 'text', source: '-f', text: 'a' },
      { kind: 'file', source: '-F', path: 'b.md' },
      { kind: 'text', source: '--field', text: 'x' },
      { kind: 'file', source: '--input', path: 'in.json' },
    ]);
  });

  it('names text from stdin as unreadable, never as clean', () => {
    for (const call of [
      words('issue', 'comment', '7', '--body-file', '-'),
      words('pr', 'create', '-F', '-'),
      words('api', 'repos/acme/web/issues', '-F', 'body=@-'),
      words('api', 'repos/acme/web/issues', '--input', '-'),
    ]) {
      assert.deepEqual(
        ghTextsOf(call).map((text) => (text.kind === 'unreadable' ? text.why : text.kind)),
        ['it is read from stdin'],
        call.map((word) => word.text).join(' '),
      );
    }
  });

  it('names text built when the line runs as unreadable', () => {
    for (const call of [words('issue', 'comment', '7', '--body', '$(cat note.md)'), words('pr', 'create', '--body-file', '$F'), words('api', 'x', '-f', 'body=$B')]) {
      assert.deepEqual(
        ghTextsOf(call).map((text) => (text.kind === 'unreadable' ? text.why : text.kind)),
        ['it is built when the line runs'],
        call.map((word) => word.text).join(' '),
      );
    }
  });

  it('reads no flag past `--`, and no text from a call that sends none', () => {
    assert.deepEqual(ghTextsOf(words('issue', 'close', '7')), []);
    assert.deepEqual(ghTextsOf(words('issue', 'create', '--', '--body', 'x')), []);
  });
});
