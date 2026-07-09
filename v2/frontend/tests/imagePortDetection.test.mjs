import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

import ts from 'typescript';

const nodeRequire = createRequire(import.meta.url);

function compileSource(relativePath) {
  const source = fs.readFileSync(path.join(process.cwd(), relativePath), 'utf8');
  return ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
      allowSyntheticDefaultImports: true
    }
  }).outputText;
}

function runModule(compiled, requireStub) {
  const module = { exports: {} };
  vm.runInNewContext(compiled, {
    AbortSignal,
    Buffer,
    Error,
    Map,
    Number,
    Object,
    Promise,
    Set,
    URL,
    console,
    exports: module.exports,
    module,
    process,
    require: requireStub
  });
  return module.exports;
}

const toPlain = (value) => JSON.parse(JSON.stringify(value));

const imageExposedPorts = runModule(
  compileSource('services/backend/imageExposedPorts.ts'),
  (id) => {
    if (id === 'dns/promises') return nodeRequire('node:dns/promises');
    if (id === 'https') return nodeRequire('node:https');
    if (id === 'net') return nodeRequire('node:net');
    throw new Error(`Unexpected require in imageExposedPorts: ${id}`);
  }
);

const webidePort = runModule(compileSource('utils/webidePort.ts'), (id) => {
  throw new Error(`Unexpected require in webidePort: ${id}`);
});

const imagePortNetworks = runModule(compileSource('utils/imagePortNetworks.ts'), (id) => {
  if (id === './webidePort') return webidePort;
  throw new Error(`Unexpected require in imagePortNetworks: ${id}`);
});

const imagePortsEnabled = runModule(compileSource('utils/imagePortsEnabled.ts'), (id) => {
  throw new Error(`Unexpected require in imagePortsEnabled: ${id}`);
});

test('parseImageRef handles Docker Hub defaults, explicit tags, digests, and overrides', () => {
  assert.deepEqual(toPlain(imageExposedPorts.parseImageRef('redis')), {
    registry: 'registry-1.docker.io',
    repository: 'library/redis',
    reference: 'latest'
  });

  assert.deepEqual(toPlain(imageExposedPorts.parseImageRef('ghcr.io/acme/api:v1')), {
    registry: 'ghcr.io',
    repository: 'acme/api',
    reference: 'v1'
  });

  assert.deepEqual(toPlain(imageExposedPorts.parseImageRef('ghcr.io/acme/api@sha256:abc')), {
    registry: 'ghcr.io',
    repository: 'acme/api',
    reference: 'sha256:abc'
  });

  assert.deepEqual(
    toPlain(imageExposedPorts.parseImageRef('acme/api:v1', 'registry.example.com')),
    {
      registry: 'registry.example.com',
      repository: 'acme/api',
      reference: 'v1'
    }
  );
});

test('isImagePortsEnabled only enables detection for explicit true', () => {
  const originalValue = process.env.IMAGE_PORTS_ENABLED;

  try {
    delete process.env.IMAGE_PORTS_ENABLED;
    assert.equal(imagePortsEnabled.isImagePortsEnabled(), false);

    process.env.IMAGE_PORTS_ENABLED = 'false';
    assert.equal(imagePortsEnabled.isImagePortsEnabled(), false);

    process.env.IMAGE_PORTS_ENABLED = 'TRUE';
    assert.equal(imagePortsEnabled.isImagePortsEnabled(), false);

    process.env.IMAGE_PORTS_ENABLED = 'true';
    assert.equal(imagePortsEnabled.isImagePortsEnabled(), true);
  } finally {
    if (originalValue === undefined) {
      delete process.env.IMAGE_PORTS_ENABLED;
    } else {
      process.env.IMAGE_PORTS_ENABLED = originalValue;
    }
  }
});

test('parseExposedPorts normalizes valid exposed ports and drops invalid entries', () => {
  assert.deepEqual(
    toPlain(
      imageExposedPorts.parseExposedPorts({
        '3000/tcp': {},
        '8080/TCP': {},
        '8080/tcp': {},
        '53/udp': {},
        '99999/tcp': {},
        'abc/tcp': {},
        '123/invalid': {}
      })
    ),
    [
      { port: 53, protocol: 'UDP' },
      { port: 3000, protocol: 'TCP' },
      { port: 8080, protocol: 'TCP' }
    ]
  );
});

test('buildDetectedImagePortNetworks maps TCP ports to private DevBox networks', () => {
  const ids = ['net-a', 'port-a', 'net-b', 'port-b', 'net-c', 'port-c'];
  const nextNetworks = imagePortNetworks.buildDetectedImagePortNetworks({
    ports: [
      { port: 3000, protocol: 'TCP' },
      { port: 9999, protocol: 'TCP' },
      { port: 3000, protocol: 'TCP' },
      { port: 53, protocol: 'UDP' },
      { port: 8080, protocol: 'TCP' }
    ],
    devboxName: 'demo',
    ingressDomain: 'dev.example.com',
    customPublicDomainPrefixEnabled: 'true',
    enableWebideFeature: 'true',
    webIdePort: 9999,
    makeId: () => ids.shift()
  });

  assert.deepEqual(toPlain(nextNetworks), [
    {
      networkName: 'demo-net-a',
      portName: 'port-a',
      port: 3000,
      protocol: 'HTTP',
      openPublicDomain: false,
      publicDomain: '',
      domain: 'dev.example.com',
      customDomain: ''
    },
    {
      networkName: 'demo-net-b',
      portName: 'port-b',
      port: 8080,
      protocol: 'HTTP',
      openPublicDomain: false,
      publicDomain: '',
      domain: 'dev.example.com',
      customDomain: ''
    }
  ]);
});

test('canAutoReplaceNetworks only permits empty or unchanged auto networks', () => {
  const networks = [
    {
      networkName: 'demo-net',
      portName: 'port-a',
      port: 3000,
      protocol: 'HTTP',
      openPublicDomain: true,
      publicDomain: 'abc.dev.example.com',
      domain: '',
      customDomain: ''
    }
  ];
  const signature = imagePortNetworks.getNetworkAutoSignature(networks);

  assert.equal(imagePortNetworks.canAutoReplaceNetworks([], ''), true);
  assert.equal(imagePortNetworks.canAutoReplaceNetworks(networks, signature), true);
  assert.equal(
    imagePortNetworks.canAutoReplaceNetworks(
      [{ ...networks[0], routes: [{ path: '/api', pathType: 'Prefix' }] }],
      signature
    ),
    false
  );
  assert.equal(
    imagePortNetworks.canAutoReplaceNetworks(
      [{ ...networks[0], customDomain: 'api.example.com' }],
      signature
    ),
    false
  );
});
