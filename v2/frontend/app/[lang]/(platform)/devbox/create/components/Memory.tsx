'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { useFormContext } from 'react-hook-form';

import { DevboxEditTypeV2 } from '@/types/devbox';
import { useEnvStore } from '@/stores/env';
import { parseNumericSliderMarks } from '@/utils/sliderMarks';

import { Label } from '@labring/sealos-ui/label';
import { Slider } from '@labring/sealos-ui/slider';

const fallbackMemorySlideMarkList = [
  { label: '2', value: 2048 },
  { label: '4', value: 4096 },
  { label: '8', value: 8192 },
  { label: '16', value: 16384 },
  { label: '32', value: 32768 }
];

export default function Memory() {
  const t = useTranslations();
  const { env } = useEnvStore();
  const { watch, setValue } = useFormContext<DevboxEditTypeV2>();

  const MemorySlideMarkList = useMemo(() => {
    return parseNumericSliderMarks({
      raw: env.memorySlideMarkList,
      fallback: fallbackMemorySlideMarkList,
      valueScale: 1024
    });
  }, [env.memorySlideMarkList]);

  const currentValue = watch('memory');
  const currentIndex = MemorySlideMarkList.findIndex((item) => item.value === currentValue);
  const sharedMemory = watch('sharedMemory');

  return (
    <div className="flex items-start gap-10">
      <Label className="w-[3.75rem] font-medium text-gray-900">{t('memory')}</Label>
      <div className="flex-1">
        <Slider
          value={[currentIndex !== -1 ? currentIndex : 0]}
          onValueChange={(values) => {
            const index = values[0];
            const newMemory = MemorySlideMarkList[index].value;
            const newMaxSharedMemory = Math.floor(newMemory / 1024);

            setValue('memory', newMemory);

            if (sharedMemory?.enabled && sharedMemory.sizeLimit > newMaxSharedMemory) {
              setValue('sharedMemory', {
                ...sharedMemory,
                sizeLimit: newMaxSharedMemory
              });
            }
          }}
          max={MemorySlideMarkList.length - 1}
          min={0}
          step={1}
          marks={MemorySlideMarkList}
        />
      </div>
    </div>
  );
}
