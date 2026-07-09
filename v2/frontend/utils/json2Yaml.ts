import yaml from 'js-yaml';

import {
  devboxKey,
  gpuNodeSelectorKey,
  gpuResourceKey,
  gpuTypeAnnotationKey,
  normalizeGpuSchedulerMode,
  publicDomainKey
} from '@/constants/devbox';
import {
  CustomDomainMode,
  DevboxEditTypeV2,
  json2DevboxData,
  ProtocolType
} from '@/types/devbox';
import { produce } from 'immer';
import { nanoid, parseTemplateConfig, str2Num } from './tools';
import { getUserNamespace } from './user';
import { normalizeStorageLimit } from './storageLimit';
import { normalizeCustomDomainMode, normalizeDomainName } from './customDomain';
import { getPublicDomainHost, getPublicDomainPrefix } from './publicDomain';
import { normalizeDevboxNetworkRoutes } from './networkRoutes';

const getConfigMapFileName = (path: string, fallbackId: string) =>
  path.split('/').filter(Boolean).pop() || `config-${fallbackId}`;

const GPU_CORES_DEFAULT = 100;

export const json2Devbox = (
  data: Omit<json2DevboxData, 'templateRepositoryUid'>,
  devboxAffinityEnable: string = 'true',
  storageLimit: string = '10Gi',
  gpuSchedulerMode: string = 'native',
  runtimeClassName: string = 'devbox-runtime'
) => {
  const resolvedStorageLimit = normalizeStorageLimit(data.storageLimit || storageLimit);
  const normalizedGpuSchedulerMode = normalizeGpuSchedulerMode(gpuSchedulerMode);
  const gpuResourceKeyValue = data.gpu?.resource?.card || gpuResourceKey;
  const gpuCoresResourceKeyValue = data.gpu?.resource?.cores;
  const hasGpu = !!data.gpu?.type;
  const hasGpuCores = hasGpu && !!gpuCoresResourceKeyValue;
  if (hasGpu && normalizedGpuSchedulerMode === 'native' && !data.gpu?.product) {
    throw new Error('GPU product is required when GPU_SCHEDULER_MODE is native');
  }
  const gpuConfigAnnotation =
    hasGpu && normalizedGpuSchedulerMode === 'hami'
      ? {
          [gpuTypeAnnotationKey]: data.gpu?.type || ''
        }
      : undefined;
  const gpuNodeSelector =
    hasGpu && normalizedGpuSchedulerMode === 'native' && data.gpu?.product
      ? {
          [gpuNodeSelectorKey]: data.gpu.product
        }
      : undefined;

  let json: any = {
    apiVersion: 'devbox.sealos.io/v1alpha2',
    kind: 'Devbox',
    metadata: {
      name: data.name
    },
    spec: {
      network: {
        type: 'SSHGate', // TODO: github import and local import maybe should adjust this too.
        extraPorts: data.networks.map((item) => ({
          containerPort: item.port
        }))
      },
      resource: {
        cpu: `${str2Num(Math.floor(data.cpu))}m`,
        memory: `${str2Num(data.memory)}Mi`,
        'ephemeral-storage': resolvedStorageLimit,
        ...(hasGpu ? { [gpuResourceKeyValue]: data.gpu?.amount || 0 } : {}),
        ...(hasGpuCores ? { [gpuCoresResourceKeyValue]: GPU_CORES_DEFAULT } : {})
      },
      templateID: data.templateUid,
      image: data.image,
      ...(data.mergeBaseImageTopLayer !== undefined
        ? { mergeBaseImageTopLayer: data.mergeBaseImageTopLayer }
        : {}),
      ...(gpuNodeSelector ? { nodeSelector: gpuNodeSelector } : {}),
      config: produce(parseTemplateConfig(data.templateConfig), (draft) => {
        draft.appPorts = data.networks.map((item) => ({
          port: str2Num(item.port),
          name: item.portName,
          protocol: 'TCP',
          targetPort: str2Num(item.port)
        }));
        const draftAny = draft as any;
        if (gpuConfigAnnotation) {
          draftAny.annotations = {
            ...(draftAny.annotations || {}),
            ...gpuConfigAnnotation
          };
        } else if (draftAny.annotations?.[gpuTypeAnnotationKey]) {
          delete draftAny.annotations[gpuTypeAnnotationKey];
          if (Object.keys(draftAny.annotations).length === 0) {
            delete draftAny.annotations;
          }
        }

        // Clear user-configurable fields to rebuild from form data
        const newEnv: any[] = [];
        const newVolumes: any[] = [];
        const newVolumeMounts: any[] = [];

        // Handle env from template config
        if (data.env && data.env.length > 0) {
          newEnv.push(...data.env);
        }

        // Handle envs (simple key-value pairs)
        if (data.envs && data.envs.length > 0) {
          newEnv.push(
            ...data.envs.map((item) => ({
              name: item.key,
              value: item.value
            }))
          );
        }

        // Handle configMaps as volumes and volumeMounts
        if (data.configMaps && data.configMaps.length > 0) {
          data.configMaps.forEach((cm) => {
            const shortId = cm.id || nanoid();
            const volumeName = `${data.name}-volume-cm-${shortId}`;
            const configMapName = `${data.name}-cm-${shortId}`;
            const filename = getConfigMapFileName(cm.path, shortId);

            newVolumes.push({
              name: volumeName,
              configMap: {
                name: configMapName
              }
            });

            newVolumeMounts.push({
              name: volumeName,
              mountPath: cm.path,
              subPath: filename
            });
          });
        }

        // Handle NFS volumes (PVC-based)
        if (data.volumes && data.volumes.length > 0) {
          data.volumes.forEach((vol) => {
            const shortId = vol.id || nanoid();
            const volumeName = `${data.name}-volume-pvc-${shortId}`;
            const pvcName = `${data.name}-pvc-${shortId}`;

            newVolumes.push({
              name: volumeName,
              persistentVolumeClaim: {
                claimName: pvcName
              }
            });

            newVolumeMounts.push({
              name: volumeName,
              mountPath: vol.path
            });
          });
        }

        // Handle shared memory (emptyDir with Memory medium)
        if (data.sharedMemory?.enabled && data.sharedMemory.sizeLimit > 0) {
          newVolumes.push({
            name: 'shared-memory',
            emptyDir: {
              medium: 'Memory',
              sizeLimit: `${data.sharedMemory.sizeLimit}Gi`
            }
          });

          newVolumeMounts.push({
            name: 'shared-memory',
            mountPath: '/dev/shm'
          });
        }

        // Set the rebuilt fields
        draft.env = newEnv.length > 0 ? newEnv : undefined;
        draft.volumes = newVolumes.length > 0 ? newVolumes : undefined;
        draft.volumeMounts = newVolumeMounts.length > 0 ? newVolumeMounts : undefined;
      }),
      state: 'Running',
      runtimeClassName: runtimeClassName || 'devbox-runtime',
      storageLimit: resolvedStorageLimit
    }
  };
  if (devboxAffinityEnable === 'true') {
    json.spec.tolerations = [
      {
        key: 'devbox.sealos.io/node',
        operator: 'Exists',
        effect: 'NoSchedule'
      }
    ];
    json.spec.affinity = {
      nodeAffinity: {
        requiredDuringSchedulingIgnoredDuringExecution: {
          nodeSelectorTerms: [
            {
              matchExpressions: [
                {
                  key: 'devbox.sealos.io/node',
                  operator: 'Exists'
                }
              ]
            }
          ]
        }
      }
    };
  }
  return yaml.dump(json);
};

