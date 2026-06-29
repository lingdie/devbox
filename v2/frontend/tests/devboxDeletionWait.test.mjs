import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

import ts from 'typescript';

function loadDevboxDeletionModule() {
  const sourcePath = path.join(process.cwd(), 'services/backend/devboxDeletion.ts');
  const source = fs.readFileSync(sourcePath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020
    }
  });

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbox-deletion-'));
  const tempPath = path.join(tempDir, 'devboxDeletion.cjs');
  fs.writeFileSync(tempPath, compiled.outputText);

  try {
    return createRequire(import.meta.url)(tempPath);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

const {
  isDevboxMarkedForDeletion,
  isKubernetesNotFoundError,
  waitForDeletingDevboxBeforeCreate,
  waitForDevboxDeletion
} = loadDevboxDeletionModule();

test('isKubernetesNotFoundError recognizes Kubernetes 404 shapes', () => {
  assert.equal(isKubernetesNotFoundError({ response: { statusCode: 404 } }), true);
  assert.equal(isKubernetesNotFoundError({ statusCode: 404 }), true);
  assert.equal(isKubernetesNotFoundError({ body: { code: 404 } }), true);
  assert.equal(isKubernetesNotFoundError({ body: { reason: 'NotFound' } }), true);
  assert.equal(isKubernetesNotFoundError({ statusCode: 500 }), false);
});

test('waitForDevboxDeletion polls until the Devbox resource is gone', async () => {
  const calls = [];
  const k8sCustomObjects = {
    async getNamespacedCustomObject(group, version, namespace, plural, name) {
      calls.push({ group, version, namespace, plural, name });

      if (calls.length < 3) {
        return { body: { metadata: { name } } };
      }

      throw { response: { statusCode: 404 } };
    }
  };

  const deleted = await waitForDevboxDeletion(k8sCustomObjects, 'ns-demo', 'demo-devbox', {
    maxRetries: 5,
    intervalMs: 0
  });

  assert.equal(deleted, true);
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[0], {
    group: 'devbox.sealos.io',
    version: 'v1alpha2',
    namespace: 'ns-demo',
    plural: 'devboxes',
    name: 'demo-devbox'
  });
});

test('waitForDevboxDeletion returns false when deletion does not finish before timeout', async () => {
  let calls = 0;
  const k8sCustomObjects = {
    async getNamespacedCustomObject() {
      calls++;
      return { body: { metadata: { name: 'demo-devbox' } } };
    }
  };

  const deleted = await waitForDevboxDeletion(k8sCustomObjects, 'ns-demo', 'demo-devbox', {
    maxRetries: 2,
    intervalMs: 0
  });

  assert.equal(deleted, false);
  assert.equal(calls, 2);
});

test('waitForDeletingDevboxBeforeCreate only waits for deleting same-name Devboxes', async () => {
  assert.equal(
    isDevboxMarkedForDeletion({
      metadata: { name: 'demo-devbox', deletionTimestamp: '2026-06-29T08:00:00Z' }
    }),
    true
  );
  assert.equal(isDevboxMarkedForDeletion({ metadata: { name: 'demo-devbox' } }), false);

  const liveAvailability = await waitForDeletingDevboxBeforeCreate(
    {},
    'ns-demo',
    'demo-devbox',
    {
      existingDevbox: { metadata: { name: 'demo-devbox' } },
      maxRetries: 1,
      intervalMs: 0
    }
  );
  assert.equal(liveAvailability, 'exists');

  let calls = 0;
  const k8sCustomObjects = {
    async getNamespacedCustomObject() {
      calls++;
      if (calls < 2) {
        return {
          body: {
            metadata: {
              name: 'demo-devbox',
              deletionTimestamp: '2026-06-29T08:00:00Z'
            }
          }
        };
      }

      throw { response: { statusCode: 404 } };
    }
  };

  const deletingAvailability = await waitForDeletingDevboxBeforeCreate(
    k8sCustomObjects,
    'ns-demo',
    'demo-devbox',
    {
      existingDevbox: {
        metadata: {
          name: 'demo-devbox',
          deletionTimestamp: '2026-06-29T08:00:00Z'
        }
      },
      maxRetries: 3,
      intervalMs: 0
    }
  );

  assert.equal(deletingAvailability, 'available');
  assert.equal(calls, 2);
});

