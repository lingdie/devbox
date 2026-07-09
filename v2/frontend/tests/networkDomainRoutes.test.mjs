import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

import yaml from 'js-yaml';
import ts from 'typescript';

function withDefault(value) {
  return { __esModule: true, default: value, ...value };
}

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
    console,
    exports: module.exports,
    module,
    process,
    require: requireStub
  });
  return module.exports;
}

const toPlain = (value) => JSON.parse(JSON.stringify(value));

const customDomain = runModule(compileSource('utils/customDomain.ts'), (id) => {
  throw new Error(`Unexpected require in customDomain: ${id}`);
});

const publicDomain = runModule(compileSource('utils/publicDomain.ts'), (id) => {
  if (id === './customDomain') return customDomain;
  throw new Error(`Unexpected require in publicDomain: ${id}`);
});

const networkRoutes = runModule(compileSource('utils/networkRoutes.ts'), (id) => {
  throw new Error(`Unexpected require in networkRoutes: ${id}`);
});

const ingressNetwork = runModule(compileSource('utils/ingressNetwork.ts'), (id) => {
  if (id === '@/constants/devbox') {
    return {
      ingressProtocolKey: 'nginx.ingress.kubernetes.io/backend-protocol',
      publicDomainKey: 'cloud.sealos.io/app-deploy-manager-domain'
    };
  }
  if (id === './customDomain') return customDomain;
  if (id === './publicDomain') return publicDomain;
  if (id === './networkRoutes') return networkRoutes;
  throw new Error(`Unexpected require in ingressNetwork: ${id}`);
});

const customDomainCertificate = runModule(
  compileSource('services/backend/customDomainCertificate.ts'),
  (id) => {
    if (id === 'js-yaml') return withDefault(yaml);
    if (id === './kubernetes') return { K8sApi: () => ({}) };
    if (id === '@/utils/customDomain') return customDomain;
    if (id === '@kubernetes/client-node') return {};
    throw new Error(`Unexpected require in customDomainCertificate: ${id}`);
  }
);

let capturedPublicDomainTargets = [];

class PublicDomainError extends Error {
  constructor(message, code = 'PUBLIC_DOMAIN_CONFLICT', status = 409, conflictOwner) {
    super(message);
    this.code = code;
    this.status = status;
    this.conflictOwner = conflictOwner;
  }
}

const networkAccessValidation = runModule(
  compileSource('services/backend/networkAccessValidation.ts'),
  (id) => {
    if (id === 'js-yaml') return withDefault(yaml);
    if (id === '@/constants/devbox') {
      return {
        devboxKey: 'cloud.sealos.io/devbox-manager',
        publicDomainKey: 'cloud.sealos.io/app-deploy-manager-domain',
        YamlKindEnum: { Ingress: 'Ingress' }
      };
    }
    if (id === '@/services/backend/customDomainCertificate') {
      return {
        getCustomDomainCertificateCoverage: async () => ({ status: 'covered' })
      };
    }
    if (id === '@/services/backend/publicDomain') {
      return {
        PublicDomainError,
        ensurePublicDomainTargetsAvailable: async (targets) => {
          capturedPublicDomainTargets = toPlain(targets);
        },
        dryRunPublicDomainIngress: async (target) => target
      };
    }
    if (id === '@/utils/customDomain') return customDomain;
    if (id === '@/utils/ingressNetwork') return { adaptIngressToNetwork: () => ({}) };
    if (id === '@/utils/publicDomain') return publicDomain;
    throw new Error(`Unexpected require in networkAccessValidation: ${id}`);
  }
);