export const getDevboxReleaseName = (devboxName: string, tag: string) => {
  return `${devboxName}-${tag}`;
};
export const json2DevboxRelease = (data: {
  devboxName: string;
  tag: string;
  releaseDes: string;
  devboxUid: string;
  startDevboxAfterRelease: boolean;
}) => {
  const json = {
    apiVersion: 'devbox.sealos.io/v1alpha2',
    kind: 'DevBoxRelease',
    metadata: {
      name: getDevboxReleaseName(data.devboxName, data.tag),
      ownerReferences: [
        {
          apiVersion: 'devbox.sealos.io/v1alpha2',
          kind: 'Devbox',
          name: data.devboxName,
          blockOwnerDeletion: false,
          controller: false,
          uid: data.devboxUid
        }
      ]
    },
    spec: {
      devboxName: data.devboxName,
      version: data.tag,
      notes: data.releaseDes,
      startDevboxAfterRelease: data.startDevboxAfterRelease
    }
  };
  return yaml.dump(json);
};

type Json2IngressOptions = {
  ingressDomain?: string;
  customDomainMode?: CustomDomainMode | string;
  customDomainCertificateSecretName?: string;
  customPublicDomainPrefixEnabled?: string;
};

export const json2Ingress = (
  data: Pick<DevboxEditTypeV2, 'name' | 'networks'>,
  ingressSecret: string,
  options: Json2IngressOptions = {}
) => {
  const ingressDomain = options.ingressDomain || process.env.INGRESS_DOMAIN || '';
  const customDomainMode = normalizeCustomDomainMode(
    options.customDomainMode || process.env.CUSTOM_DOMAIN_MODE
  );
  const customDomainCertificateSecretName =
    options.customDomainCertificateSecretName ||
    process.env.CUSTOM_DOMAIN_CERTIFICATE_SECRET_NAME ||
    'wildcard-cert';
  const customPublicDomainPrefixEnabled =
    options.customPublicDomainPrefixEnabled ||
    process.env.CUSTOM_PUBLIC_DOMAIN_PREFIX_ENABLED ||
    'false';
  const isCertificateMode = customDomainMode === 'certificate';

  // different protocol annotations
  const map = {
    HTTP: {
      'nginx.ingress.kubernetes.io/ssl-redirect': 'false',
      'nginx.ingress.kubernetes.io/backend-protocol': 'HTTP',
      'nginx.ingress.kubernetes.io/client-body-buffer-size': '64k',
      'nginx.ingress.kubernetes.io/proxy-buffer-size': '64k',
      'nginx.ingress.kubernetes.io/proxy-send-timeout': '300',
      'nginx.ingress.kubernetes.io/proxy-read-timeout': '300',
      'nginx.ingress.kubernetes.io/server-snippet':
        'client_header_buffer_size 64k;\nlarge_client_header_buffers 4 128k;\n'
    },
    GRPC: {
      'nginx.ingress.kubernetes.io/ssl-redirect': 'false',
      'nginx.ingress.kubernetes.io/backend-protocol': 'GRPC'
    },
    WS: {
      'nginx.ingress.kubernetes.io/proxy-read-timeout': '3600',
      'nginx.ingress.kubernetes.io/proxy-send-timeout': '3600',
      'nginx.ingress.kubernetes.io/backend-protocol': 'WS'
    }
  };

  const result = data.networks
    .filter((item) => item.openPublicDomain)
    .map((network) => {
      const publicDomainHost = getPublicDomainHost(network, ingressDomain);
      const customDomain = normalizeDomainName(network.customDomain || '');
      const host = customDomain || publicDomainHost;
      const networkName = network.networkName || nanoid();
      const routes = normalizeDevboxNetworkRoutes(network.routes, Number(network.port), data.name);
      const hasImplementationSpecificRoute = routes.some(
        (route) => route.pathType === 'ImplementationSpecific'
      );
      const publicDomainLabel =
        customPublicDomainPrefixEnabled === 'true'
          ? getPublicDomainPrefix(network, ingressDomain)
          : publicDomainHost || network.publicDomain;

      const secretName = customDomain
        ? isCertificateMode
          ? customDomainCertificateSecretName
          : networkName
        : ingressSecret;
      const ingress = {
        apiVersion: 'networking.k8s.io/v1',
        kind: 'Ingress',
        metadata: {
          name: networkName,
          labels: {
            [devboxKey]: data.name,
            [publicDomainKey]: publicDomainLabel
          },
          annotations: {
            'kubernetes.io/ingress.class': 'nginx',
            'nginx.ingress.kubernetes.io/proxy-body-size': '32m',
            ...map[(network.protocol as ProtocolType) || 'HTTP'],
            ...(hasImplementationSpecificRoute
              ? { 'nginx.ingress.kubernetes.io/use-regex': 'true' }
              : {})
          }
        },
        spec: {
          rules: [
            {
              host,
              http: {
                paths: routes.map((route) => ({
                  pathType: route.pathType || 'Prefix',
                  path: route.path || '/',
                  backend: {
                    service: {
                      name: route.serviceName || data.name,
                      port: {
                        number: str2Num(route.servicePort || network.port)
                      }
                    }
                  }
                }))
              }
            }
          ],
          tls: [
            {
              hosts: [host],
              secretName
            }
          ]
        }
      };
      const issuer = {
        apiVersion: 'cert-manager.io/v1',
        kind: 'Issuer',
        metadata: {
          name: networkName,
          labels: {
            [devboxKey]: data.name
          }
        },
        spec: {
          acme: {
            server: 'https://acme-v02.api.letsencrypt.org/directory',
            email: 'admin@sealos.io',
            privateKeySecretRef: {
              name: 'letsencrypt-prod'
            },
            solvers: [
              {
                http01: {
                  ingress: {
                    class: 'nginx',
                    serviceType: 'ClusterIP'
                  }
                }
              }
            ]
          }
        }
      };
      const certificate = {
        apiVersion: 'cert-manager.io/v1',
        kind: 'Certificate',
        metadata: {
          name: networkName,
          labels: {
            [devboxKey]: data.name
          }
        },
        spec: {
          secretName,
          dnsNames: [customDomain],
          issuerRef: {
            name: networkName,
            kind: 'Issuer'
          }
        }
      };

      let resYaml = yaml.dump(ingress);
      if (customDomain && !isCertificateMode) {
        resYaml += `\n---\n${yaml.dump(issuer)}\n---\n${yaml.dump(certificate)}`;
      }
      return resYaml;
    });

  return result.join('\n---\n');
};
export const json2Service = (data: Pick<DevboxEditTypeV2, 'name' | 'networks'>) => {
  if (data.networks.length === 0) {
    return '';
  }
  const template = {
    apiVersion: 'v1',
    kind: 'Service',
    metadata: {
      name: data.name,
      labels: {
        [devboxKey]: data.name
      }
    },
    spec: {
      ports: data.networks.map((item) => ({
        port: str2Num(item.port),
        targetPort: str2Num(item.port),
        name: item.portName || nanoid()
      })),
      selector: {
        ['app.kubernetes.io/name']: data.name,
        ['app.kubernetes.io/part-of']: 'devbox',
        ['app.kubernetes.io/managed-by']: 'sealos'
      }
    }
  };
  return yaml.dump(template);
};
export const json2ConfigMap = (data: Pick<DevboxEditTypeV2, 'name' | 'configMaps'>) => {
  if (!data.configMaps || data.configMaps.length === 0) {
    return '';
  }

  return data.configMaps
    .map((cm) => {
      const shortId = cm.id || nanoid();
      const configMapName = `${data.name}-cm-${shortId}`;
      const filename = getConfigMapFileName(cm.path, shortId);

      const configMap = {
        apiVersion: 'v1',
        kind: 'ConfigMap',
        metadata: {
          name: configMapName,
          labels: {
            [devboxKey]: data.name
          }
        },
        data: {
          [filename]: cm.content
        }
      };

      return yaml.dump(configMap);
    })
    .join('\n---\n');
};

