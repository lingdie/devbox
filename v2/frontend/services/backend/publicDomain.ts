import { KubernetesObjectApi, NetworkingV1Api, V1Ingress } from '@kubernetes/client-node';

import { devboxKey, publicDomainKey } from '@/constants/devbox';
import {
  getPublicDomainPrefixValidationMessage,
  normalizePublicDomainReservedPrefixes,
  validatePublicDomainPrefix
} from '@/utils/publicDomain';

const INGRESS_OWNER_CONFLICT_CODE = '40301';
const INGRESS_OWNER_CONFLICT_MESSAGE = 'owned by other user';

export class PublicDomainError extends Error {
  constructor(
    message: string,
    public code: 'INVALID_PUBLIC_DOMAIN' | 'RESERVED_PUBLIC_DOMAIN' | 'PUBLIC_DOMAIN_CONFLICT',
    public status = 400,
    public conflictOwner?: PublicDomainConflictOwner
  ) {
    super(message);
    this.name = 'PublicDomainError';
  }
}

export type PublicDomainConflictOwner = {
  scope: 'same_workspace';
  resourceKind: 'Ingress';
  component: 'devbox' | 'workspace_component' | 'ingress';
  displayType: string;
  displayName: string;
  host: string;
  namespace: string;
  ingressName: string;
  publicDomainPrefix?: string;
  labels?: Record<string, string>;
  confidence: 'high' | 'medium' | 'low';
};

export type PublicDomainTarget = {
  prefix: string;
  domain: string;
  devboxName?: string;
  networkName?: string;
};

type PublicDomainDryRunContext = {
  apiClient: KubernetesObjectApi;
  namespace: string;
};

type PublicDomainK8sContext = {
  k8sNetworkingApp: NetworkingV1Api;
  namespace: string;
};

const isCustomPublicDomainPrefixEnabled = () =>
  process.env.CUSTOM_PUBLIC_DOMAIN_PREFIX_ENABLED === 'true';

const getReservedPrefixes = () =>
  normalizePublicDomainReservedPrefixes(process.env.PUBLIC_DOMAIN_RESERVED_PREFIXES);

const getDryRunIngressName = (prefix: string) => {
  const suffix = Date.now().toString(36);
  const maxPrefixLength = 63 - 'devbox-public-domain-check--'.length - suffix.length;
  return `devbox-public-domain-check-${prefix.slice(0, maxPrefixLength)}-${suffix}`.replace(
    /-+$/,
    ''
  );
};

export const getPublicDomainErrorMessage = (error: unknown) => {
  if (typeof error === 'string') return error;

  const anyError = error as {
    body?: {
      message?: unknown;
    };
    message?: unknown;
  };

  if (typeof anyError?.body?.message === 'string') return anyError.body.message;
  if (error instanceof Error) return error.message;
  if (typeof anyError?.message === 'string') return anyError.message;
  return String(error);
};

export const isIngressPublicDomainConflictError = (error: unknown) => {
  const message = getPublicDomainErrorMessage(error).toLowerCase();
  return (
    message.includes(`admission webhook "vingress.sealos.io" denied the request`) &&
    message.includes(`${INGRESS_OWNER_CONFLICT_CODE}:`) &&
    message.includes(INGRESS_OWNER_CONFLICT_MESSAGE)
  );
};

const pickSafeLabels = (labels?: Record<string, string>) => {
  if (!labels) return undefined;

  const safeLabelKeys = [
    devboxKey,
    publicDomainKey,
    'app.kubernetes.io/name',
    'app.kubernetes.io/instance',
    'app.kubernetes.io/component',
    'app.kubernetes.io/part-of',
    'app.kubernetes.io/managed-by'
  ];
  const safeLabels = safeLabelKeys.reduce<Record<string, string>>((result, key) => {
    const value = labels[key];
    if (typeof value === 'string' && value) {
      result[key] = value;
    }
    return result;
  }, {});

  return Object.keys(safeLabels).length > 0 ? safeLabels : undefined;
};

const getRecommendedDisplayName = (labels: Record<string, string> | undefined, fallback: string) =>
  labels?.[devboxKey] ||
  labels?.['app.kubernetes.io/instance'] ||
  labels?.['app.kubernetes.io/name'] ||
  labels?.['app.kubernetes.io/component'] ||
  fallback;

