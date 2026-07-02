import assert from 'node:assert/strict';

import { DevboxStatusEnum, devboxStatusMap } from '@/constants/devbox';

import {
  getDefaultStatusFilter,
  getExistingStatusFilterValues,
  getStatusOptionsFromFilterValues,
  normalizeStatusFilterValue
} from './statusFilter';

assert.equal(devboxStatusMap.Error.label, 'Pending');
assert.equal(devboxStatusMap.Error.value, DevboxStatusEnum.Pending);
assert.equal(normalizeStatusFilterValue(DevboxStatusEnum.Paused), DevboxStatusEnum.Stopped);
assert.equal(normalizeStatusFilterValue(DevboxStatusEnum.Shutdown), DevboxStatusEnum.Stopped);
assert.equal(normalizeStatusFilterValue(DevboxStatusEnum.Error), DevboxStatusEnum.Error);
assert.equal(normalizeStatusFilterValue(DevboxStatusEnum.Pending), DevboxStatusEnum.Pending);

const defaultValues = getDefaultStatusFilter().sort();

assert(defaultValues.includes(DevboxStatusEnum.Error));
assert(defaultValues.includes(DevboxStatusEnum.Pending));

const existingValues = getExistingStatusFilterValues([
  { status: { value: DevboxStatusEnum.Shutdown } },
  { status: { value: DevboxStatusEnum.Paused } },
  { status: { value: DevboxStatusEnum.Stopped } },
  { status: { value: DevboxStatusEnum.Pending }, statusPhase: DevboxStatusEnum.Error },
  { status: { value: DevboxStatusEnum.Pending }, statusPhase: DevboxStatusEnum.Pending },
  { status: { value: DevboxStatusEnum.Running }, statusPhase: DevboxStatusEnum.Running }
] as never).sort();

assert.deepEqual(existingValues, [
  DevboxStatusEnum.Error,
  DevboxStatusEnum.Pending,
  DevboxStatusEnum.Running,
  DevboxStatusEnum.Stopped
]);

const optionValues = getStatusOptionsFromFilterValues(existingValues).map((option) => option.value);
const errorOption = getStatusOptionsFromFilterValues(existingValues).find(
  (option) => option.value === DevboxStatusEnum.Error
);

assert.deepEqual(optionValues, [
  DevboxStatusEnum.Stopped,
  DevboxStatusEnum.Running,
  DevboxStatusEnum.Pending,
  DevboxStatusEnum.Error
]);
assert.equal(errorOption?.label, 'Error');
