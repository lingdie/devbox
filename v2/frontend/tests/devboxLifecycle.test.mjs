import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

import ts from 'typescript';

function loadDevboxLifecycleModule() {
  const sourcePath = path.join(process.cwd(), 'services/backend/devboxLifecycle.ts');
  const source = fs.readFileSync(sourcePath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020
    }
  });

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbox-lifecycle-'));
  const tempPath = path.join(tempDir, 'devboxLifecycle.cjs');
  fs.writeFileSync(tempPath, compiled.outputText);

  try {
    return createRequire(import.meta.url)(tempPath);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

const {
  DEVBOX_COMMIT_IN_PROGRESS_API_MESSAGE,
  DEVBOX_COMMIT_IN_PROGRESS_MESSAGE,
  getCurrentCommitStatus,
  isDevboxCommitInProgress,
  isDevboxStateChangeBlockedByCommitError
} = loadDevboxLifecycleModule();

test('detects a current DevBox commit in progress', () => {
  const devbox = {
    status: {
      contentID: 'content-a',
      commitRecords: {
        'content-a': {
          commitStatus: 'Committing'
        }
      }
    }
  };

  assert.equal(DEVBOX_COMMIT_IN_PROGRESS_MESSAGE, 'devbox_commit_in_progress');
  assert.match(DEVBOX_COMMIT_IN_PROGRESS_API_MESSAGE, /committing an image/);
  assert.equal(getCurrentCommitStatus(devbox), 'Committing');
  assert.equal(isDevboxCommitInProgress(devbox), true);
});

test('ignores non-current or completed DevBox commit records', () => {
  assert.equal(
    isDevboxCommitInProgress({
      status: {
        contentID: 'content-a',
        commitRecords: {
          'content-a': {
            commitStatus: 'Success'
          },
          'content-b': {
            commitStatus: 'Committing'
          }
        }
      }
    }),
    false
  );

  assert.equal(
    isDevboxCommitInProgress({
      status: {
        contentID: 'content-missing',
        commitRecords: {
          'content-a': {
            commitStatus: 'Committing'
          }
        }
      }
    }),
    false
  );
});

test('supports the legacy array-shaped commitRecords type defensively', () => {
  const devbox = {
    status: {
      contentID: 'content-a',
      commitRecords: [
        {
          'content-a': {
            commitStatus: 'Committing'
          }
        }
      ]
    }
  };

  assert.equal(isDevboxCommitInProgress(devbox), true);
});

test('matches the CRD validation error that blocks state changes during commit', () => {
  assert.equal(
    isDevboxStateChangeBlockedByCommitError({
      body: {
        message:
          "failed rule: self.spec.state == oldSelf.spec.state || commitStatus != 'Committing'"
      }
    }),
    true
  );

  assert.equal(isDevboxStateChangeBlockedByCommitError({ message: 'another error' }), false);
});
