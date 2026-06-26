import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

import ts from 'typescript';

function loadSSHModule() {
  const sourcePath = path.join(process.cwd(), 'utils/ssh.ts');
  const source = fs.readFileSync(sourcePath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020
    }
  });

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbox-ssh-'));
  const tempPath = path.join(tempDir, 'ssh.cjs');
  fs.writeFileSync(tempPath, compiled.outputText);

  try {
    return createRequire(import.meta.url)(tempPath);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

const { DEFAULT_SSHGATE_PORT, resolveSSHGatePort, resolveSSHPort } = loadSSHModule();

test('resolveSSHGatePort accepts valid configured ports', () => {
  assert.equal(resolveSSHGatePort('2222'), 2222);
  assert.equal(resolveSSHGatePort(2244), 2244);
});

test('resolveSSHGatePort falls back for missing or invalid ports', () => {
  assert.equal(resolveSSHGatePort(), DEFAULT_SSHGATE_PORT);
  assert.equal(resolveSSHGatePort(''), DEFAULT_SSHGATE_PORT);
  assert.equal(resolveSSHGatePort('0'), DEFAULT_SSHGATE_PORT);
  assert.equal(resolveSSHGatePort('65536'), DEFAULT_SSHGATE_PORT);
  assert.equal(resolveSSHGatePort('22.5'), DEFAULT_SSHGATE_PORT);
});

test('resolveSSHPort uses configured SSHGate port without changing NodePort behavior', () => {
  assert.equal(resolveSSHPort('SSHGate', 40001, '2222'), 2222);
  assert.equal(resolveSSHPort('NodePort', 40001, '2222'), 40001);
  assert.equal(resolveSSHPort('NodePort', undefined, '2222'), 0);
});
