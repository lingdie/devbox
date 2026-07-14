import type { DevboxEditTypeV2 } from '@/types/devbox';
import { parseNumericSliderMarks, type SliderMark } from '@/utils/sliderMarks';

export const fallbackMemorySlideMarkList: SliderMark[] = [
  { label: '2', value: 2048 },
  { label: '4', value: 4096 },
  { label: '8', value: 8192 },
  { label: '16', value: 16384 },
  { label: '32', value: 32768 }
];

export const parseMemorySlideMarkList = (raw?: string) =>
  parseNumericSliderMarks({
    raw,
    fallback: fallbackMemorySlideMarkList,
    valueScale: 1024
  });

export const alignDevboxMemoryToSlideMarks = (
  formData: DevboxEditTypeV2,
  memorySlideMarkList: SliderMark[]
): DevboxEditTypeV2 => {
  const shouldAlignMemory =
    memorySlideMarkList.length > 0 &&
    !memorySlideMarkList.some((item) => item.value === formData.memory);

  if (!shouldAlignMemory) {
    return formData;
  }

  const memory = memorySlideMarkList[0].value;
  const maxSharedMemorySize = Math.floor(memory / 1024);
  const sharedMemory =
    formData.sharedMemory?.enabled && formData.sharedMemory.sizeLimit > maxSharedMemorySize
      ? {
          ...formData.sharedMemory,
          sizeLimit: maxSharedMemorySize
        }
      : formData.sharedMemory;

  return {
    ...formData,
    memory,
    sharedMemory
  };
};
