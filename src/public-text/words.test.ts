import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hitLabel, ownerWordRefusal, publicTextHits, publicWordsOf, type PublicWords } from './words.ts';

/** A team with a session `web-dev` named `acme-web-dev` and a lead whose id is plain letters, and the owner's word `bluefin`. */
const WORDS: PublicWords = publicWordsOf(
  [
    { id: 'web-dev', name: 'acme-web-dev' },
    { id: 'lead', name: 'acme-lead' },
  ],
  ['acme/web'],
  { words: ['bluefin', 'night owl'], allow: [] },
);

const kinds = (text: string, words: PublicWords = WORDS): string[] => publicTextHits(text, words).map((hit) => hit.kind);

describe('publicTextHits: one list for every public-text check (#3599)', () => {
  it('finds an owner word as whole words, any case, a phrase across any white space', () => {
    assert.deepEqual(kinds('Shipped for Bluefin today'), ['owner word']);
    assert.deepEqual(kinds('the night\n owl build'), ['owner word']);
    assert.deepEqual(kinds('bluefins and nightowl'), []);
  });

  it('finds a session id or name as a whole token, never a session word of plain letters', () => {
    assert.deepEqual(kinds('asked web-dev about it'), ['session name']);
    assert.deepEqual(kinds('ACME-WEB-DEV said so'), ['session name']);
    assert.deepEqual(kinds('the lead role and a lead pipe'), []);
    assert.deepEqual(kinds('acme-lead signed off'), ['session name']);
  });

  it('never finds a session word inside a longer token', () => {
    assert.deepEqual(kinds('the web-devs list'), []);
    assert.deepEqual(kinds('see web-dev_old and xweb-dev'), []);
    assert.deepEqual(kinds('the acme-web-devs team'), []);
  });

  it('leaves a short session word of plain letters alone, so common words never trip it', () => {
    const short = publicWordsOf([{ id: 'api', name: undefined }, { id: 'ui', name: 'ui' }], [], { words: [], allow: [] });
    assert.deepEqual(kinds('the api and the ui', short), []);
  });

  it('leaves out a session word the repository shows anyway', () => {
    const named = publicWordsOf([{ id: 'web-dev', name: undefined }], ['acme/web-dev'], { words: [], allow: [] });
    assert.deepEqual(kinds('web-dev ships', named), []);
  });

  it('finds task ids and the private shapes', () => {
    assert.deepEqual(kinds('fixed in T900007, see T900008'), ['task id', 'task id']);
    // Assembled at runtime, as in core/private-shapes.test.ts, so the file holds no literal the scrub flags.
    assert.deepEqual(kinds(['mail ops', '@', 'acme.dev or ', ['10', '1', '2', '3'].join('.')].join('')), ['email', 'ipv4']);
    assert.deepEqual(kinds('mail docs@example.com from 127.0.0.1'), []);
  });

  it('lets through a hit `allow` names exactly, any case', () => {
    const allowed = publicWordsOf([], [], { words: ['bluefin'], allow: ['Bluefin'] });
    assert.deepEqual(kinds('bluefin ships', allowed), []);
  });

  it('names each hit by kind and place, in text order, never the matched text', () => {
    const hits = publicTextHits('ok\n  bluefin and T900007', WORDS);
    assert.deepEqual(hits, [
      { kind: 'owner word', line: 2, column: 3 },
      { kind: 'task id', line: 2, column: 15 },
    ]);
    assert.equal(hits.map(hitLabel).join(', '), 'owner word at 2:3, task id at 2:15');
    assert.ok(!JSON.stringify(hits).includes('bluefin'));
  });
});

describe('ownerWordRefusal: teamrig’s own post check reads the same owner words', () => {
  it('refuses a post holding an owner word, naming the kind and place only', () => {
    const why = ownerWordRefusal('--body', 'for bluefin', WORDS) ?? '';
    assert.match(why, /^--body holds one of the owner's private words \(publicText\.words, owner word at 1:5\)/u);
    assert.ok(!why.includes('bluefin'));
  });

  it('leaves session names and task ids to the post check’s own refusals', () => {
    assert.equal(ownerWordRefusal('--body', 'web-dev did T900007', WORDS), undefined);
  });
});
