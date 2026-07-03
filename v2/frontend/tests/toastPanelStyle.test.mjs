import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const layoutPath = path.join(process.cwd(), 'app/[lang]/(platform)/layout.tsx');
const source = fs.readFileSync(layoutPath, 'utf8');

test('platform toaster uses opaque HSL popover colors for loading toasts', () => {
  assert.match(
    source,
    /const\s+toastPanelStyle\s*=\s*\{[\s\S]*?['"]--normal-bg['"]:\s*['"]hsl\(var\(--popover\)\)['"]/,
    'normal loading toasts need an opaque background, not the raw HSL channel token'
  );

  assert.match(
    source,
    /<Toaster\s+style=\{toastPanelStyle\}\s*\/>/,
    'the platform layout should pass the opaque panel style to the shared Toaster'
  );
});