const json2Yaml = runModule(compileSource('utils/json2Yaml.ts'), (id) => {
  if (id === 'js-yaml') return withDefault(yaml);
  if (id === '@/constants/devbox') {
    return {
      devboxKey: 'cloud.sealos.io/devbox-manager',
      gpuNodeSelectorKey: 'nvidia.com/gpu.product',
      gpuResourceKey: 'nvidia.com/gpu',
      gpuTypeAnnotationKey: 'nvidia.com/use-gputype',
      normalizeGpuSchedulerMode: (mode) => (mode === 'hami' ? 'hami' : 'native'),
      publicDomainKey: 'cloud.sealos.io/app-deploy-manager-domain'
    };
  }
  if (id === 'immer') {
    return {
      produce: (base, recipe) => {
        const draft = JSON.parse(JSON.stringify(base));
        const result = recipe(draft);
        return result === undefined ? draft : result;
      }
    };
  }
  if (id === './tools') {
    return {
      nanoid: () => 'generated-id',
      parseTemplateConfig: () => ({}),
      str2Num: (value) => Number(value) || 0
    };
  }
  if (id === './user') return { getUserNamespace: () => 'ns-demo' };
  if (id === './storageLimit') return { normalizeStorageLimit: (value) => value };
  if (id === './customDomain') return customDomain;
  if (id === './publicDomain') return publicDomain;
  if (id === './networkRoutes') return networkRoutes;
  throw new Error(`Unexpected require in json2Yaml: ${id}`);
});

test('public domain helpers preserve legacy full hosts and prefix mode', () => {
  assert.deepEqual(
    toPlain(
      publicDomain.resolvePublicDomainParts(
        { publicDomain: 'abc.dev.example.com' },
        'dev.example.com'
      )
    ),
    {
      prefix: 'abc',
      domain: 'dev.example.com',
      host: 'abc.dev.example.com'
    }
  );

  assert.deepEqual(
    toPlain(
      publicDomain.resolvePublicDomainParts(
        { publicDomain: 'abc', domain: 'dev.example.com' },
        'fallback.example.com'
      )
    ),
    {
      prefix: 'abc',
      domain: 'dev.example.com',
      host: 'abc.dev.example.com'
    }
  );
});

test('public domain prefix validation rejects reserved and malformed values', () => {
  assert.deepEqual(toPlain(publicDomain.validatePublicDomainPrefix('good-name', ['admin'])), {
    valid: true,
    value: 'good-name'
  });
  assert.equal(publicDomain.validatePublicDomainPrefix('-bad', []).reason, 'format');
  assert.equal(publicDomain.validatePublicDomainPrefix('admin', ['admin']).reason, 'reserved');
});

test('public domain prefix local status catches reserved and duplicate form values', () => {
  const networks = [
    {
      openPublicDomain: true,
      publicDomain: 'api',
      domain: 'dev.example.com',
      customDomain: ''
    },
    {
      openPublicDomain: true,
      publicDomain: 'web',
      domain: 'dev.example.com',
      customDomain: ''
    }
  ];

  assert.deepEqual(
    toPlain(
      publicDomain.checkPublicDomainPrefixLocalStatus({
        networks,
        index: 1,
        prefix: 'admin',
        domain: 'dev.example.com',
        fallbackDomain: 'dev.example.com',
        reservedPrefixes: ['admin']
      })
    ),
    {
      valid: false,
      value: 'admin',
      host: 'admin.dev.example.com',
      reason: 'reserved'
    }
  );

  const duplicate = publicDomain.checkPublicDomainPrefixLocalStatus({
    networks,
    index: 1,
    prefix: 'api',
    domain: 'dev.example.com',
    fallbackDomain: 'dev.example.com'
  });

  assert.equal(duplicate.valid, false);
  assert.equal(duplicate.reason, 'duplicate');
  assert.equal(duplicate.host, 'api.dev.example.com');
  assert.deepEqual(toPlain(duplicate.duplicate.indexes), [0, 1]);

  assert.deepEqual(
    toPlain(
      publicDomain.checkPublicDomainPrefixLocalStatus({
        networks,
        index: 1,
        prefix: ' New-Web ',
        domain: 'DEV.Example.COM.',
        fallbackDomain: 'dev.example.com'
      })
    ),
    {
      valid: true,
      value: 'new-web',
      host: 'new-web.dev.example.com'
    }
  );
});

