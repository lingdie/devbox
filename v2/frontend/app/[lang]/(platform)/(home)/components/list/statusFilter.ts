import { DevboxStatusEnum, devboxStatusMap } from '@/constants/devbox';
import { DevboxListItemTypeV2, DevboxStatusMapType } from '@/types/devbox';

export const normalizeStatusFilterValue = (status: string): DevboxStatusEnum => {
  if (
    status === DevboxStatusEnum.Paused ||
    status === DevboxStatusEnum.Shutdown ||
    status === DevboxStatusEnum.Stopped
  ) {
    return DevboxStatusEnum.Stopped;
  }

  return status as DevboxStatusEnum;
};

export const getDefaultStatusFilter = (): DevboxStatusEnum[] =>
  getUniqueStatusValues(Object.keys(devboxStatusMap));

export const getExistingStatusFilterValues = (
  devboxList: DevboxListItemTypeV2[]
): DevboxStatusEnum[] =>
  getUniqueStatusValues(devboxList.map((item) => item.statusPhase || item.status.value));

export const getStatusOptionsFromFilterValues = (
  values: DevboxStatusEnum[]
): DevboxStatusMapType[] => {
  const existingValues = new Set(values);
  const seenValues = new Set<DevboxStatusEnum>();
  const options: DevboxStatusMapType[] = [];

  for (const status of Object.keys(devboxStatusMap)) {
    const value = normalizeStatusFilterValue(status);

    if (!existingValues.has(value) || seenValues.has(value)) {
      continue;
    }

    seenValues.add(value);
    options.push(getStatusFilterOption(value));
  }

  return options;
};

const getStatusFilterOption = (value: DevboxStatusEnum): DevboxStatusMapType => {
  if (value === DevboxStatusEnum.Error) {
    return {
      ...devboxStatusMap.Error,
      label: 'Error',
      value: DevboxStatusEnum.Error
    };
  }

  return devboxStatusMap[value];
};

const getUniqueStatusValues = (values: string[]): DevboxStatusEnum[] => {
  const seenValues = new Set<DevboxStatusEnum>();

  for (const value of values) {
    seenValues.add(normalizeStatusFilterValue(value));
  }

  return Array.from(seenValues);
};
