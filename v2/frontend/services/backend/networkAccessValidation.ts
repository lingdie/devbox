import type { KubernetesObjectApi, V1Ingress, NetworkingV1Api } from '@kubernetes/client-node';
import yaml from 'js-yaml';

import { devboxKey, publicDomainKey, YamlKindEnum } from '@/constants/devbox';
import {
  getCustomDomainCertificateCoverage,
  type CustomDomainCertificateCoverageResult
} from '@/services/backend/customDomainCertificate';
import {
  dryRunPublicDomainIngress,
  ensurePublicDomainTargetsAvailable,
  PublicDomainError,
  type PublicDomainTarget
} from '@/services/backend/publicDomain';
import type { DevboxEditTypeV2, DevboxPatchPropsType, NetworkType } from '@/types/devbox';
import { normalizeCustomDomainMode, normalizeDomainName } from '@/utils/customDomain';
import { adaptIngressToNetwork } from '@/utils/ingressNetwork';
import { resolvePublicDomainParts } from '@/utils/publicDomain';

type NetworkAccessNetwork = Partial<NetworkType> & {
  number?: number;
  exposesPublicDomain?: boolean;
  isPublic?: boolean;
};

type ValidateNetworkAccessOptions = {
  apiClient?: KubernetesObjectApi;
  k8sNetworkingApp: NetworkingV1Api;
  namespace: string;
  ingressDomain?: string;
  customDomainMode?: string;
  customDomainCertificateSecretName?: string;
  customPublicDomainPrefixEnabled?: string;
  devboxName?: string;
};

export class NetworkAccessValidationError extends Error {
  constructor(
    message: string,
    public code: string,
    public statusCode = 400,
    public details?: unknown
  ) {
    super(message);
    this.name = 'NetworkAccessValidationError';
  }
}

const isPublicNetwork = (network: NetworkAccessNetwork) =>
  Boolean(network.openPublicDomain ?? network.exposesPublicDomain ?? network.isPublic);

const normalizeNetwork = <T extends NetworkAccessNetwork>(
  network: T,
  ingressDomain: string,
  customPublicDomainPrefixEnabled?: string
): T => {
  const managedDomain = normalizeDomainName(ingressDomain);
  const normalizedCustomDomain = normalizeDomainName(network.customDomain || '');
  if (customPublicDomainPrefixEnabled !== 'true') {
    return {
      ...network,
      customDomain: normalizedCustomDomain
    };
  }

  const publicDomainParts = resolvePublicDomainParts(network, managedDomain);

  return {
    ...network,
    customDomain: normalizedCustomDomain,
    publicDomain: publicDomainParts.prefix,
    domain: managedDomain
  };
};

const getPublicDomainTargets = ({
  networks,
  ingressDomain,
  devboxName
}: {
  networks: NetworkAccessNetwork[];
  ingressDomain: string;
  devboxName?: string;
}) => {
  const managedDomain = normalizeDomainName(ingressDomain);

  return networks
    .filter((network) => isPublicNetwork(network) && !normalizeDomainName(network.customDomain || ''))
    .map((network): PublicDomainTarget => {
      const publicDomainParts = resolvePublicDomainParts(network, managedDomain);

      if (!publicDomainParts.prefix || !managedDomain) {
        throw new NetworkAccessValidationError(
          'Public domain prefix and domain are required',
          'INVALID_PUBLIC_DOMAIN',
          400
        );
      }

      return {
        prefix: publicDomainParts.prefix,
        domain: managedDomain,
        devboxName,
        networkName: network.networkName
      };
    });
};

const validateCustomDomainCertificates = async ({
  networks,
  customDomainCertificateSecretName
}: {
  networks: NetworkAccessNetwork[];
  customDomainCertificateSecretName?: string;
}) => {
  const customDomains = Array.from(
    new Set(
      networks
        .filter(isPublicNetwork)
        .map((network) => normalizeDomainName(network.customDomain || ''))
        .filter(Boolean)
    )
  );

  await Promise.all(
    customDomains.map(async (customDomain) => {
      const coverage = await getCustomDomainCertificateCoverage({
        customDomain,
        tlsSecretName: customDomainCertificateSecretName || 'wildcard-cert'
      });

      if (coverage.status !== 'covered') {
        throw new NetworkAccessValidationError(
          `Custom domain "${customDomain}" is not covered by the Admin certificate`,
          'CUSTOM_DOMAIN_CERTIFICATE_NOT_COVERED',
          409,
          coverage
        );
      }
    })
  );
};

const validateNetworkAccessList = async (
  networks: NetworkAccessNetwork[],
  options: ValidateNetworkAccessOptions
) => {
  const ingressDomain = options.ingressDomain || process.env.INGRESS_DOMAIN || '';
  const customDomainMode = normalizeCustomDomainMode(
    options.customDomainMode || process.env.CUSTOM_DOMAIN_MODE
  );
  const customPublicDomainPrefixEnabled =
    options.customPublicDomainPrefixEnabled ||
    process.env.CUSTOM_PUBLIC_DOMAIN_PREFIX_ENABLED ||
    'false';

  if (customPublicDomainPrefixEnabled === 'true') {
    const publicDomainTargets = getPublicDomainTargets({
      networks,
      ingressDomain,
      devboxName: options.devboxName
    });

    try {
      await ensurePublicDomainTargetsAvailable(publicDomainTargets, {
        k8sNetworkingApp: options.k8sNetworkingApp,
        namespace: options.namespace
      });
      if (options.apiClient) {
        await Promise.all(
          publicDomainTargets.map(async (target) => {
            const host = `${target.prefix}.${target.domain}`;
            const existingIngress = target.networkName
              ? await options.k8sNetworkingApp
                  .readNamespacedIngress(target.networkName, options.namespace)
                  .then((response) => response.body)
                  .catch(() => null)
              : null;
            const isExistingOwner =
              existingIngress?.spec?.rules?.some((rule) => rule.host === host) || false;

            if (!isExistingOwner) {
              await dryRunPublicDomainIngress(target, {
                apiClient: options.apiClient!,
                namespace: options.namespace
              });
            }
          })
        );
      }
    } catch (error) {
      if (error instanceof PublicDomainError) {
        throw new NetworkAccessValidationError(
          error.message,
          error.code,
          error.status,
          error.conflictOwner
        );
      }
      throw error;
    }
  }

  if (customDomainMode === 'certificate') {
    await validateCustomDomainCertificates({
      networks,
      customDomainCertificateSecretName:
        options.customDomainCertificateSecretName ||
        process.env.CUSTOM_DOMAIN_CERTIFICATE_SECRET_NAME
    });
  }
};

