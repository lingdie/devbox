const storageLimitPattern = /^[1-9]\d*Gi$/;

export const DEFAULT_STORAGE_LIMIT = '10Gi';

export const normalizeStorageLimit = (
  storageLimit?: string,
  fallback: string = DEFAULT_STORAGE_LIMIT
) => {
  const normalizedFallback = storageLimitPattern.test(fallback) ? fallback : DEFAULT_STORAGE_LIMIT;
  const trimmed = storageLimit?.trim();

  return trimmed && storageLimitPattern.test(trimmed) ? trimmed : normalizedFallback;
};
