import { getPublicDomainHost } from './publicDomain';

export const WEBIDE_WORKING_DIR = '/home/devbox/project';

export type WebIDEPortTarget = {
  publicDomain?: string;
  domain?: string;
  customDomain?: string;
  exposesPublicDomain?: boolean;
  openPublicDomain?: boolean;
};

export type WebIDEReadyResult = {
  url: string;
  ready: boolean;
};

const normalizeHost = (host = '') =>
  host
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/g, '')
    .toLowerCase();

const normalizeReadyUrl = (url = '') => url.trim().replace(/\/+$/g, '').toLowerCase();

export const getWebIDEHost = (target: WebIDEPortTarget, fallbackDomain: string) =>
  normalizeHost(target.customDomain || getPublicDomainHost(target, fallbackDomain));

export const getWebIDEUrl = (
  target: WebIDEPortTarget,
  fallbackDomain: string,
  workingDir = WEBIDE_WORKING_DIR
) => {
  const host = getWebIDEHost(target, fallbackDomain);
  return host ? `https://${host}/?folder=${workingDir}` : '';
};

export const getWebIDEReadyUrl = (host: string) => {
  const normalizedHost = normalizeHost(host);
  return normalizedHost ? `https://${normalizedHost}` : '';
};

export const isWebIDEReady = (results: WebIDEReadyResult[] = [], host: string) => {
  const readyUrl = normalizeReadyUrl(getWebIDEReadyUrl(host));
  return (
    Boolean(readyUrl) &&
    results.some((result) => result.ready && normalizeReadyUrl(result.url) === readyUrl)
  );
};
