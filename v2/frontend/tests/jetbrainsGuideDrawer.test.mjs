import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const source = readFileSync('components/drawers/JetbrainsGuideDrawer.tsx', 'utf8');

test('JetBrains drawer tolerates Offline Center TLS interception', () => {
  assert.match(source, /JETBRAINS_OFFLINE_DOWNLOAD_HOST = 'data\.services\.jetbrains\.com'/);
  assert.match(source, /new URL\(downloadLink\)\.hostname === JETBRAINS_OFFLINE_DOWNLOAD_HOST/);
  assert.match(
    source,
    /wget \$\{wgetCertificateArgs\}-q --show-progress --progress=bar:force -O "\$TMP_ARCHIVE"/
  );
  assert.match(source, /tar -xzf "\$TMP_ARCHIVE" -C "\$IDE_DIR" --strip-components=1/);
  assert.match(source, /trap 'rm -f "\$TMP_ARCHIVE"' EXIT/);
});

test('JetBrains drawer emits a completion marker for cached and downloaded IDEs', () => {
  assert.match(source, /JETBRAINS_READY_MARKER = '__JETBRAINS_IDE_READY__'/);
  assert.match(source, /echo \$\{JETBRAINS_READY_MARKER\}/);
  assert.match(source, /test -f "\$BIN_PATH"/);
});

test('JetBrains drawer handles non-string request errors', () => {
  assert.match(source, /const getErrorMessage = \(error: unknown\)/);
  assert.doesNotMatch(source, /error\.startsWith/);
  assert.doesNotMatch(source, /errorMessage\.includes\('100%'\)/);
});

test('RustRover metadata uses the correct product directory and launcher', () => {
  assert.match(
    source,
    /RustRover:\s*\{\s*label: 'RustRover',\s*value: 'rustrover',\s*binName: 'rustrover\.sh',\s*productCode: 'RR'\s*\}/s
  );
  assert.doesNotMatch(source, /rustover/);
});
