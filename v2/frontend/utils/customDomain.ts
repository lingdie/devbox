import type { CustomDomainMode } from '@/types/devbox';

export const normalizeDomainName = (domain = '') =>
  domain.trim().toLowerCase().replace(/\.+$/g, '');

export const normalizeCustomDomainMode = (mode?: string): CustomDomainMode =>
  mode === 'certificate' ? 'certificate' : 'cname';

export const normalizeCustomDomainCertificateDomains = (domains: string[] = []) =>
  Array.from(new Set(domains.map((domain) => normalizeDomainName(domain)).filter(Boolean)));

export const isDomainCoveredByCertificateDomain = (domain: string, certificateDomain: string) => {
  const normalizedDomain = normalizeDomainName(domain);
  const normalizedCertificateDomain = normalizeDomainName(certificateDomain);

  if (!normalizedDomain || !normalizedCertificateDomain) return false;
  if (normalizedCertificateDomain === normalizedDomain) return true;

  if (!normalizedCertificateDomain.startsWith('*.')) return false;

  const suffix = normalizedCertificateDomain.slice(2);
  if (!suffix || !normalizedDomain.endsWith(`.${suffix}`)) return false;

  const prefix = normalizedDomain.slice(0, -suffix.length - 1);
  return Boolean(prefix) && !prefix.includes('.');
};

export const findMatchingCertificateDomain = (domain: string, certificateDomains: string[] = []) =>
  normalizeCustomDomainCertificateDomains(certificateDomains).find((certificateDomain) =>
    isDomainCoveredByCertificateDomain(domain, certificateDomain)
  );

export const isDomainCoveredByCertificateDomains = (
  domain: string,
  certificateDomains: string[] = []
) => Boolean(findMatchingCertificateDomain(domain, certificateDomains));