export const validateDevboxNetworkAccess = async <T extends Pick<DevboxEditTypeV2, 'networks'>>(
  data: T,
  options: ValidateNetworkAccessOptions & { devboxName?: string }
): Promise<T> => {
  const ingressDomain = options.ingressDomain || process.env.INGRESS_DOMAIN || '';
  const customPublicDomainPrefixEnabled =
    options.customPublicDomainPrefixEnabled ||
    process.env.CUSTOM_PUBLIC_DOMAIN_PREFIX_ENABLED ||
    'false';
  const normalizedNetworks = (data.networks || []).map((network) =>
    normalizeNetwork(network, ingressDomain, customPublicDomainPrefixEnabled)
  );

  await validateNetworkAccessList(normalizedNetworks, {
    ...options,
    ingressDomain,
    customPublicDomainPrefixEnabled
  });

  return {
    ...data,
    networks: normalizedNetworks
  };
};

const isIngressObject = (value: unknown): value is V1Ingress =>
  Boolean(value && typeof value === 'object' && (value as V1Ingress).kind === YamlKindEnum.Ingress);

const toIngressPatchObject = (value: Record<string, any>): V1Ingress => ({
  ...value,
  kind: YamlKindEnum.Ingress
});

const readIngressesFromYaml = (value: string) =>
  yaml
    .loadAll(value)
    .filter(isIngressObject)
    .map((item) => item as V1Ingress);

const getDevboxNameFromIngress = (ingress: V1Ingress, fallback?: string) =>
  ingress.metadata?.labels?.[devboxKey] || fallback || ingress.metadata?.name || '';

const normalizeIngressNetwork = (
  ingress: V1Ingress,
  options: Pick<
    ValidateNetworkAccessOptions,
    'ingressDomain' | 'customPublicDomainPrefixEnabled' | 'devboxName'
  >
) => {
  const fallbackDomain = options.ingressDomain || process.env.INGRESS_DOMAIN || '';
  const adaptedNetwork = adaptIngressToNetwork(ingress, {
    fallbackDomain,
    customPublicDomainPrefixEnabled: options.customPublicDomainPrefixEnabled
  });
  const host = normalizeDomainName(
    ingress.spec?.rules?.find((rule) => rule.host)?.host ||
      ingress.spec?.tls?.[0]?.hosts?.find(Boolean) ||
      ''
  );
  const publicDomainLabel = ingress.metadata?.labels?.[publicDomainKey] || '';
  const publicDomainHost = normalizeDomainName(adaptedNetwork.publicDomainHost || '');
  const normalizedFallbackDomain = normalizeDomainName(fallbackDomain);
  const hostUsesFallbackDomain =
    normalizedFallbackDomain && host.endsWith(`.${normalizedFallbackDomain}`);
  const isCustomDomain =
    host &&
    !hostUsesFallbackDomain &&
    (!publicDomainLabel || !publicDomainHost || host !== publicDomainHost);

  return {
    ...adaptedNetwork,
    openPublicDomain: Boolean(host || adaptedNetwork.openPublicDomain),
    customDomain: adaptedNetwork.customDomain || (isCustomDomain ? host : ''),
    networkName: adaptedNetwork.networkName || ingress.metadata?.name || '',
    port: adaptedNetwork.port,
    protocol: adaptedNetwork.protocol,
    serviceName: options.devboxName || getDevboxNameFromIngress(ingress)
  };
};

export const validateIngressPatchNetworkAccess = async ({
  patch,
  devboxName,
  ...options
}: ValidateNetworkAccessOptions & {
  patch: DevboxPatchPropsType;
  devboxName: string;
}) => {
  const ingresses = patch.flatMap((item) => {
    if (item.kind !== YamlKindEnum.Ingress || item.type === 'delete') return [];
    if (item.type === 'create') return readIngressesFromYaml(item.value);
    return item.value ? [toIngressPatchObject(item.value)] : [];
  });

  if (ingresses.length === 0) return;

  const networks = ingresses.map((ingress) =>
    normalizeIngressNetwork(ingress, {
      ...options,
      devboxName
    })
  );

  await validateNetworkAccessList(networks, {
    ...options,
    devboxName
  });
};

export const getNetworkAccessValidationMessage = (error: unknown) => {
  const maybeCoverage = (error as NetworkAccessValidationError)
    ?.details as CustomDomainCertificateCoverageResult;
  if (maybeCoverage?.status) {
    return `${(error as Error).message}: ${maybeCoverage.status}`;
  }

  return error instanceof Error ? error.message : String(error);
};
