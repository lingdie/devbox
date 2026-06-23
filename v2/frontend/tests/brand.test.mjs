import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

import ts from 'typescript';

function loadBrandModule() {
  const sourcePath = path.join(process.cwd(), 'utils/brand.ts');
  const source = fs.readFileSync(sourcePath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020
    }
  });

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbox-brand-'));
  const tempPath = path.join(tempDir, 'brand.cjs');
  fs.writeFileSync(tempPath, compiled.outputText);

  try {
    return createRequire(import.meta.url)(tempPath);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

const { applyBrandNameToMessages } = loadBrandModule();

test('applyBrandNameToMessages tightens Chinese copy for Chinese brand names', () => {
  assert.equal(applyBrandNameToMessages('配置 {brandName}', '沙箱', 'zh'), '配置沙箱');
  assert.equal(applyBrandNameToMessages('{brandName} 名称', '沙箱', 'zh'), '沙箱名称');
  assert.equal(
    applyBrandNameToMessages('当前 {brandName} 网络组件已升级', '沙箱', 'zh'),
    '当前沙箱网络组件已升级'
  );
});

test('applyBrandNameToMessages keeps spaces for latin brand names in Chinese copy', () => {
  assert.equal(applyBrandNameToMessages('配置 {brandName}', 'DevBox', 'zh'), '配置 DevBox');
  assert.equal(applyBrandNameToMessages('{brandName} 名称', 'DevBox', 'zh'), 'DevBox 名称');
});

test('applyBrandNameToMessages keeps English copy spacing unchanged', () => {
  assert.equal(
    applyBrandNameToMessages('Configure {brandName}', '沙箱', 'en'),
    'Configure 沙箱'
  );
  assert.deepEqual(
    applyBrandNameToMessages({ title: 'Create {brandName}' }, '沙箱', 'en'),
    { title: 'Create 沙箱' }
  );
});
