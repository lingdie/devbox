'use client';

import dayjs from 'dayjs';
import * as echarts from 'echarts';
import React, { useEffect, useMemo, useRef } from 'react';
import { useTranslations } from 'next-intl';

import { cn } from '@labring/sealos-ui';
import { Tooltip, TooltipContent, TooltipTrigger } from '@labring/sealos-ui/tooltip';
import type { RWStorageData } from '@/types/monitor';
import { formatBytes } from '@/utils/format';

type StorageUsagePieProps = {
  data?: RWStorageData;
  storageLimit?: string;
  className?: string;
  variant?: 'inline' | 'card';
};

const StorageUsagePie = ({
  data,
  storageLimit,
  className,
  variant = 'inline'
}: StorageUsagePieProps) => {
  const t = useTranslations();
  const Dom = useRef<HTMLDivElement>(null);
  const myChart = useRef<echarts.ECharts>();
  const percent = data?.percent;
  const hasPercent = data?.available && typeof percent === 'number';
  const displayPercent = hasPercent
    ? variant === 'card'
      ? Math.round(percent).toString()
      : percent.toFixed(1)
    : '--';
  const isWarning = hasPercent && percent >= 85;
  const usedLabel = data?.usedBytes !== undefined ? formatBytes(data.usedBytes) : '--';
  const limitLabel =
    data?.limitBytes !== undefined ? formatBytes(data.limitBytes) : storageLimit || '--';
  const storageUsageText = `${usedLabel} / ${limitLabel}`;
  const lineColor = isWarning ? '#F79009' : variant === 'card' ? '#60A5FA' : '#49AEFF';
  const remaining = hasPercent ? Math.max(0, 100 - percent) : 100;
  const sampleText = !data?.available
    ? t('storage_monitor_unavailable')
    : data.source === 'retained' && data.lastCollectAt
      ? `${t('storage_last_sample')} ${dayjs(data.lastCollectAt * 1000).format('MM-DD HH:mm')}`
      : data.source === 'retained'
        ? t('storage_retained_sample')
        : data.source === 'unavailable'
          ? t('storage_monitor_unavailable')
          : t('storage_live_sample');

  const option = useMemo(
    () => ({
      tooltip: {
        show: false
      },
      series: [
        {
          type: 'pie',
          radius: ['70%', '86%'],
          center: ['50%', '50%'],
          clockwise: false,
          avoidLabelOverlap: true,
          silent: true,
          label: {
            show: false
          },
          emphasis: {
            disabled: true
          },
          data: [
            {
              value: hasPercent ? percent : 0,
              itemStyle: {
                color: lineColor,
                borderRadius: 4
              }
            },
            {
              value: remaining,
              itemStyle: {
                color: '#F4F4F5'
              }
            }
          ]
        }
      ]
    }),
    [hasPercent, lineColor, percent, remaining]
  );

  useEffect(() => {
    if (!Dom.current || myChart.current) return;
    myChart.current = echarts.init(Dom.current);

    return () => {
      myChart.current?.dispose();
      myChart.current = undefined;
    };
  }, []);

  useEffect(() => {
    if (!myChart.current) return;
    myChart.current.setOption(option);
  }, [option]);

  if (variant === 'card') {
    return (
      <div
        className={cn(
          'flex h-[156px] min-w-0 flex-col items-start gap-3 rounded-xl border-[0.5px] border-zinc-200 bg-white px-5 pt-5 pb-3 shadow-xs',
          className
        )}
      >
        <span className="text-sm/5 font-medium text-zinc-900">{t('volume_usage')}</span>
        <div className="flex min-h-0 flex-1 items-center justify-center self-stretch">
          <Tooltip>
            <TooltipTrigger asChild>
              <div className="relative h-[92px] w-[92px] shrink-0">
                <div ref={Dom} className="h-full w-full" />
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <span
                    className={cn(
                      'text-xl/7 font-bold tracking-normal',
                      isWarning ? 'text-amber-600' : 'text-zinc-900'
                    )}
                  >
                    {displayPercent}
                    {hasPercent && '%'}
                  </span>
                </div>
              </div>
            </TooltipTrigger>
            <TooltipContent side="top" align="center" sideOffset={8}>
              {storageUsageText}
            </TooltipContent>
          </Tooltip>
        </div>
      </div>
    );
  }

  return (
    <div className={cn('flex min-w-[220px] items-center gap-4', className)}>
      <div className="relative h-24 w-24 shrink-0">
        <div ref={Dom} className="h-full w-full" />
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span
            className={cn(
              'text-lg/6 font-semibold',
              isWarning ? 'text-amber-600' : 'text-zinc-900'
            )}
          >
            {displayPercent}
            {hasPercent && <span className="text-xs/4 font-medium">%</span>}
          </span>
          <span className="text-[11px]/4 text-zinc-500">{t('usage')}</span>
        </div>
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-sm/5 font-medium text-zinc-900">{t('rw_storage')}</span>
        <span className="text-xs/5 text-zinc-500">
          {t('used')} {usedLabel} / {limitLabel}
        </span>
        <span
          className={cn(
            'max-h-10 overflow-hidden text-xs/5',
            isWarning ? 'text-amber-600' : 'text-zinc-500'
          )}
        >
          {isWarning ? t('storage_usage_warning') : sampleText}
        </span>
      </div>
    </div>
  );
};

export default React.memo(StorageUsagePie);
