import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

import jsonpatch from 'fast-json-patch';
import yaml from 'js-yaml';
import ts from 'typescript';

function withDefault(value) {
  return { __esModule: true, default: value, ...value };
}

const fakeDayjs = () => ({ diff: () => 0 });
fakeDayjs.extend = () => {};
fakeDayjs.duration = () => ({
  days: () => 0,
  hours: () => 0,
  minutes: () => 0
});

function loadToolsModule() {
  const sourcePath = path.join(process.cwd(), 'utils/tools.ts');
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
    if (id === 'dayjs') return withDefault(fakeDayjs);
    if (id === 'dayjs/plugin/duration') return withDefault(() => {});
    if (id === 'fast-json-patch') return jsonpatch;
    if (id === 'js-yaml') return withDefault(yaml);
    if (id === 'nanoid') return { customAlphabet: () => () => 'fixedid' };
    if (id === 'next-intl') return { useTranslations: () => (key) => key };
    if (id === 'sonner') return { toast: {} };
    if (id === '@/constants/devbox') {
      return {
        YamlKindEnum: {
          Devbox: 'Devbox',
          Service: 'Service',
          Ingress: 'Ingress',
          Issuer: 'Issuer',
          Certificate: 'Certificate',
          ConfigMap: 'ConfigMap',
          PersistentVolumeClaim: 'PersistentVolumeClaim'
        },
        gpuTypeAnnotationKey: 'nvidia.com/use-gputype'
      };
    }
    throw new Error(`Unexpected require: ${id}`);
  };

  vm.runInNewContext(compiled, {
    Blob,
    URL,
    console,
    document: {},
    exports: module.exports,
    module,
    require: requireStub
  });

  return module.exports;
}

const { patchYamlList } = loadToolsModule();

const toPlainJson = (value) => JSON.parse(JSON.stringify(value));

const createDevboxYaml = (config) =>
  yaml.dump({
    apiVersion: 'devbox.sealos.io/v1alpha2',
    kind: 'Devbox',
    metadata: { name: 'demo' },
    spec: {
      config: {
        appPorts: [],
        ...config
      },
      state: 'Running'
    }
  });

