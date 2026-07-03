import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const dockerfilePath = path.join(process.cwd(), 'Dockerfile');
const dockerfile = fs.readFileSync(dockerfilePath, 'utf8');

test('runner image disables ws native bufferutil for Kubernetes upload streams', () => {
  const runnerStage = dockerfile.match(/FROM\s+\$\{NODE_IMAGE\}\s+AS\s+runner[\s\S]*?CMD\s+\["node",\s*"server\.js"\]/);

  assert.ok(runnerStage, 'Dockerfile should define the Next.js runner stage');
  assert.match(
    runnerStage[0],
    /ENV\s+WS_NO_BUFFER_UTIL=1\b/,
    'the deployed Next.js server must disable ws native bufferutil so bundled Kubernetes exec uploads use the JS mask fallback'
  );
});
