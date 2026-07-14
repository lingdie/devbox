import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

import ts from 'typescript';

function loadSliderMarksModule() {
  const sourcePath = path.join(process.cwd(), 'utils/sliderMarks.ts');
  const source = fs.readFileSync(sourcePath, 'utf8');
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020
    }
  });

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'devbox-slider-marks-'));
  const tempPath = path.join(tempDir, 'sliderMarks.cjs');
  fs.writeFileSync(tempPath, compiled.outputText);

  try {
    return createRequire(import.meta.url)(tempPath);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

const { parseNumericSliderMarks } = loadSliderMarksModule();

const fallback = [{ label: '10', value: 10 }];

test('parseNumericSliderMarks parses comma separated positive values', () => {
  assert.deepEqual(
    parseNumericSliderMarks({
      raw: '10, 20,50',
      fallback
    }),
    [
      { label: '10', value: 10 },
      { label: '20', value: 20 },
      { label: '50', value: 50 }
    ]
  );
});

test('parseNumericSliderMarks applies value scale and label formatter', () => {
  assert.deepEqual(
    parseNumericSliderMarks({
      raw: '1,2',
      fallback,
      valueScale: 1000,
      formatLabel: (value) => value
    }),
    [
      { label: 1, value: 1000 },
      { label: 2, value: 2000 }
    ]
  );
});

test('parseNumericSliderMarks maps memory Gi marks to Mi values', () => {
  assert.deepEqual(
    parseNumericSliderMarks({
      raw: '8,16,32',
      fallback,
      valueScale: 1024
    }),
    [
      { label: '8', value: 8192 },
      { label: '16', value: 16384 },
      { label: '32', value: 32768 }
    ]
  );
});

test('parseNumericSliderMarks falls back for empty or invalid values', () => {
  assert.deepEqual(parseNumericSliderMarks({ raw: '', fallback }), fallback);
  assert.deepEqual(parseNumericSliderMarks({ raw: 'foo,0,-1', fallback }), fallback);
});

test('parseNumericSliderMarks skips invalid values when valid values exist', () => {
  assert.deepEqual(parseNumericSliderMarks({ raw: '10,foo,0,20', fallback }), [
    { label: '10', value: 10 },
    { label: '20', value: 20 }
  ]);
});