const createIngressYaml = (annotations) =>
  yaml.dump({
    apiVersion: 'networking.k8s.io/v1',
    kind: 'Ingress',
    metadata: {
      name: 'demo-net',
      labels: { 'cloud.sealos.io/devbox-manager': 'demo' },
      annotations
    },
    spec: {
      rules: [
        {
          host: 'demo.example.com',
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
      ]
    }
  });

const configMapVolume = {
  name: 'demo-volume-cm-config',
  configMap: { name: 'demo-cm-config' }
};

const configMapMount = {
  name: 'demo-volume-cm-config',
  mountPath: '/home/devbox/project/config.json',
  subPath: 'config.json'
};

const pvcVolume = {
  name: 'demo-volume-pvc-data',
  persistentVolumeClaim: { claimName: 'demo-pvc-data' }
};

const pvcMount = {
  name: 'demo-volume-pvc-data',
  mountPath: '/home/devbox/project/data'
};

test('patchYamlList clears Devbox config env when all env entries are removed', () => {
  const oldDevboxYaml = createDevboxYaml({
    env: [{ name: 'FEATURE_FLAG', value: 'enabled' }]
  });
  const newDevboxYaml = createDevboxYaml({});

  const patch = patchYamlList({
    parsedOldYamlList: [oldDevboxYaml],
    parsedNewYamlList: [newDevboxYaml],
    originalYamlList: [oldDevboxYaml]
  });

  const devboxPatch = patch.find((item) => item.type === 'patch' && item.kind === 'Devbox');
  assert.equal(devboxPatch.value.spec.config.env, null);
});

test('patchYamlList clears Devbox config volumes when the last mounted file is removed', () => {
  const oldDevboxYaml = createDevboxYaml({
    volumes: [configMapVolume],
    volumeMounts: [configMapMount]
  });
  const oldConfigMapYaml = yaml.dump({
    apiVersion: 'v1',
    kind: 'ConfigMap',
    metadata: { name: 'demo-cm-config' },
    data: { 'config.json': '{}' }
  });
  const newDevboxYaml = createDevboxYaml({});

  const patch = patchYamlList({
    parsedOldYamlList: [oldConfigMapYaml, oldDevboxYaml],
    parsedNewYamlList: [newDevboxYaml],
    originalYamlList: [
      { filename: 'configmap.yaml', value: oldConfigMapYaml },
      { filename: 'devbox.yaml', value: oldDevboxYaml }
    ]
  });

  assert.deepEqual(
    toPlainJson(patch.find((item) => item.type === 'delete' && item.kind === 'ConfigMap')),
    { type: 'delete', kind: 'ConfigMap', name: 'demo-cm-config' }
  );

  const devboxPatch = patch.find((item) => item.type === 'patch' && item.kind === 'Devbox');
  assert.equal(devboxPatch.value.spec.config.volumes, null);
  assert.equal(devboxPatch.value.spec.config.volumeMounts, null);
});

test('patchYamlList clears Devbox config volumes without original CR objects', () => {
  const oldDevboxYaml = createDevboxYaml({
    volumes: [configMapVolume],
    volumeMounts: [configMapMount]
  });
  const newDevboxYaml = createDevboxYaml({});

  const patch = patchYamlList({
    parsedOldYamlList: [oldDevboxYaml],
    parsedNewYamlList: [newDevboxYaml],
    originalYamlList: [newDevboxYaml]
  });

  const devboxPatch = patch.find((item) => item.type === 'patch' && item.kind === 'Devbox');
  assert.equal(devboxPatch.value.spec.config.volumes, null);
  assert.equal(devboxPatch.value.spec.config.volumeMounts, null);
});

test('patchYamlList preserves remaining volumes when one mounted file is removed', () => {
  const oldDevboxYaml = createDevboxYaml({
    volumes: [configMapVolume, pvcVolume],
    volumeMounts: [configMapMount, pvcMount]
  });
  const newDevboxYaml = createDevboxYaml({
    volumes: [pvcVolume],
    volumeMounts: [pvcMount]
  });

  const patch = patchYamlList({
    parsedOldYamlList: [oldDevboxYaml],
    parsedNewYamlList: [newDevboxYaml],
    originalYamlList: [yaml.load(oldDevboxYaml)]
  });

  const devboxPatch = patch.find((item) => item.type === 'patch' && item.kind === 'Devbox');
  assert.deepEqual(toPlainJson(devboxPatch.value.spec.config.volumes), [pvcVolume]);
  assert.deepEqual(toPlainJson(devboxPatch.value.spec.config.volumeMounts), [pvcMount]);
});

test('patchYamlList clears removed Ingress annotations for JSON merge patch', () => {
  const oldIngressYaml = createIngressYaml({
    'kubernetes.io/ingress.class': 'nginx',
    'nginx.ingress.kubernetes.io/use-regex': 'true'
  });
  const newIngressYaml = createIngressYaml({
    'kubernetes.io/ingress.class': 'nginx'
  });

  const patch = patchYamlList({
    parsedOldYamlList: [oldIngressYaml],
    parsedNewYamlList: [newIngressYaml],
    originalYamlList: [yaml.load(oldIngressYaml)]
  });

  const ingressPatch = patch.find((item) => item.type === 'patch' && item.kind === 'Ingress');
  assert.equal(
    ingressPatch.value.metadata.annotations['nginx.ingress.kubernetes.io/use-regex'],
    null
  );
});

test('patchYamlList clears stale live Ingress regex annotation absent from form yaml', () => {
  const oldIngressYaml = createIngressYaml({
    'kubernetes.io/ingress.class': 'nginx'
  });
  const newIngressYaml = createIngressYaml({
    'kubernetes.io/ingress.class': 'nginx'
  });
  const liveIngress = yaml.load(
    createIngressYaml({
      'kubernetes.io/ingress.class': 'nginx',
      'nginx.ingress.kubernetes.io/use-regex': 'true',
      'external.example/keep': 'true'
    })
  );

  const patch = patchYamlList({
    parsedOldYamlList: [oldIngressYaml],
    parsedNewYamlList: [newIngressYaml],
    originalYamlList: [liveIngress]
  });

  const ingressPatch = patch.find((item) => item.type === 'patch' && item.kind === 'Ingress');
  assert.equal(
    ingressPatch.value.metadata.annotations['nginx.ingress.kubernetes.io/use-regex'],
    null
  );
  assert.equal(ingressPatch.value.metadata.annotations['external.example/keep'], 'true');
});
