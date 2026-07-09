import type { V1Ingress } from '@kubernetes/client-node';

import { ingressProtocolKey, publicDomainKey } from '@/constants/devbox';
import type { DevboxNetworkRouteType, ProtocolType } from '@/types/devbox';
import { normalizeDomainName } from './customDomain';
import { splitPublicDomainHost } from './publicDomain';
import { normalizeNetworkRoutePathType } from './networkRoutes';

type AdaptIngressNetworkOptions = {
  fallbackDomain: string;
  customPublicDomainPrefixEnabled?: string;
};

const getIngressHost = (ingress: V1Ingress) =>
  ingress.spec?.rules?.find((rule) => rule.host)?.host ||
  ingress.spec?.tls?.[0]?.hosts?.find(Boolean) ||
  '';

const getIngressPaths = (ingress: V1Ingress) =>
  ingress.spec?.rules?.flatMap((rule) => rule.http?.paths || []) || [];

const getPublicDomainPartsFromLabel = ({
  label,
  host,
  fallbackDomain,
  customPublicDomainPrefixEnabled
}: {
  label: string;
  host: string;
  fallbackDomain: string;
  customPublicDomainPrefixEnabled?: string;
}) => {
  const normalizedLabel = normalizeDomainName(label);
  const normalizedHost = normalizeDomainName(host);
  const normalizedFallbackDomain = normalizeDomainName(fallbackDomain);
  const labelLooksLikeHost = normalizedLabel.includes('.');
  const splitLabel = splitPublicDomainHost(normalizedLabel, normalizedFallbackDomain);
  const shouldReturnPrefix = customPublicDomainPrefixEnabled === 'true' || !labelLooksLikeHost;

  if (!normalizedLabel) {
    const splitHost = splitPublicDomainHost(normalizedHost, normalizedFallbackDomain);
    return {
      publicDomain: shouldReturnPrefix ? splitHost.prefix : normalizedHost,
      domain: shouldReturnPrefix ? splitHost.domain : '',
      publicDomainHost: normalizedHost
    };
  }

  if (!labelLooksLikeHost && normalizedHost.startsWith(`${normalizedLabel}.`)) {
    const hostDomain = normalizedHost.slice(normalizedLabel.length + 1);
    return {
      publicDomain: shouldReturnPrefix ? normalizedLabel : normalizedHost,
      domain: shouldReturnPrefix ? hostDomain : '',
      publicDomainHost: normalizedHost
    };
  }

  return {
    publicDomain: shouldReturnPrefix ? splitLabel.prefix : normalizedLabel,
    domain: shouldReturnPrefix ? splitLabel.domain : '',
    publicDomainHost: labelLooksLikeHost
      ? normalizedLabel
      : splitLabel.domain
      ? `${splitLabel.prefix}.${splitLabel.domain}`
      : normalizedHost
  };
};

export const adaptIngressToNetwork = (
  ingress: V1Ingress,
  options: AdaptIngressNetworkOptions
) => {
  const host = normalizeDomainName(getIngressHost(ingress));
  const defaultDomain = ingress.metadata?.labels?.[publicDomainKey] || '';
  const protocol =
    (ingress.metadata?.annotations?.[ingressProtocolKey] as ProtocolType | undefined) || 'HTTP';
  const paths = getIngressPaths(ingress);
  const firstPort = paths[0]?.backend?.service?.port?.number;
  const publicDomainParts = getPublicDomainPartsFromLabel({
    label: defaultDomain,
    host,
    fallbackDomain: options.fallbackDomain,
    customPublicDomainPrefixEnabled: options.customPublicDomainPrefixEnabled
  });
  const publicDomainHost = normalizeDomainName(publicDomainParts.publicDomainHost);
  const customDomain = host && publicDomainHost && host !== publicDomainHost ? host : '';
  const routes: DevboxNetworkRouteType[] = paths.map((path) => ({
    path: path.path || '/',
    pathType: normalizeNetworkRoutePathType(path.pathType),
    serviceName: path.backend?.service?.name || '',
    servicePort: path.backend?.service?.port?.number
  }));

  return {
    networkName: ingress.metadata?.name || '',
    port: firstPort,
    protocol,
    openPublicDomain: Boolean(defaultDomain || host),
    publicDomain: publicDomainParts.publicDomain,
    publicDomainHost,
    domain: publicDomainParts.domain,
    customDomain,
    routes
  };
};

export const getIngressReadyProbePath = (ingress: V1Ingress) => {
  const firstPath = getIngressPaths(ingress)[0];
  const path = firstPath?.path || '/';
  if (firstPath?.pathType === 'ImplementationSpecific') {
    const literalPrefix = path.match(/^\/[A-Za-z0-9._~!$&'+,;=:@%-]+/)?.[0];
    return literalPrefix || '/';
  }

  return path.startsWith('/') ? path : `/${path}`;
};

export const getNetworkExternalHost = (network: {
  customDomain?: string;
  publicDomainHost?: string;
  publicDomain?: string;
}) =>
  normalizeDomainName(network.customDomain || network.publicDomainHost || network.publicDomain || '');
