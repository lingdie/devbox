import type { NetworkType } from '@/types/devbox';
import type { PortInfos } from '@/types/ingress';
import { normalizeDomainName } from './customDomain';

export const PUBLIC_DOMAIN_PREFIX_MAX_LENGTH = 63;
export const PUBLIC_DOMAIN_PREFIX_MIN_LENGTH = 3;

export type PublicDomainPrefixValidationResult =
  | { valid: true; value: string }
  | { valid: false; value: string; reason: 'format' | 'reserved' };

type InvalidPublicDomainPrefixValidationResult = Extract<
  PublicDomainPrefixValidationResult,
  { valid: false }
>;

export type PublicDomainNetwork = Partial<NetworkType> & {
  openPublicDomain?: boolean;
  publicDomain?: string;
  domain?: string;
  customDomain?: string;
};

export type DuplicatePublicDomainHost = {
  host: string;
  indexes: number[];
};

export type PublicDomainPrefixLocalCheckResult =
  | {
      valid: true;
      value: string;
      host: string;
    }
  | {
      valid: false;
      value: string;
      host: string;
      reason: 'format' | 'reserved' | 'duplicate';
      duplicate?: DuplicatePublicDomainHost;
    };

export type PublicDomainCheckConflictOwner = {
  displayType?: string;
  displayName?: string;
};

const publicDomainCheckErrorCodes = [
  'INVALID_PUBLIC_DOMAIN',
  'RESERVED_PUBLIC_DOMAIN',
  'PUBLIC_DOMAIN_CONFLICT'
] as const;

export type PublicDomainCheckErrorCode = (typeof publicDomainCheckErrorCodes)[number];

const isPublicDomainCheckErrorCode = (value: unknown): value is PublicDomainCheckErrorCode =>
  typeof value === 'string' &&
  publicDomainCheckErrorCodes.includes(value as PublicDomainCheckErrorCode);

const getNestedPublicDomainCheckErrorCode = (
  error: unknown,
  depth = 0
): PublicDomainCheckErrorCode | '' => {
  if (!error || depth > 4) return '';

  if (isPublicDomainCheckErrorCode(error)) {
    return error;
  }

  if (typeof error !== 'object') {
    return '';
  }

  const candidate = error as Record<string, any>;
  if (isPublicDomainCheckErrorCode(candidate.code)) {
    return candidate.code;
  }

  if (candidate.code === 409 || candidate.status === 409 || candidate.statusCode === 409) {
    return 'PUBLIC_DOMAIN_CONFLICT';
  }

  return (
    getNestedPublicDomainCheckErrorCode(candidate.data, depth + 1) ||
    getNestedPublicDomainCheckErrorCode(candidate.error, depth + 1) ||
    getNestedPublicDomainCheckErrorCode(candidate.body, depth + 1) ||
    getNestedPublicDomainCheckErrorCode(candidate.response?.data, depth + 1)
  );
};

export const getPublicDomainCheckErrorCode = (error: unknown) =>
  getNestedPublicDomainCheckErrorCode(error);

const getNestedPublicDomainCheckConflictOwner = (
  error: unknown,
  depth = 0
): PublicDomainCheckConflictOwner | undefined => {
  if (!error || depth > 4 || typeof error !== 'object') return undefined;

  const candidate = error as Record<string, any>;
  const conflictOwner = candidate.conflictOwner;
  if (
    conflictOwner &&
    typeof conflictOwner === 'object' &&
    (typeof conflictOwner.displayType === 'string' ||
      typeof conflictOwner.displayName === 'string')
  ) {
    return {
      displayType: conflictOwner.displayType,
      displayName: conflictOwner.displayName
    };
  }

  return (
    getNestedPublicDomainCheckConflictOwner(candidate.data, depth + 1) ||
    getNestedPublicDomainCheckConflictOwner(candidate.error, depth + 1) ||
    getNestedPublicDomainCheckConflictOwner(candidate.body, depth + 1) ||
    getNestedPublicDomainCheckConflictOwner(candidate.response?.data, depth + 1)
  );
};

export const getPublicDomainCheckConflictOwner = (error: unknown) =>
  getNestedPublicDomainCheckConflictOwner(error);

export const normalizePublicDomainPrefix = (value = '') => value.trim().toLowerCase();

export const normalizePublicDomainReservedPrefixes = (prefixes?: unknown) => {
  if (Array.isArray(prefixes)) {
    return prefixes
      .filter((prefix): prefix is string => typeof prefix === 'string')
      .map(normalizePublicDomainPrefix)
      .filter(Boolean);
  }

  if (typeof prefixes === 'string') {
    return prefixes
      .split(',')
      .map(normalizePublicDomainPrefix)
      .filter(Boolean);
  }

  return [];
};

export const validatePublicDomainPrefix = (
  value: string,
  reservedPrefixes: string[] = []
): PublicDomainPrefixValidationResult => {
  const normalized = normalizePublicDomainPrefix(value);
  const pattern = new RegExp(
    `^[a-z0-9](?:[a-z0-9-]{${PUBLIC_DOMAIN_PREFIX_MIN_LENGTH - 2},${
      PUBLIC_DOMAIN_PREFIX_MAX_LENGTH - 2
    }}[a-z0-9])$`
  );

  if (!pattern.test(normalized)) {
    return { valid: false, value: normalized, reason: 'format' };
  }

  if (new Set(reservedPrefixes.map(normalizePublicDomainPrefix)).has(normalized)) {
    return { valid: false, value: normalized, reason: 'reserved' };
  }

  return { valid: true, value: normalized };
};

