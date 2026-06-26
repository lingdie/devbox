import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

import ts from 'typescript';

function loadStorageLimitModule() {
  const sourcePath = path.join(process.cwd(), 'utils/storageLimit.ts');
  const source = fs.readFileSync(sourcePath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020
    }
  });

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbox-storage-limit-'));
  const tempPath = path.join(tempDir, 'storageLimit.cjs');
  fs.writeFileSync(tempPath, compiled.outputText);

  try {
    return createRequire(import.meta.url)(tempPath);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

const { normalizeStorageLimit } = loadStorageLimitModule();

test('normalizeStorageLimit preserves positive Gi values', () => {
  assert.equal(normalizeStorageLimit('10Gi'), '10Gi');
  assert.equal(normalizeStorageLimit('100Gi'), '100Gi');
  assert.equal(normalizeStorageLimit(' 50Gi '), '50Gi');
});

test('normalizeStorageLimit falls back for unsupported storage formats', () => {
  assert.equal(normalizeStorageLimit('0Gi', '20Gi'), '20Gi');
  assert.equal(normalizeStorageLimit('10G', '20Gi'), '20Gi');
  assert.equal(normalizeStorageLimit('10Mi', '20Gi'), '20Gi');
  assert.equal(normalizeStorageLimit(undefined, '20Gi'), '20Gi');
});

test('normalizeStorageLimit falls back to default when fallback is invalid', () => {
  assert.equal(normalizeStorageLimit('bad', 'also-bad'), '10Gi');
});
