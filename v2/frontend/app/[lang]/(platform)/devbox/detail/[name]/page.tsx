'use client';

import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';

import Basic from './components/Basic';
import Header from './components/Header';
import Monitor from './components/Monitor';
import Network from './components/Network';
import Sidebar from './components/Sidebar';
import Release from './components/Release';
import IDEButton from '@/components/IDEButton';
import { TabValue } from './components/Sidebar';
import { Loading } from '@labring/sealos-ui/loading';
import { Button } from '@labring/sealos-ui/button';
import LiveMonitoring from './components/LiveMonitoring';
import AdvancedConfig from './components/AdvancedConfig';

import { useEnvStore } from '@/stores/env';
import { useGuideStore } from '@/stores/guide';
import { useDevboxStore } from '@/stores/devbox';
import { DevboxStatusEnum } from '@/constants/devbox';
import { normalizeAppBrandName } from '@/utils/brand';

const DevboxDetailPage = ({ params }: { params: { name: string } }) => {
  const devboxName = params.name;
  const searchParams = useSearchParams();
  const [currentTab, setCurrentTab] = useState<TabValue>('overview');

  const { env } = useEnvStore();
  const appBrandName = normalizeAppBrandName(env.appBrandName);
  const { guideIDE } = useGuideStore();
  const {
    devboxDetail,
    setDevboxDetail,
    loadDetailMonitorData,
    loadRWStorageData,
    intervalLoadPods
  } = useDevboxStore();
  const isRunning = devboxDetail?.status.value === DevboxStatusEnum.Running;
  const shouldPollDetailStatus = !devboxDetail?.isPause || !!devboxDetail?.isCommitting;
  const shouldRefreshStorage =
    devboxDetail?.status.value === DevboxStatusEnum.Running ||
    devboxDetail?.status.value === DevboxStatusEnum.Pending;

  const [initialized, setInitialized] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);

  const { refetch } = useQuery(
    ['initDevboxDetail'],
    () => setDevboxDetail(devboxName, env.sealosDomain, !guideIDE),
    {
      onSuccess() {
        setInitError(null);
      },
      onError(error: any) {
        setInitError(error?.message || `Failed to load ${appBrandName} detail`);
      },
      onSettled() {
        setInitialized(true);
      }
    }
  );

  useQuery(
    ['devbox-detail-pod'],
    () => {
      if (!shouldPollDetailStatus) return null;
      return intervalLoadPods(devboxName, true);
    },
    {
      enabled: shouldPollDetailStatus,
      refetchOnMount: true,
      refetchInterval: shouldPollDetailStatus ? 3000 : false
    }
  );

  useQuery(
    ['loadDetailMonitorData', devboxName, devboxDetail?.status.value],
    () => {
      if (!isRunning) return null;
      return loadDetailMonitorData(devboxName);
    },
    {
      enabled: initialized && !!devboxDetail && isRunning,
      refetchOnMount: true,
      refetchInterval: isRunning ? 2 * 60 * 1000 : false
    }
  );

  useQuery(
    ['loadRWStorageData', devboxName, devboxDetail?.status.value],
    () => loadRWStorageData(devboxName),
    {
      enabled: initialized && !!devboxDetail,
      refetchOnMount: true,
      refetchInterval: shouldRefreshStorage ? 60 * 1000 : false
    }
  );

  useEffect(() => {
    if (!IDEButton) {
      setInitialized(true);
    }
  }, []);

  useEffect(() => {
    const tab = searchParams.get('tab') as TabValue;
    const showAdvancedConfig =
      env.enableAdvancedEnvAndConfigmap === 'true' ||
      env.enableAdvancedNfs === 'true' ||
      env.enableAdvancedSharedMemory === 'true';
    if (
      tab &&
      (tab === 'overview' ||
        tab === 'monitor' ||
        tab === 'logs' ||
        (tab === 'advancedConfig' && showAdvancedConfig))
    ) {
      setCurrentTab(tab);
    }
  }, [
    searchParams,
    env.enableAdvancedEnvAndConfigmap,
    env.enableAdvancedNfs,
    env.enableAdvancedSharedMemory
  ]);

  if (!initialized) return <Loading />;

  if (initError || !devboxDetail) {
    return (
      <div className="flex h-[calc(100vh-28px)] w-full items-center justify-center px-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <p className="text-sm text-zinc-600">
            {initError || `Failed to load ${appBrandName} detail`}
          </p>
          <Button
            variant="outline"
            onClick={() => {
              setInitialized(false);
              refetch();
            }}
          >
            Retry
          </Button>
        </div>
      </div>
    );
  }

  const showEnvAndConfigmap = env.enableAdvancedEnvAndConfigmap === 'true';
  const showNfs = env.enableAdvancedNfs === 'true';
  const showSharedMemory = env.enableAdvancedSharedMemory === 'true';
  const showAdvancedConfig = showEnvAndConfigmap || showNfs || showSharedMemory;

  const renderContent = () => {
    switch (currentTab) {
      case 'overview':
        return (
          <div className="flex h-full min-h-0 w-full flex-col gap-2 overflow-y-auto pr-1">
            <div className="flex h-[60%] min-h-fit w-full gap-2">
              <Basic />
              <div className="flex w-full flex-col gap-2">
                <LiveMonitoring />
                <Network />
              </div>
            </div>
            <Release />
          </div>
        );
      case 'monitor':
        return <Monitor />;
      case 'advancedConfig':
        return showAdvancedConfig ? (
          <AdvancedConfig
            showEnvAndConfigmap={showEnvAndConfigmap}
            showNfs={showNfs}
            showSharedMemory={showSharedMemory}
          />
        ) : null;
      // case 'logs':
      //   return <Logs />;
      default:
        return null;
    }
  };

  return (
    <div className="flex h-[calc(100vh-28px)] min-w-[1200px] flex-col overflow-hidden px-6">
      <Header refetchDevboxDetail={refetch} />
      <div className="flex min-h-0 flex-1 gap-2 overflow-hidden pb-2">
        <Sidebar currentTab={currentTab} onTabChange={setCurrentTab} />
        {/* right side */}
        <div className="min-h-0 flex-1 overflow-hidden">{renderContent()}</div>
      </div>
    </div>
  );
};

export default DevboxDetailPage;