export const getPublicDomainPrefixValidationMessage = (
  result: InvalidPublicDomainPrefixValidationResult
) => {
  if (result.reason === 'reserved') {
    return `Public domain prefix "${result.value}" is reserved`;
  }

  return `Public domain prefix "${result.value}" must be ${PUBLIC_DOMAIN_PREFIX_MIN_LENGTH}-${PUBLIC_DOMAIN_PREFIX_MAX_LENGTH} characters and contain only lowercase letters, numbers, or hyphens. It cannot start or end with a hyphen.`;
};

export const splitPublicDomainHost = (host = '', fallbackDomain = '') => {
  const normalizedHost = normalizeDomainName(host);
  const normalizedFallbackDomain = normalizeDomainName(fallbackDomain);

  if (!normalizedHost) {
    return {
      prefix: '',
      domain: normalizedFallbackDomain,
      host: ''
    };
  }

  if (
    normalizedFallbackDomain &&
    normalizedHost !== normalizedFallbackDomain &&
    normalizedHost.endsWith(`.${normalizedFallbackDomain}`)
  ) {
    return {
      prefix: normalizedHost.slice(0, -normalizedFallbackDomain.length - 1),
      domain: normalizedFallbackDomain,
      host: normalizedHost
    };
  }

  const [prefix = '', ...domainParts] = normalizedHost.split('.');
  const inferredDomain = domainParts.join('.');

  return {
    prefix,
    domain: inferredDomain || normalizedFallbackDomain,
    host: inferredDomain ? normalizedHost : ''
  };
};

export const resolvePublicDomainParts = (
  network: PublicDomainNetwork,
  fallbackDomain: string
) => {
  const configuredDomain = normalizeDomainName(network.domain || fallbackDomain);
  const rawPublicDomain = normalizeDomainName(network.publicDomain || '');

  if (!rawPublicDomain) {
    return {
      prefix: '',
      domain: configuredDomain,
      host: ''
    };
  }

  if (
    configuredDomain &&
    rawPublicDomain !== configuredDomain &&
    rawPublicDomain.endsWith(`.${configuredDomain}`)
  ) {
    return {
      prefix: rawPublicDomain.slice(0, -configuredDomain.length - 1),
      domain: configuredDomain,
      host: rawPublicDomain
    };
  }

  if (network.domain) {
    return {
      prefix: rawPublicDomain,
      domain: configuredDomain,
      host: configuredDomain ? `${rawPublicDomain}.${configuredDomain}` : rawPublicDomain
    };
  }

  if (rawPublicDomain.includes('.')) {
    const parts = splitPublicDomainHost(rawPublicDomain, fallbackDomain);
    return {
      prefix: parts.prefix,
      domain: parts.domain,
      host: rawPublicDomain
    };
  }

  return {
    prefix: rawPublicDomain,
    domain: configuredDomain,
    host: configuredDomain ? `${rawPublicDomain}.${configuredDomain}` : rawPublicDomain
  };
};

export const getPublicDomainHost = (network: PublicDomainNetwork, fallbackDomain: string) =>
  resolvePublicDomainParts(network, fallbackDomain).host;

export const getPublicDomainPrefix = (network: PublicDomainNetwork, fallbackDomain: string) =>
  resolvePublicDomainParts(network, fallbackDomain).prefix;

export const getDuplicatePublicDomainHosts = (
  networks: PortInfos | PublicDomainNetwork[],
  fallbackDomain: string
) => {
  const indexesByHost = new Map<string, number[]>();

  networks.forEach((network, index) => {
    if (!network.openPublicDomain || network.customDomain) return;

    const host = getPublicDomainHost(network, fallbackDomain);
    if (!host) return;

    indexesByHost.set(host, [...(indexesByHost.get(host) || []), index]);
  });

  return Array.from(indexesByHost.entries())
    .filter(([, indexes]) => indexes.length > 1)
    .map(([host, indexes]): DuplicatePublicDomainHost => ({ host, indexes }));
};

export const checkPublicDomainPrefixLocalStatus = ({
  networks,
  index,
  prefix,
  domain,
  fallbackDomain,
  reservedPrefixes = []
}: {
  networks: PublicDomainNetwork[];
  index: number;
  prefix: string;
  domain: string;
  fallbackDomain: string;
  reservedPrefixes?: string[];
}): PublicDomainPrefixLocalCheckResult => {
  const targetDomain = normalizeDomainName(domain || fallbackDomain);
  const result = validatePublicDomainPrefix(prefix, reservedPrefixes);
  const host = result.value && targetDomain ? `${result.value}.${targetDomain}` : result.value;

  if (!result.valid) {
    return {
      valid: false,
      value: result.value,
      host,
      reason: result.reason
    };
  }

  const currentNetwork = networks[index];
  if (!currentNetwork) {
    return {
      valid: true,
      value: result.value,
      host
    };
  }

  const candidateNetworks = [...networks];
  candidateNetworks[index] = {
    ...currentNetwork,
    openPublicDomain: true,
    publicDomain: result.value,
    domain: targetDomain,
    customDomain: ''
  };
  const duplicate = getDuplicatePublicDomainHosts(candidateNetworks, fallbackDomain).find(
    (item) => item.indexes.includes(index)
  );

  if (duplicate) {
    return {
      valid: false,
      value: result.value,
      host: duplicate.host,
      reason: 'duplicate',
      duplicate
    };
  }

  return {
    valid: true,
    value: result.value,
    host
  };
};
