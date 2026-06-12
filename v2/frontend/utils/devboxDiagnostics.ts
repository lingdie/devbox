import type { DevboxConditionItemType, DevboxStorageDiagnostic } from '@/types/devbox';
import type { V1ContainerStatus } from '@kubernetes/client-node';

const STORAGE_FULL_REASON = 'StorageFull';
const POD_READY_TYPE = 'PodReady';
const STORAGE_FULL_MESSAGE_PATTERN = /no space left on device|storagefull/i;
const STORAGE_NEAR_LIMIT_PERCENT = 97;

const getStateMessage = (lastContainerStatus?: V1ContainerStatus) =>
  [
    lastContainerStatus?.state?.waiting?.reason,
    lastContainerStatus?.state?.waiting?.message,
    lastContainerStatus?.state?.terminated?.reason,
    lastContainerStatus?.state?.terminated?.message
  ]
    .filter(Boolean)
    .join(' ');

export const getDevboxStorageDiagnostic = (
  conditions?: DevboxConditionItemType[],
  lastContainerStatus?: V1ContainerStatus
): DevboxStorageDiagnostic | undefined => {
  const storageFullCondition = conditions?.find(
    (condition) =>
      condition.type === POD_READY_TYPE &&
      condition.status === 'False' &&
      condition.reason === STORAGE_FULL_REASON
  );

  if (storageFullCondition) {
    return {
      type: 'storageFull',
      reason: STORAGE_FULL_REASON,
      message: storageFullCondition.message,
      messageKey: 'devbox_storage_full_tip'
    };
  }

  const containerMessage = getStateMessage(lastContainerStatus);
  if (STORAGE_FULL_MESSAGE_PATTERN.test(containerMessage)) {
    return {
      type: 'storageFull',
      reason: STORAGE_FULL_REASON,
      message: containerMessage,
      messageKey: 'devbox_storage_full_tip'
    };
  }

  return undefined;
};

export const isDevboxStorageNearLimit = (percent?: number) =>
  typeof percent === 'number' &&
  Number.isFinite(percent) &&
  percent >= STORAGE_NEAR_LIMIT_PERCENT;