test('legacy and public delete endpoints wait before reporting success', () => {
  const routePaths = [
    'app/api/delDevbox/route.ts',
    'app/api/v1/devbox/[name]/delete/route.ts',
    'app/api/v2alpha/devbox/[name]/route.ts'
  ];

  for (const routePath of routePaths) {
    const source = fs.readFileSync(path.join(process.cwd(), routePath), 'utf8');
    const waitIndex = source.indexOf('waitForDevboxDeletion(k8sCustomObjects, namespace, devboxName)');
    assert.notEqual(waitIndex, -1, `${routePath} should wait for Devbox deletion`);

    const successIndex = source.indexOf('success delete devbox', waitIndex);
    const noContentIndex = source.indexOf('status: 204', waitIndex);
    assert.ok(
      successIndex !== -1 || noContentIndex !== -1,
      `${routePath} should report success only after the deletion wait`
    );
  }
});

test('create paths wait for deleting same-name Devboxes before reporting a conflict', () => {
  const routePaths = [
    'app/api/createDevbox/route.ts',
    'services/backend/kubernetes.ts',
    'app/api/v1/devbox/route.ts',
    'app/api/v2alpha/devbox/route.ts'
  ];

  for (const routePath of routePaths) {
    const source = fs.readFileSync(path.join(process.cwd(), routePath), 'utf8');
    assert.ok(
      source.includes('waitForDeletingDevboxBeforeCreate'),
      `${routePath} should wait for an in-progress same-name Devbox deletion before creating`
    );
  }
});

test('all delete endpoints remove the same-name service even without ingresses', () => {
  const routePaths = [
    'app/api/delDevbox/route.ts',
    'app/api/v1/devbox/[name]/delete/route.ts',
    'app/api/v2alpha/devbox/[name]/route.ts'
  ];

  for (const routePath of routePaths) {
    const source = fs.readFileSync(path.join(process.cwd(), routePath), 'utf8');
    const serviceDeleteIndex = source.indexOf('deleteNamespacedService(devboxName, namespace)');
    assert.notEqual(serviceDeleteIndex, -1, `${routePath} should delete same-name service`);

    const ingressGuardIndex = source.lastIndexOf('if (ingressList.length > 0)', serviceDeleteIndex);
    assert.equal(
      ingressGuardIndex,
      -1,
      `${routePath} should not require ingresses before deleting same-name service`
    );
  }
});

test('delete dialog closes before waiting for Devbox deletion', () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), 'components/dialogs/DeleteDevboxDialog.tsx'),
    'utf8'
  );
  const handlerIndex = source.indexOf('const handleDelDevbox = useCallback(() => {');
  assert.notEqual(handlerIndex, -1, 'delete handler should not be async');

  const onCloseIndex = source.indexOf('onClose();', handlerIndex);
  const loadingToastIndex = source.indexOf("toast.loading(t('deleting_devbox'))", handlerIndex);
  const deleteRequestIndex = source.indexOf('delDevbox(devbox.name)', handlerIndex);
  const successToastIndex = source.indexOf("toast.success(t('delete_successful')", handlerIndex);

  assert.notEqual(onCloseIndex, -1, 'delete handler should close the dialog');
  assert.notEqual(loadingToastIndex, -1, 'delete handler should show an in-progress toast');
  assert.notEqual(deleteRequestIndex, -1, 'delete handler should still request deletion');
  assert.notEqual(successToastIndex, -1, 'delete handler should show success after deletion');
  assert.ok(onCloseIndex < deleteRequestIndex, 'dialog should close before the long delete request');
  assert.equal(
    source.includes('await executeOperation(() => delDevbox(devbox.name)'),
    false,
    'delete dialog should not await the long delete request through executeOperation'
  );
});
