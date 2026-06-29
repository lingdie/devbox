export const DEFAULT_DEVBOX_DELETION_WAIT_RETRIES = 30;
export const DEFAULT_DEVBOX_DELETION_WAIT_INTERVAL_MS = 1000;

export const isKubernetesNotFoundError = (error: any) =>
  error?.response?.statusCode === 404 ||
  error?.statusCode === 404 ||
  error?.body?.code === 404 ||
  error?.body?.reason === 'NotFound';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitForDevboxDeletion(
  k8sCustomObjects: any,
  namespace: string,
  devboxName: string,
  {
    maxRetries = DEFAULT_DEVBOX_DELETION_WAIT_RETRIES,
    intervalMs = DEFAULT_DEVBOX_DELETION_WAIT_INTERVAL_MS
  }: {
    maxRetries?: number;
    intervalMs?: number;
  } = {}
): Promise<boolean> {
  for (let i = 0; i < maxRetries; i++) {
    try {
      await k8sCustomObjects.getNamespacedCustomObject(
        'devbox.sealos.io',
        'v1alpha2',
        namespace,
        'devboxes',
        devboxName
      );
    } catch (error: any) {
      if (isKubernetesNotFoundError(error)) {
        return true;
      }
      throw error;
    }

    await sleep(intervalMs);
  }

  return false;
}

export type DevboxNameAvailability = 'available' | 'exists' | 'deleting-timeout';

export const isDevboxMarkedForDeletion = (devbox: any) =>
  !!devbox?.metadata?.deletionTimestamp;

export async function waitForDeletingDevboxBeforeCreate(
  k8sCustomObjects: any,
  namespace: string,
  devboxName: string,
  {
    existingDevbox,
    maxRetries = DEFAULT_DEVBOX_DELETION_WAIT_RETRIES,
    intervalMs = DEFAULT_DEVBOX_DELETION_WAIT_INTERVAL_MS
  }: {
    existingDevbox?: any;
    maxRetries?: number;
    intervalMs?: number;
  } = {}
): Promise<DevboxNameAvailability> {
  let devbox = existingDevbox;

  if (!devbox) {
    try {
      const { body } = await k8sCustomObjects.getNamespacedCustomObject(
        'devbox.sealos.io',
        'v1alpha2',
        namespace,
        'devboxes',
        devboxName
      );
      devbox = body;
    } catch (error: any) {
      if (isKubernetesNotFoundError(error)) {
        return 'available';
      }
      throw error;
    }
  }

  if (!isDevboxMarkedForDeletion(devbox)) {
    return 'exists';
  }

  const deleted = await waitForDevboxDeletion(k8sCustomObjects, namespace, devboxName, {
    maxRetries,
    intervalMs
  });

  return deleted ? 'available' : 'deleting-timeout';
}
