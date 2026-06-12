import dayjs from 'dayjs';
import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useParams } from 'next/navigation';
import { toast } from 'sonner';

import { useDevboxStore } from '@/stores/devbox';
import { useDateTimeStore } from '@/stores/date';
import { parseTimeRange } from '@/utils/timeRange';
import { DevboxStatusEnum } from '@/constants/devbox';

import DatePicker from '@/components/DatePicker';
import MonitorChart from '@/components/MonitorChart';
import { RefreshButton } from '@/components/RefreshButton';
import { EMPTY_MONITOR_DATA } from '@/constants/monitor';
import { formatBytes } from '@/utils/format';

const Monitor = () => {
  const params = useParams();
  const t = useTranslations();
  const { startDateTime, endDateTime, setStartDateTime, setEndDateTime } = useDateTimeStore();
  const { devboxDetail, loadDetailMonitorData, loadRWStorageData } = useDevboxStore();
  const [isTimeInitialized, setIsTimeInitialized] = useState(false);
  const isRunning = devboxDetail?.status.value === DevboxStatusEnum.Running;

  useEffect(() => {
    const allTimeStartDate = new Date('1970-01-01T00:00:00Z');
    const isAllTime = startDateTime.getTime() === allTimeStartDate.getTime();

    if (isAllTime) {
      const { startTime, endTime } = parseTimeRange('7d');
      setStartDateTime(startTime);
      setEndDateTime(endTime);
    }
    setIsTimeInitialized(true);

    return () => {
      setStartDateTime(allTimeStartDate);
      setEndDateTime(new Date());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refreshMonitorData = useCallback(async (showRunningWarning = false) => {
    if (!params?.name) return;
    const devboxName = params.name as string;
    const start = startDateTime.getTime();
    const end = endDateTime.getTime();

    if (isRunning) {
      await Promise.all([
        loadDetailMonitorData(devboxName, start, end),
        loadRWStorageData(devboxName, start, end)
      ]);
      return;
    }

    await loadRWStorageData(devboxName, start, end);
    if (showRunningWarning && devboxDetail?.status.value !== DevboxStatusEnum.Pending) {
      toast.warning(t('refresh_requires_running'));
    }
  }, [
    params?.name,
    isRunning,
    t,
    startDateTime,
    endDateTime,
    loadDetailMonitorData,
    loadRWStorageData,
    devboxDetail?.status.value
  ]);

  const handleRefresh = useCallback(
    () => refreshMonitorData(true),
    [refreshMonitorData]
  );

  useEffect(() => {
    if (!isTimeInitialized) return;
    refreshMonitorData(false);
  }, [isTimeInitialized, isRunning, refreshMonitorData]);

  const storagePercent =
    devboxDetail?.rwStorage?.percent !== undefined
      ? `${devboxDetail.rwStorage.percent.toFixed(1)}%`
      : '--';
  const storageCapacity =
    devboxDetail?.rwStorage?.usedBytes !== undefined || devboxDetail?.rwStorage?.limitBytes !== undefined
      ? `${formatBytes(devboxDetail.rwStorage?.usedBytes)} / ${
          devboxDetail.rwStorage?.limitBytes !== undefined
            ? formatBytes(devboxDetail.rwStorage.limitBytes)
            : devboxDetail.storageLimit || '--'
        }`
      : devboxDetail?.storageLimit || '--';
  const storageSourceText =
    !devboxDetail?.rwStorage?.available
      ? t('storage_monitor_unavailable')
      : devboxDetail.rwStorage.source === 'retained'
      ? t('storage_retained_sample')
      : devboxDetail.rwStorage.source === 'unavailable'
        ? t('storage_monitor_unavailable')
        : t('storage_live_sample');

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col items-start gap-2 overflow-y-auto pr-1">
      {/* title */}
      <div className="flex w-full items-center justify-between rounded-xl border-[0.5px] bg-white p-6 shadow-xs">
        <div className="flex items-center gap-4">
          <span className="text-lg/7 font-medium">{t('filter')}</span>
          {isTimeInitialized && (
            <DatePicker onClose={() => refreshMonitorData(false)} showAllTime={false} />
          )}
          <RefreshButton onRefresh={handleRefresh} autoRefreshEnabled={isRunning} />
        </div>
        <span className="text-sm/5 text-neutral-500">
          {t('update Time')}&ensp;
          {dayjs().format('HH:mm')}
        </span>
      </div>
      {/* CPU */}
      <div className="flex min-h-[280px] w-full justify-between self-stretch rounded-xl border-[0.5px] bg-white shadow-xs">
        <div className="flex flex-shrink-0 flex-grow-1 flex-col gap-2">
          <div className="flex w-full items-center justify-between border-b border-zinc-100 p-6 text-lg/7 font-medium text-black">
            <span>{t('cpu')}</span>
            <span>
              {devboxDetail?.usedCpu?.yData[devboxDetail?.usedCpu?.yData?.length - 1] || '0'}%
            </span>
          </div>
          <div className="h-full p-8">
            <MonitorChart
              type="blue"
              data={devboxDetail?.usedCpu || EMPTY_MONITOR_DATA}
              isShowText={false}
              splitNumber={4}
              className="w-full"
              isShowLabel
            />
          </div>
        </div>
      </div>
      {/* Memory */}
      <div className="flex min-h-[280px] w-full justify-between self-stretch rounded-xl border-[0.5px] bg-white shadow-xs">
        <div className="flex flex-shrink-0 flex-grow-1 flex-col gap-2">
          <div className="flex w-full items-center justify-between border-b border-zinc-100 p-6 text-lg/7 font-medium text-black">
            <span>{t('memory')}</span>
            <span>
              {devboxDetail?.usedMemory?.yData[devboxDetail?.usedMemory?.yData?.length - 1] || '0'}%
            </span>
          </div>
          <div className="h-full p-8">
            <MonitorChart
              type="green"
              data={devboxDetail?.usedMemory || EMPTY_MONITOR_DATA}
              isShowText={false}
              splitNumber={4}
              className="w-full"
              isShowLabel
            />
          </div>
        </div>
      </div>
      {/* RW Storage */}
      <div className="flex min-h-[280px] w-full justify-between self-stretch rounded-xl border-[0.5px] bg-white shadow-xs">
        <div className="flex flex-shrink-0 flex-grow-1 flex-col gap-2">
          <div className="flex w-full items-center justify-between gap-4 border-b border-zinc-100 p-6 text-lg/7 font-medium text-black">
            <span className="shrink-0">{t('rw_storage')}</span>
            <div className="flex min-w-0 items-center gap-3 text-right">
              <span className="min-w-0 text-sm/5 font-normal break-words text-zinc-500">
                {storageCapacity}
              </span>
              <span className="shrink-0">{storagePercent}</span>
            </div>
          </div>
          <div className="flex h-full flex-col gap-2 p-8">
            <div className="text-xs/5 text-zinc-500">{storageSourceText}</div>
            <MonitorChart
              type="amber"
              data={devboxDetail?.usedStorage || EMPTY_MONITOR_DATA}
              isShowText={false}
              splitNumber={4}
              className="w-full flex-1"
              isShowLabel
            />
          </div>
        </div>
      </div>
    </div>
  );
};

export default Monitor;
