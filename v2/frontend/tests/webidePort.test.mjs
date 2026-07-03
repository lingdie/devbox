import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

import ts from 'typescript';

function loadWebIDEPortModule() {
  const sourcePath = path.join(process.cwd(), 'utils/webidePort.ts');
  const source = fs.readFileSync(sourcePath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020
    }
  });

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbox-webide-port-'));
  const tempPath = path.join(tempDir, 'webidePort.cjs');
  fs.writeFileSync(tempPath, compiled.outputText);

  try {
    return createRequire(import.meta.url)(tempPath);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

const { getWebIDEPortName, isManagedWebIDEPort, isReservedWebIDEPort } = loadWebIDEPortModule();

test('getWebIDEPortName matches the backend managed port name', () => {
  assert.equal(getWebIDEPortName(9999), 'webide-9999');
});

test('managed WebIDE port is not treated as a user-reserved port conflict', () => {
  const params = {
    enableWebideFeature: 'true',
    port: 9999,
    portName: 'webide-9999',
    webIdePort: 9999
  };

  assert.equal(isManagedWebIDEPort(params), true);
  assert.equal(isReservedWebIDEPort(params), false);
});

test('manual use of the WebIDE port remains reserved', () => {
  const params = {
    enableWebideFeature: 'true',
    port: 9999,
    portName: 'manual-port',
    webIdePort: 9999
  };

  assert.equal(isManagedWebIDEPort(params), false);
  assert.equal(isReservedWebIDEPort(params), true);
});

test('WebIDE port reservation is disabled when the feature is off', () => {
  const params = {
    enableWebideFeature: 'false',
    port: 9999,
    portName: 'manual-port',
    webIdePort: 9999
  };

  assert.equal(isManagedWebIDEPort(params), false);
  assert.equal(isReservedWebIDEPort(params), false);
});