test('public domain check error parser recognizes API and axios conflict shapes', () => {
  assert.equal(
    publicDomain.getPublicDomainCheckErrorCode({
      code: 409,
      message: 'Public domain is already used',
      data: { code: 'PUBLIC_DOMAIN_CONFLICT' }
    }),
    'PUBLIC_DOMAIN_CONFLICT'
  );
  assert.equal(
    publicDomain.getPublicDomainCheckErrorCode({
      response: {
        data: {
          code: 409,
          data: { code: 'PUBLIC_DOMAIN_CONFLICT' }
        }
      }
    }),
    'PUBLIC_DOMAIN_CONFLICT'
  );
  assert.equal(
    publicDomain.getPublicDomainCheckErrorCode({
      error: { code: 'RESERVED_PUBLIC_DOMAIN' }
    }),
    'RESERVED_PUBLIC_DOMAIN'
  );
  assert.deepEqual(
    toPlain(
      publicDomain.getPublicDomainCheckConflictOwner({
        data: {
          code: 'PUBLIC_DOMAIN_CONFLICT',
          conflictOwner: {
            displayType: 'DevBox',
            displayName: 'demo'
          }
        }
      })
    ),
    {
      displayType: 'DevBox',
      displayName: 'demo'
    }
  );
  assert.equal(publicDomain.getPublicDomainCheckErrorCode({ code: 500 }), '');
});

test('managed public domain validation ignores tampered suffixes', async () => {
  capturedPublicDomainTargets = [];

  const result = await networkAccessValidation.validateDevboxNetworkAccess(
    {
      networks: [
        {
          openPublicDomain: true,
          publicDomain: 'demo',
          domain: 'attacker.example',
          customDomain: '',
          networkName: 'demo-net'
        }
      ]
    },
    {
      k8sNetworkingApp: {},
      namespace: 'ns-demo',
      ingressDomain: 'DEV.Example.COM.',
      customPublicDomainPrefixEnabled: 'true',
      devboxName: 'demo'
    }
  );

  assert.equal(result.networks[0].publicDomain, 'demo');
  assert.equal(result.networks[0].domain, 'dev.example.com');
  assert.deepEqual(capturedPublicDomainTargets, [
    {
      prefix: 'demo',
      domain: 'dev.example.com',
      devboxName: 'demo',
      networkName: 'demo-net'
    }
  ]);
});

test('network routes default to current DevBox and preserve selected backends', () => {
  assert.deepEqual(
    toPlain(networkRoutes.normalizeDevboxNetworkRoutes(undefined, 3000, 'demo')),
    [
      {
        path: '/',
        pathType: 'Prefix',
        serviceName: 'demo',
        servicePort: 3000
      }
    ]
  );

  assert.deepEqual(
    toPlain(
      networkRoutes.normalizeDevboxNetworkRoutes(
        [{ path: 'api', pathType: 'Exact', serviceName: 'api-service', servicePort: 80 }],
        8080,
        'demo'
      )
    ),
    [
      {
        path: '/api',
        pathType: 'Exact',
        serviceName: 'api-service',
        servicePort: 80
      }
    ]
  );
});

test('json2Ingress writes each route backend service and port', () => {
  const rendered = json2Yaml.json2Ingress(
    {
      name: 'demo',
      networks: [
        {
          networkName: 'demo-net',
          port: 8080,
          protocol: 'HTTP',
          openPublicDomain: true,
          publicDomain: 'demo.dev.example.com',
          customDomain: '',
          routes: [
            {
              path: '/api',
              pathType: 'Prefix',
              serviceName: 'api-service',
              servicePort: 9000
            }
          ]
        }
      ]
    },
    'wildcard-cert',
    { ingressDomain: 'dev.example.com' }
  );
  const [ingress] = yaml.loadAll(rendered);
  const backend = ingress.spec.rules[0].http.paths[0].backend.service;

  assert.equal(backend.name, 'api-service');
  assert.equal(backend.port.number, 9000);
});

