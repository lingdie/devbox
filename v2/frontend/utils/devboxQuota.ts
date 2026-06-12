import type { DevboxEditTypeV2 } from '@/types/devbox';

export type DevboxQuotaRequirements = Partial<
  Record<'cpu' | 'memory' | 'gpu' | 'nodeport' | 'storage', number>
> & {
  traffic?: boolean | number;
};

const getPositiveDelta = (current = 0, previous = 0) => {
  const delta = current - previous;
  return Number.isFinite(delta) && delta > 0 ? delta : undefined;
};

type BuildDevboxQuotaRequirementsParams = {
  formData: DevboxEditTypeV2;
  oldDevboxData?: DevboxEditTypeV2 | null;
  isEdit: boolean;
  includeTraffic?: boolean;
};

export const buildDevboxQuotaRequirements = ({
  formData,
  oldDevboxData,
  isEdit,
  includeTraffic = false
}: BuildDevboxQuotaRequirementsParams): DevboxQuotaRequirements => {
  const requirements: DevboxQuotaRequirements = {};
  const currentGpuAmount = formData.gpu?.amount || 0;

  if (!isEdit) {
    requirements.cpu = formData.cpu;
    requirements.memory = formData.memory;

    if (currentGpuAmount > 0) {
      requirements.gpu = currentGpuAmount;
    }

    if (includeTraffic) {
      requirements.traffic = true;
    }

    return requirements;
  }

  const cpuDelta = getPositiveDelta(formData.cpu, oldDevboxData?.cpu ?? 0);
  const memoryDelta = getPositiveDelta(formData.memory, oldDevboxData?.memory ?? 0);
  const gpuDelta = getPositiveDelta(currentGpuAmount, oldDevboxData?.gpu?.amount ?? 0);

  if (cpuDelta !== undefined) {
    requirements.cpu = cpuDelta;
  }

  if (memoryDelta !== undefined) {
    requirements.memory = memoryDelta;
  }

  if (gpuDelta !== undefined) {
    requirements.gpu = gpuDelta;
  }

  return requirements;
};
