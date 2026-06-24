import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const source = fs.readFileSync(path.join(process.cwd(), 'components/IDEButton.tsx'), 'utf8');

test('right IDE dropdown column sizes to visible items', () => {
  const match = source.match(/\{showRightColumn && \(\s*<div className="([^"]+)">/);

  assert.ok(match, 'right dropdown column container should be present');
  assert.ok(match[1].includes('w-[230px]'), 'right dropdown column should keep its width');
  assert.ok(match[1].includes('space-y-1'), 'right dropdown column should keep item spacing');
  assert.doesNotMatch(
    match[1],
    /(?:^|\s)(?:h|min-h)-(?:\d+|\[[^\]]+\])(?:\s|$)/,
    'right dropdown column should not force a fixed height'
  );
});
