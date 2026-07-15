import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import vm from 'node:vm';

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

function compileSource(relativePath) {
  const sourcePath = path.join(process.cwd(), relativePath);
  const source = fs.readFileSync(sourcePath, 'utf8');
  return ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
      allowSyntheticDefaultImports: true
    }
  }).outputText;
}

function runModule(compiled, requireStub) {
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    console,
    exports: module.exports,
    module,
    require: requireStub
  });
  return module.exports;
}

const customDomain = runModule(compileSource('utils/customDomain.ts'), (id) => {
  throw new Error(`Unexpected require in customDomain: ${id}`);
});

const publicDomain = runModule(compileSource('utils/publicDomain.ts'), (id) => {
  if (id === './customDomain') return customDomain;
  throw new Error(`Unexpected require in publicDomain: ${id}`);
});

const webide = runModule(compileSource('utils/webide.ts'), (id) => {
  if (id === './publicDomain') return publicDomain;
  throw new Error(`Unexpected require in webide: ${id}`);
});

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

test('WebIDE URL uses the full host when public domain is stored as prefix plus domain', () => {
  assert.equal(
    webide.getWebIDEUrl(
      {
        exposesPublicDomain: true,
        publicDomain: 'yeusohccxjce',
        domain: '192.168.10.70.nip.io'
      },
      'fallback.example.com'
    ),
    'https://yeusohccxjce.192.168.10.70.nip.io/?folder=/home/devbox/project'
  );
});

test('WebIDE URL preserves legacy full-host public domain values', () => {
  assert.equal(
    webide.getWebIDEUrl(
      {
        exposesPublicDomain: true,
        publicDomain: 'yeusohccxjce.192.168.10.70.nip.io'
      },
      '192.168.10.70.nip.io'
    ),
    'https://yeusohccxjce.192.168.10.70.nip.io/?folder=/home/devbox/project'
  );
});

test('WebIDE readiness only matches the target full host', () => {
  assert.equal(
    webide.isWebIDEReady(
      [
        { url: 'https://other.192.168.10.70.nip.io', ready: true },
        { url: 'https://yeusohccxjce.192.168.10.70.nip.io/', ready: false }
      ],
      'yeusohccxjce.192.168.10.70.nip.io'
    ),
    false
  );

  assert.equal(
    webide.isWebIDEReady(
      [{ url: 'https://yeusohccxjce.192.168.10.70.nip.io/', ready: true }],
      'https://yeusohccxjce.192.168.10.70.nip.io'
    ),
    true
  );
});

test('WebIDE port update preserves the DevBox network type', () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), 'app/api/updateDevboxWebIDEPort/route.ts'),
    'utf8'
  );
  const patchIndex = source.indexOf('patchNamespacedCustomObject(');
  const servicePatchIndex = source.indexOf('const serviceResponse', patchIndex);
  const devboxPatchBlock = source.slice(patchIndex, servicePatchIndex);

  assert.match(devboxPatchBlock, /network:\s*{\s*extraPorts\s*}/s);
  assert.equal(devboxPatchBlock.includes("type: 'NodePort'"), false);
  assert.equal(devboxPatchBlock.includes('type: "NodePort"'), false);
});