const getPublicDomainConflictOwner = (
  ingress: V1Ingress,
  host: string
): PublicDomainConflictOwner => {
  const labels = ingress.metadata?.labels || {};
  const ingressName = ingress.metadata?.name || 'unknown-ingress';
  const namespace = ingress.metadata?.namespace || '';
  const publicDomainPrefix = labels[publicDomainKey];

  if (labels[devboxKey]) {
    return {
      scope: 'same_workspace',
      resourceKind: 'Ingress',
      component: 'devbox',
      displayType: 'DevBox',
      displayName: getRecommendedDisplayName(labels, ingressName),
      host,
      namespace,
      ingressName,
      publicDomainPrefix,
      labels: pickSafeLabels(labels),
      confidence: 'high'
    };
  }

  if (
    labels['app.kubernetes.io/name'] ||
    labels['app.kubernetes.io/instance'] ||
    labels['app.kubernetes.io/component'] ||
    labels['app.kubernetes.io/managed-by']
  ) {
    return {
      scope: 'same_workspace',
      resourceKind: 'Ingress',
      component: 'workspace_component',
      displayType: 'workspace component',
      displayName: getRecommendedDisplayName(labels, ingressName),
      host,
      namespace,
      ingressName,
      publicDomainPrefix,
      labels: pickSafeLabels(labels),
      confidence: 'medium'
    };
  }

  return {
    scope: 'same_workspace',
    resourceKind: 'Ingress',
    component: 'ingress',
    displayType: 'Ingress',
    displayName: ingressName,
    host,
    namespace,
    ingressName,
    publicDomainPrefix,
    labels: pickSafeLabels(labels),
    confidence: 'low'
  };
};

export const normalizeAndValidatePublicDomainPrefix = (value: string) => {
  if (!isCustomPublicDomainPrefixEnabled()) {
    throw new PublicDomainError(
      'Custom public domain prefixes are disabled',
      'INVALID_PUBLIC_DOMAIN'
    );
  }

  const result = validatePublicDomainPrefix(value, getReservedPrefixes());
  if (!result.valid) {
    throw new PublicDomainError(
      getPublicDomainPrefixValidationMessage(result),
      result.reason === 'reserved' ? 'RESERVED_PUBLIC_DOMAIN' : 'INVALID_PUBLIC_DOMAIN'
    );
  }

  return result.value;
};

export const dryRunPublicDomainIngress = async (
  target: PublicDomainTarget,
  k8s: PublicDomainDryRunContext
) => {
  const prefix = normalizeAndValidatePublicDomainPrefix(target.prefix);
  const host = `${prefix}.${target.domain}`;
  const networkName = getDryRunIngressName(prefix);

  try {
    await k8s.apiClient.create(
      {
        apiVersion: 'networking.k8s.io/v1',
        kind: 'Ingress',
        metadata: {
          name: networkName,
          namespace: k8s.namespace,
          labels: {
            [devboxKey]: target.devboxName || 'public-domain-check',
            [publicDomainKey]: prefix
          },
          annotations: {
            'kubernetes.io/ingress.class': 'nginx'
          }
        },
        spec: {
          rules: [
            {
              host,
              http: {
                paths: [
                  {
                    path: '/',
                    pathType: 'Prefix',
                    backend: {
                      service: {
                        name: target.devboxName || 'public-domain-check',
                        port: {
                          number: 80
                        }
                      }
                    }
                  }
                ]
              }
            }
          ]
        }
      },
      undefined,
      'All',
      'devbox-public-domain-check'
    );
  } catch (error) {
    if (isIngressPublicDomainConflictError(error)) {
      throw new PublicDomainError(
        'Public domain is already in use by another workspace.',
        'PUBLIC_DOMAIN_CONFLICT',
        409
      );
    }

    throw error;
  }

  return {
    prefix,
    host
  };
};

export const ensurePublicDomainTargetsAvailable = async (
  targets: PublicDomainTarget[],
  k8s: PublicDomainK8sContext
) => {
  if (!isCustomPublicDomainPrefixEnabled()) return;
  if (targets.length === 0) return;

  const seenHosts = new Set<string>();
  const networkNamesByHost = new Map<string, Set<string>>();

  for (const target of targets) {
    const prefix = normalizeAndValidatePublicDomainPrefix(target.prefix);
    const host = `${prefix}.${target.domain}`;

    if (seenHosts.has(host)) {
      throw new PublicDomainError(
        `Public domain "${host}" is duplicated in this DevBox`,
        'PUBLIC_DOMAIN_CONFLICT',
        409
      );
    }

    target.prefix = prefix;
    seenHosts.add(host);

    if (target.networkName) {
      const networkNames = networkNamesByHost.get(host) || new Set<string>();
      networkNames.add(target.networkName);
      networkNamesByHost.set(host, networkNames);
    }
  }

  const { body } = await k8s.k8sNetworkingApp.listNamespacedIngress(k8s.namespace);

  for (const item of body.items || []) {
    const ingressName = item.metadata?.name || '';
    const hosts =
      item.spec?.rules
        ?.map((rule) => rule.host)
        .filter((host): host is string => typeof host === 'string') || [];
    const conflictingHost = hosts.find((host) => {
      if (!seenHosts.has(host)) return false;
      return !networkNamesByHost.get(host)?.has(ingressName);
    });

    if (conflictingHost) {
      const conflictOwner = getPublicDomainConflictOwner(item, conflictingHost);
      throw new PublicDomainError(
        `Public domain "${conflictingHost}" is already used by ${conflictOwner.displayType} "${conflictOwner.displayName}" in this workspace.`,
        'PUBLIC_DOMAIN_CONFLICT',
        409,
        conflictOwner
      );
    }
  }
};
