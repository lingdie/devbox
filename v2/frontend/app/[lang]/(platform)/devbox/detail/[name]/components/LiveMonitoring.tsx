import { useTranslations } from 'next-intl';

import { useDevboxStore } from '@/stores/devbox';
import MonitorChart from '@/components/MonitorChart';
import { EMPTY_MONITOR_DATA } from '@/constants/monitor';
import StorageUsagePie from './StorageUsagePie';
import type { MonitorDataResult } from '@/types/monitor';

type MonitorMetricCardProps = {
  title: string;
  value: string;
  type: 'blue' | 'green';
  data?: MonitorDataResult;
};

const MonitorMetricCard = ({ title, value, type, data }: MonitorMetricCardProps) => (
  <div className="flex h-[156px] min-w-0 flex-col gap-3 rounded-xl border-[0.5px] border-zinc-200 bg-white p-5 shadow-xs">
    <span className="text-sm/5 font-medium text-zinc-900">
      {title}: {value}%
    </span>
    <div className="min-h-0 flex-1">
      <MonitorChart
        type={type}
        data={data || EMPTY_MONITOR_DATA}
        isShowText={false}
        className="w-full"
      />
    </div>
  </div>
);

const LiveMonitoring = () => {
  const t = useTranslations();

  const { devboxDetail } = useDevboxStore();
  const cpuValue = devboxDetail?.usedCpu?.yData[devboxDetail?.usedCpu?.yData?.length - 1] || '0';
  const memoryValue =
    devboxDetail?.usedMemory?.yData[devboxDetail?.usedMemory?.yData?.length - 1] || '0';

  return (
    <div className="grid h-[156px] w-full grid-cols-3 gap-2">
      <MonitorMetricCard
        title={t('cpu')}
        value={cpuValue}
        type="blue"
        data={devboxDetail?.usedCpu}
      />
      <MonitorMetricCard
        title={t('memory')}
        value={memoryValue}
        type="green"
        data={devboxDetail?.usedMemory}
      />
      <StorageUsagePie
        data={devboxDetail?.rwStorage}
        storageLimit={devboxDetail?.storageLimit}
        variant="card"
      />
    </div>
  );
};

export default LiveMonitoring;
