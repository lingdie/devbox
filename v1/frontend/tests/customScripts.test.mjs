import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

import ts from 'typescript';

function loadCustomScriptsModule() {
  const sourcePath = path.join(process.cwd(), 'utils/customScripts.ts');
  const source = fs.readFileSync(sourcePath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020
    }
  });

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbox-custom-scripts-'));
  const tempPath = path.join(tempDir, 'customScripts.cjs');
  fs.writeFileSync(tempPath, compiled.outputText);

  try {
    return createRequire(import.meta.url)(tempPath);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

function withMutedConsoleError(callback) {
  const originalError = console.error;
  console.error = () => {};
  try {
    return callback();
  } finally {
    console.error = originalError;
  }
}

const { parseCustomScripts } = loadCustomScriptsModule();

test('parseCustomScripts treats empty configuration as no scripts', () => {
  assert.deepEqual(parseCustomScripts(undefined), []);
  assert.deepEqual(parseCustomScripts(''), []);
  assert.deepEqual(parseCustomScripts('   '), []);
});

test('parseCustomScripts ignores malformed and non-array configuration', () => {
  assert.deepEqual(withMutedConsoleError(() => parseCustomScripts('not-json')), []);
  assert.deepEqual(parseCustomScripts('{"src":"https://example.com/a.js"}'), []);
});

test('parseCustomScripts keeps only script entries with a non-empty src', () => {
  assert.deepEqual(
    parseCustomScripts(
      '[{"src":""},{"src":"https://example.com/a.js"},{"foo":"bar"},{"src":"   "}]'
    ),
    [{ src: 'https://example.com/a.js' }]
  );
});
