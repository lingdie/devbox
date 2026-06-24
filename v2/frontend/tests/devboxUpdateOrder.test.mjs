import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

import ts from 'typescript';

function loadDevboxUpdateOrderModule() {
  const sourcePath = path.join(process.cwd(), 'utils/devboxUpdateOrder.ts');
  const source = fs.readFileSync(sourcePath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020
    }
  });

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbox-update-order-'));
  const tempPath = path.join(tempDir, 'devboxUpdateOrder.cjs');
  fs.writeFileSync(tempPath, compiled.outputText);

  try {
    return createRequire(import.meta.url)(tempPath);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

const { splitCreateActionsByPatchDependency } = loadDevboxUpdateOrderModule();

test('splitCreateActionsByPatchDependency creates Devbox dependencies before patching', () => {
  const patch = [
    { type: 'create', kind: 'PersistentVolumeClaim', value: 'pvc-yaml' },
    { type: 'patch', kind: 'Devbox', value: { metadata: { name: 'demo' } } },
    { type: 'create', kind: 'Ingress', value: 'ingress-yaml' },
    { type: 'create', kind: 'ConfigMap', value: 'configmap-yaml' }
  ];

  const { prePatchCreateActions, postPatchCreateActions } =
    splitCreateActionsByPatchDependency(patch);

  assert.deepEqual(
    prePatchCreateActions.map((item) => item.kind),
    ['PersistentVolumeClaim', 'ConfigMap']
  );
  assert.deepEqual(
    postPatchCreateActions.map((item) => item.kind),
    ['Ingress']
  );
});
