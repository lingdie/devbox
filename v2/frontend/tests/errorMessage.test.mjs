import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

import ts from 'typescript';

function loadErrorMessageModule() {
  const sourcePath = path.join(process.cwd(), 'hooks/useErrorMessage.tsx');
  const source = fs.readFileSync(sourcePath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
      allowSyntheticDefaultImports: true
    }
  }).outputText;

  const module = { exports: {} };
  const requireStub = (id) => {
    if (id === 'react') return { useCallback: (callback) => callback };
    if (id === 'next-intl') return { useTranslations: () => (key) => key };
    if (id === '@/utils/tools') {
      return {
        getErrText: (err, def = '') =>
          typeof err === 'string' ? err : err?.message || def || ''
      };
    }
    throw new Error(`Unexpected require: ${id}`);
  };

  vm.runInNewContext(compiled, {
    exports: module.exports,
    module,
    require: requireStub
  });

  return module.exports;
}

const { getErrorCodeFromError, getNormalizedErrorText, normalizeErrorPayload } =
  loadErrorMessageModule();

test('extracts duplicate template repository errors from Axios 409 responses', () => {
  const responseData = {
    code: 409,
    message: 'templateRepository name already exists',
    data: 'templateRepository name already exists'
  };
  const error = {
    code: 'ERR_BAD_REQUEST',
    message: 'Request failed with status code 409',
    response: {
      status: 409,
      data: responseData
    }
  };

  assert.equal(getErrorCodeFromError(error), 409);
  assert.equal(getNormalizedErrorText(error, 'create_failed'), responseData.message);
  assert.deepEqual(normalizeErrorPayload(error), responseData);
});

test('keeps top-level API response errors working', () => {
  const error = {
    code: 409,
    message: 'templateRepository name already exists'
  };

  assert.equal(getErrorCodeFromError(error), 409);
  assert.equal(getNormalizedErrorText(error, 'create_failed'), error.message);
  assert.deepEqual(normalizeErrorPayload(error), error);
});

test('falls back to Axios HTTP status when the response body has no code', () => {
  const error = {
    message: 'Request failed with status code 409',
    response: {
      status: 409,
      data: {
        message: 'conflict'
      }
    }
  };

  assert.equal(getErrorCodeFromError(error), 409);
  assert.equal(getNormalizedErrorText(error, 'create_failed'), 'conflict');
});
