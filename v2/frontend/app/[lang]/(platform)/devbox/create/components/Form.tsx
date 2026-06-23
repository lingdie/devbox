'use client';

import { useEffect, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { useFormContext } from 'react-hook-form';
import { useSearchParams } from 'next/navigation';

import { useRouter } from '@/i18n';
import { obj2Query } from '@/utils/tools';
import { buildDevboxQuotaRequirements } from '@/utils/devboxQuota';
import type { DevboxEditTypeV2 } from '@/types/devbox';

import Gpu from './Gpu';
import Cpu from './Cpu';
import Memory from './Memory';
import Storage from './Storage';
import Network from './Network';
import Runtime from './Runtime';
import PriceBox from './PriceBox';
import QuotaBox from './QuotaBox';
import DevboxName from './DevboxName';
import AdvancedConfig from './AdvancedConfig';

import { Tabs, TabsList, TabsTrigger } from '@labring/sealos-ui/tabs';
import { useUserQuota, resourcePropertyMap } from '@labring/sealos-shared-sdk';
import { sealosApp } from '@labring/sealos-desktop-sdk/app';
import { useEnvStore } from '@/stores/env';

interface FormProps {
  isEdit: boolean;
  oldDevboxData: DevboxEditTypeV2 | null;
  countGpuInventory: (type: string, product?: string) => number;
}

const Form = ({ isEdit, countGpuInventory, oldDevboxData }: FormProps) => {
  const router = useRouter();
  const searchParams = useSearchParams();
  const t = useTranslations();
  const { watch } = useFormContext<DevboxEditTypeV2>();
  const { env } = useEnvStore();

  const formValues = watch();
  const pvcStorageGi = (formValues.volumes || []).reduce((total, volume) => {
    const size = Number(volume?.size);
    return total + (Number.isFinite(size) ? size : 0);
  }, 0);
  const showEnvAndConfigmap = env.enableAdvancedEnvAndConfigmap === 'true';
  const showNfs = env.enableAdvancedNfs === 'true';
  const showSharedMemory = env.enableAdvancedSharedMemory === 'true';
  const showAdvancedConfig = showEnvAndConfigmap || showNfs || showSharedMemory;
  const requirements = useMemo(
    () =>
      buildDevboxQuotaRequirements({
        formData: formValues,
        oldDevboxData,
        isEdit
      }),
    [formValues, isEdit, oldDevboxData]
  );

  const { exceededQuotas } = useUserQuota({ requirements });

  useEffect(() => {
    const scrollTo = searchParams.get('scrollTo');
    if (scrollTo) {
      setTimeout(() => {
        const el = document.getElementById(scrollTo);
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }, 500);
    }
  }, [searchParams]);

  const handleTabChange = (value: string) => {
    if (value === 'yaml') {
      router.replace(
        `/devbox/create?${obj2Query({
          type: 'yaml'
        })}`
      );
    }
  };

  const handleOpenCostcenter = () => {
    sealosApp.runEvents('openDesktopApp', {
      appKey: 'system-costcenter',
      pathname: '/',
      query: {
        mode: 'upgrade'
      },
      messageData: {
        type: 'InternalAppCall',
        mode: 'upgrade'
      }
    });
  };

  return (
    <div className="flex justify-center gap-6">
      {/* left grid */}
      <div className="flex min-w-[16.25rem] flex-col gap-4 text-sm">
        <Tabs defaultValue="form" onValueChange={handleTabChange}>
          <TabsList className="h-11 w-full">
            <TabsTrigger value="form">{t('config_form')}</TabsTrigger>
            <TabsTrigger value="yaml">{t('yaml_file')}</TabsTrigger>
          </TabsList>
        </Tabs>
        <PriceBox
          components={[
            {
              cpu: watch('cpu'),
              memory: watch('memory'),
              pvcStorage: pvcStorageGi,
              gpu: formValues.gpu
            }
          ]}
        />
        <QuotaBox />
      </div>

      {/* right grid */}
      <div id="form-container" className="relative flex flex-col gap-4">
        <Runtime isEdit={isEdit} />
        {/* Devbox Name */}
        <DevboxName isEdit={isEdit} />
        {/* Usage */}
        <div className="flex flex-col rounded-2xl border border-zinc-200 bg-white p-8">
          <span className="text-lg/7 font-medium">{t('usage')}</span>

          <div className="mt-6">
            <Gpu countGpuInventory={countGpuInventory} />
            {exceededQuotas.some(({ type }) => type === 'gpu') && (
              <>
                <div className="mt-2 text-sm text-red-600">
                  {t('gpu_exceeds_quota', {
                    requested: watch('gpu.amount') || 0,
                    limit: exceededQuotas.find(({ type }) => type === 'gpu')?.limit ?? 0,
                    used: exceededQuotas.find(({ type }) => type === 'gpu')?.used ?? 0
                  })}
                </div>
                {/* [TODO] Let's wait for the Client SDK upgrade */}
                {/* <div className="text-sm text-red-600">
                  {t('please_upgrade_plan.0')}
                  <a
                    className="cursor-pointer font-semibold text-blue-600 underline"
                    onClick={handleOpenCostcenter}
                  >
                    {t('please_upgrade_plan.1')}
                  </a>
                  {t('please_upgrade_plan.2')}
                </div> */}
              </>
            )}
          </div>

          <div className="mt-10">
            <Cpu />
            {exceededQuotas.some(({ type }) => type === 'cpu') && (
              <>
                <div className="text-sm text-red-600">
                  {t('cpu_exceeds_quota', {
                    requested: watch('cpu') / resourcePropertyMap.cpu.scale,
                    limit:
                      (exceededQuotas.find(({ type }) => type === 'cpu')?.limit ?? 0) /
                      resourcePropertyMap.cpu.scale,
                    used:
                      (exceededQuotas.find(({ type }) => type === 'cpu')?.used ?? 0) /
                      resourcePropertyMap.cpu.scale
                  })}
                </div>
                {/* [TODO] Let's wait for the Client SDK upgrade */}
                {/* <div className="text-sm text-red-600">
                  {t('please_upgrade_plan.0')}
                  <a
                    className="cursor-pointer font-semibold text-blue-600 underline"
                    onClick={handleOpenCostcenter}
                  >
                    {t('please_upgrade_plan.1')}
                  </a>
                  {t('please_upgrade_plan.2')}
                </div> */}
              </>
            )}
          </div>

          <div className="mt-10">
            <Memory />
            {exceededQuotas.some(({ type }) => type === 'memory') && (
              <>
                <div className="text-sm text-red-600">
                  {t('memory_exceeds_quota', {
                    requested: watch('memory') / resourcePropertyMap.memory.scale,
                    limit:
                      (exceededQuotas.find(({ type }) => type === 'memory')?.limit ?? 0) /
                      resourcePropertyMap.memory.scale,
                    used:
                      (exceededQuotas.find(({ type }) => type === 'memory')?.used ?? 0) /
                      resourcePropertyMap.memory.scale
                  })}
                </div>

                {/* [TODO] Let's wait for the Client SDK upgrade */}
                {/* <div className="text-sm text-red-600">
                  {t('please_upgrade_plan.0')}
                  <a
                    className="cursor-pointer font-semibold text-blue-600 underline"
                    onClick={handleOpenCostcenter}
                  >
                    {t('please_upgrade_plan.1')}
                  </a>
                  {t('please_upgrade_plan.2')}
                </div> */}
              </>
            )}
          </div>

          <div className="mt-10">
            <Storage />
          </div>
        </div>

        {/* Network */}
        <div id="network">
          <Network isEdit={isEdit} />
        </div>

        {/* Advanced Configurations */}
        {showAdvancedConfig && (
          <AdvancedConfig
            isEdit={isEdit}
            originalVolumes={oldDevboxData?.volumes}
            showEnvAndConfigmap={showEnvAndConfigmap}
            showNfs={showNfs}
            showSharedMemory={showSharedMemory}
          />
        )}
      </div>
    </div>
  );
};

export default Form;