test('network external host prefers custom domain over managed public domain', () => {
  assert.equal(
    ingressNetwork.getNetworkExternalHost({
      customDomain: 'API.Example.COM.',
      publicDomainHost: 'abc.dev.example.com',
      publicDomain: 'abc'
    }),
    'api.example.com'
  );

  assert.equal(
    ingressNetwork.getNetworkExternalHost({
      publicDomainHost: 'abc.dev.example.com',
      publicDomain: 'abc'
    }),
    'abc.dev.example.com'
  );
});

test('ingress adapter restores prefix mode domain from the rule host', () => {
  const ingress = {
    metadata: {
      name: 'demo-net',
      labels: {
        'cloud.sealos.io/app-deploy-manager-domain': 'demo'
      },
      annotations: {
        'nginx.ingress.kubernetes.io/backend-protocol': 'HTTP'
      }
    },
    spec: {
      rules: [
        {
          host: 'demo.dev.example.com',
          http: {
            paths: [
              {
                path: '/',
                pathType: 'Prefix',
                backend: { service: { name: 'demo', port: { number: 3000 } } }
              }
            ]
          }
        }
      ],
      tls: [{ hosts: ['demo.dev.example.com'] }]
    }
  };

  assert.deepEqual(
    toPlain(
      ingressNetwork.adaptIngressToNetwork(ingress, {
        fallbackDomain: 'cloud.example.com',
        customPublicDomainPrefixEnabled: 'true'
      })
    ),
    {
      networkName: 'demo-net',
      port: 3000,
      protocol: 'HTTP',
      openPublicDomain: true,
      publicDomain: 'demo',
      publicDomainHost: 'demo.dev.example.com',
      domain: 'dev.example.com',
      customDomain: '',
      routes: [
        {
          path: '/',
          pathType: 'Prefix',
          serviceName: 'demo',
          servicePort: 3000
        }
      ]
    }
  );
});

test('ready probe extracts literal prefixes from implementation-specific regex paths', () => {
  const ingress = {
    spec: {
      rules: [
        {
          http: {
            paths: [{ path: '/api(/|$)(.*)', pathType: 'ImplementationSpecific' }]
          }
        }
      ]
    }
  };

  assert.equal(ingressNetwork.getIngressReadyProbePath(ingress), '/api');
  assert.equal(
    ingressNetwork.getIngressReadyProbePath({
      spec: {
        rules: [
          {
            http: {
              paths: [{ path: '(.*)', pathType: 'ImplementationSpecific' }]
            }
          }
        ]
      }
    }),
    '/'
  );
});

test('certificate domain coverage supports exact and single-label wildcard domains', () => {
  assert.equal(
    customDomain.isDomainCoveredByCertificateDomain('api.example.com', '*.example.com'),
    true
  );
  assert.equal(
    customDomain.isDomainCoveredByCertificateDomain('deep.api.example.com', '*.example.com'),
    false
  );
  assert.equal(
    customDomain.findMatchingCertificateDomain('api.example.com', ['*.example.com']),
    '*.example.com'
  );
});

test('custom domain certificate parsers read Admin and Higress configs', () => {
  assert.deepEqual(
    toPlain(
      customDomainCertificate.parseCustomDomainCertificateDataSource(`
domains:
  - name: "*.example.com"
  - api.demo.com
`)
    ),
    ['*.example.com', 'api.demo.com']
  );

  assert.deepEqual(
    toPlain(
      customDomainCertificate.parseHigressCertificateDomains(
        `
credentialConfig:
  - tlsSecret: sealos-system/wildcard-cert
    domains:
      - "*.example.com"
`,
        'wildcard-cert'
      )
    ),
    ['*.example.com']
  );
});
