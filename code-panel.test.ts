import { test } from 'node:test';
import assert from 'node:assert/strict';
import { grammarFor, languageOptions } from './code-panel';

test('suggestions follow host grammars, exclude helpers and prefer exact aliases', () => {
  const host = {
    python: {},
    json: {},
    javascript: {},
    js: {},
    rust: {},
    excelFormula() {},
    foo: undefined,
    custom: {},
  };
  assert.deepEqual(languageOptions(host, 'JS'), ['js', 'javascript', 'json']);
  assert.deepEqual(languageOptions(host, ' py '), ['python']);
  assert.deepEqual(languageOptions(host, 'ust'), ['rust', 'custom']);
  assert.deepEqual(languageOptions(host, 'not-listed'), []);
  const ids = languageOptions(host, '');
  assert.ok(['query', 'base', 'mermaid'].every((id) => ids.includes(id)));
  assert.ok(!ids.includes('foo') && !ids.includes('excelFormula') && !ids.includes('typescript'));
});

test('grammar selection uses direct IDs and common aliases without inheriting object methods', () => {
  const host = { javascript: { keyword: 'custom' }, cpp: {}, csharp: {}, html: {}, extend() {} };
  assert.equal(grammarFor(host, ' JS '), host.javascript);
  assert.equal(grammarFor(host, 'c++'), host.cpp);
  assert.equal(grammarFor(host, 'c#'), host.csharp);
  assert.equal(grammarFor(host, 'html'), host.html);
  for (const key of ['__proto__', 'constructor', 'extend', 'unknown'])
    assert.equal(grammarFor(host, key), undefined);
});
