import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const headerPath = path.join(
  process.cwd(),
  'app/[lang]/(platform)/(home)/components/Header.tsx'
);
const source = fs.readFileSync(headerPath, 'utf8');

test('create dropdown import actions open the requested drawer directly after quota passes', () => {
  assert.doesNotMatch(
    source,
    /importDrawerTypeToSet|setImportDrawerTypeToSet/,
    'import actions must not depend on async relay state between the menu click and quota callback'
  );

  assert.match(
    source,
    /const\s+openGitImportDrawer\s*=\s*useQuotaGuarded\([\s\S]*?setImportDrawerType\('git'\)/,
    'Git import action should set the git drawer target inside the guarded callback'
  );
  assert.match(
    source,
    /const\s+openLocalImportDrawer\s*=\s*useQuotaGuarded\([\s\S]*?setImportDrawerType\('local'\)/,
    'Local import action should set the local drawer target inside the guarded callback'
  );
  assert.match(
    source,
    /onClick=\{openGitImportDrawer\}/,
    'Git import menu item should invoke the guarded git opener'
  );
  assert.match(
    source,
    /onClick=\{openLocalImportDrawer\}/,
    'Local import menu item should invoke the guarded local opener'
  );
});