export const json2PVC = (
  data: Pick<DevboxEditTypeV2, 'name' | 'volumes'>,
  storageClassName: string = 'nfs-csi'
) => {
  if (!data.volumes || data.volumes.length === 0) {
    return '';
  }

  return data.volumes
    .map((vol) => {
      const shortId = vol.id || nanoid();
      const pvcName = `${data.name}-pvc-${shortId}`;

      const pvc = {
        apiVersion: 'v1',
        kind: 'PersistentVolumeClaim',
        metadata: {
          name: pvcName,
          labels: {
            [devboxKey]: data.name
          }
        },
        spec: {
          accessModes: ['ReadWriteMany'],
          resources: {
            requests: {
              storage: `${vol.size}Gi`
            }
          },
          storageClassName
        }
      };

      return yaml.dump(pvc);
    })
    .join('\n---\n');
};

export const limitRangeYaml = `
apiVersion: v1
kind: LimitRange
metadata:
  name: ${getUserNamespace()}
spec:
  limits:
    - default:
        cpu: 50m
        memory: 64Mi
      type: Container
`;
export const generateYamlList = (
  data: json2DevboxData,
  env: {
    devboxAffinityEnable?: string;
    storageLimit?: string;
    gpuSchedulerMode?: string;
    runtimeClassName?: string;
    ingressSecret: string;
    nfsStorageClassName?: string;
    ingressDomain?: string;
    customDomainMode?: CustomDomainMode | string;
    customDomainCertificateSecretName?: string;
    customPublicDomainPrefixEnabled?: string;
  }
) => {
  const storageClassName = env.nfsStorageClassName || 'nfs-csi';

  return [
    // PVC must be created before devbox
    ...(data.volumes && data.volumes.length > 0
      ? [
          {
            filename: 'pvc.yaml',
            value: json2PVC(data, storageClassName)
          }
        ]
      : []),
    // ConfigMap must be created before devbox
    ...(data.configMaps && data.configMaps.length > 0
      ? [
          {
            filename: 'configmap.yaml',
            value: json2ConfigMap(data)
          }
        ]
      : []),
    {
      filename: 'devbox.yaml',
      value: json2Devbox(
        data,
        env.devboxAffinityEnable,
        env.storageLimit,
        env.gpuSchedulerMode,
        env.runtimeClassName
      )
    },
    ...(data.networks.length > 0
      ? [
          {
            filename: 'service.yaml',
            value: json2Service(data)
          }
        ]
      : []),
    ...(data.networks.find((item) => item.openPublicDomain)
      ? [
          {
            filename: 'ingress.yaml',
            value: json2Ingress(data, env.ingressSecret, {
              ingressDomain: env.ingressDomain,
              customDomainMode: env.customDomainMode,
              customDomainCertificateSecretName: env.customDomainCertificateSecretName,
              customPublicDomainPrefixEnabled: env.customPublicDomainPrefixEnabled
            })
          }
        ]
      : [])
  ];
};
