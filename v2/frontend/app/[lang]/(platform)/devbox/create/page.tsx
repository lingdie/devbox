'use client';

import { toast } from 'sonner';
import { debounce } from 'lodash';
import { useTranslations } from 'next-intl';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';

import { FieldErrors, FormProvider, useForm } from 'react-hook-form';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { useRouter } from '@/i18n';
import type { YamlItemType } from '@/types';
import { getErrText, patchYamlList } from '@/utils/tools';
import { useConfirm } from '@/hooks/useConfirm';
import { generateYamlList } from '@/utils/json2Yaml';
import { buildDevboxQuotaRequirements } from '@/utils/devboxQuota';
import {
  alignDevboxMemoryToSlideMarks,
  parseMemorySlideMarkList
} from '@/utils/devboxResourceMarks';
import { createDevbox, restartDevbox, updateDevbox } from '@/api/devbox';
import { checkCustomDomainCertificateCoverage, checkPublicDomain } from '@/api/platform';
import type { DevboxEditTypeV2, DevboxKindsType, DevboxPatchPropsType } from '@/types/devbox';
import {
  getDuplicatePublicDomainHosts,
  getPublicDomainCheckConflictOwner,
  getPublicDomainCheckErrorCode,
  getPublicDomainHost,
  getPublicDomainPrefix,
  normalizePublicDomainReservedPrefixes,
  validatePublicDomainPrefix
} from '@/utils/publicDomain';
import {
  defaultDevboxEditValueV2,
  editModeMap,
  GPU_AMOUNT_MAX,
  gpuNodeSelectorKey,
  gpuTypeAnnotationKey,
  YamlKindEnum
} from '@/constants/devbox';

import { useEnvStore } from '@/stores/env';
import { useIDEStore } from '@/stores/ide';
import { usePriceStore } from '@/stores/price';
import { useGuideStore } from '@/stores/guide';
import { useDevboxStore } from '@/stores/devbox';
import { useQuotaGuarded } from '@labring/sealos-shared-sdk';
import { useDevboxOperation } from '@/hooks/useDevboxOperation';
import ErrorModal from '@/components/ErrorModal';

import Form from './components/Form';
import Yaml from './components/Yaml';
import Header from './components/Header';
import { Loading } from '@labring/sealos-ui/loading';
import { track } from '@labring/sealos-gtm-sdk';
import { listTemplate } from '@/api/template';
import { z } from 'zod';

const omitMergeBaseImageTopLayer = (formData: DevboxEditTypeV2): DevboxEditTypeV2 => {
  const editableFormData = { ...formData };
  delete editableFormData.mergeBaseImageTopLayer;

  return editableFormData;
};

const normalizeConfigMaps = (configMaps: DevboxEditTypeV2['configMaps'] = []) =>
  JSON.stringify(
    configMaps
      .map((item) => ({
        id: item.id || '',
        path: item.path,
        content: item.content
      }))
      .sort((a, b) => `${a.id}:${a.path}`.localeCompare(`${b.id}:${b.path}`))
  );

const isPlainObject = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const mergeJsonMergePatch = (target: Record<string, any>, source: Record<string, any>) => {
  Object.entries(source).forEach(([key, value]) => {
    if (isPlainObject(value) && isPlainObject(target[key])) {
      mergeJsonMergePatch(target[key], value);
      return;
    }

    target[key] = value;
  });

  return target;
};

const DevboxCreatePage = () => {
  const router = useRouter();
  const t = useTranslations();
  const searchParams = useSearchParams();
  const { executeOperation, errorModalState, closeErrorModal } = useDevboxOperation();

  const { env } = useEnvStore();
  const { addDevboxIDE } = useIDEStore();
  const { setDevboxDetail, setStartedTemplate, startedTemplate } = useDevboxStore();
  const { sourcePrice, setSourcePrice } = usePriceStore();

  const crOldYamls = useRef<DevboxKindsType[]>([]);
  const formOldYamls = useRef<YamlItemType[]>([]);
  const oldDevboxEditData = useRef<DevboxEditTypeV2>();

  const [isLoading, setIsLoading] = useState(false);
  const [yamlList, setYamlList] = useState<YamlItemType[]>([]);

  const tabType = searchParams.get('type') || 'form';
  const devboxName = searchParams.get('name') || '';

  // NOTE: need to explain why this is needed
  // fix a bug: searchParams will disappear when go into this page
  const [captureFrom, setCaptureFrom] = useState('');
  const [captureScrollTo, setCaptureScrollTo] = useState('');
  const [captureDevboxName, setCaptureDevboxName] = useState('');
  const memorySlideMarkList = useMemo(
    () => parseMemorySlideMarkList(env.memorySlideMarkList),
    [env.memorySlideMarkList]
  );
  const createDefaultFormData = useMemo(
    () => alignDevboxMemoryToSlideMarks(defaultDevboxEditValueV2, memorySlideMarkList),
    [memorySlideMarkList]
  );
  const formHook = useForm<DevboxEditTypeV2>({
    defaultValues: createDefaultFormData
  });

  useEffect(() => {
    const name = searchParams.get('name');
    const from = searchParams.get('from');
    const scrollTo = searchParams.get('scrollTo');
    if (name) {
      if (name !== captureDevboxName) {
        setCaptureDevboxName(name);
        if (from) {
          setCaptureFrom(from);
        }
        if (scrollTo) {
          setCaptureScrollTo(scrollTo);
        }
      }
      return;
    }

    if (from === 'template') {
      const savedFormData = localStorage.getItem('devbox_create_form_data');
      if (savedFormData) {
        try {
          const formData = JSON.parse(savedFormData);
          formHook.reset(
            alignDevboxMemoryToSlideMarks(
              {
                ...createDefaultFormData,
                ...formData
              },
              memorySlideMarkList
            )
          );
          localStorage.removeItem('devbox_create_form_data');
        } catch (error) {
          console.error('Failed to parse saved form data:', error);
        }
      }
    }
  }, [captureDevboxName, createDefaultFormData, memorySlideMarkList, searchParams, formHook]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const isEdit = useMemo(() => !!devboxName, []);
  const maxGpuAmount = GPU_AMOUNT_MAX;

  const { title, applyBtnText, applyMessage, applySuccess, applyError } = editModeMap(isEdit);

  const { openConfirm, ConfirmChild } = useConfirm({
    content: applyMessage
  });
  const { openConfirm: openConfigMapRestartConfirm, ConfirmChild: ConfigMapRestartConfirmChild } =
    useConfirm({
      content: 'confirm_update_configmap_restart_devbox',
      confirmText: 'confirm_update_and_restart'
    });

  const templateRepositoryUid = formHook.watch('templateRepositoryUid');
  const isValidTemplateRepositoryUid = z.string().uuid().safeParse(templateRepositoryUid).success;

  const templateListQuery = useQuery(
    ['templateList', templateRepositoryUid],
    () => listTemplate(templateRepositoryUid),
    {
      enabled: isValidTemplateRepositoryUid
    }
  );
  const templateList = useMemo(
    () => templateListQuery.data?.templateList || [],
    [templateListQuery.data?.templateList]
  );

  const generateDefaultYamlList = () => generateYamlList(formHook.getValues(), env);

  // update yamlList every time yamlList change
  const debouncedUpdateYaml = useMemo(
    () =>
      debounce((data: DevboxEditTypeV2, env) => {
        try {
          const yamlFormData = isEdit ? omitMergeBaseImageTopLayer(data) : data;
          const newYamlList = generateYamlList(yamlFormData, env);
          setYamlList(newYamlList);
        } catch (error) {
          console.error('Failed to generate yaml:', error);
        }
      }, 300),
    [isEdit]
  );

  const countGpuInventory = useCallback(
    (type?: string, product?: string) => {
      if (!type) return 0;
      const gpuItems =
        sourcePrice?.gpu?.filter((item) =>
          env.gpuSchedulerMode === 'native'
            ? item.annotationType === type && item.product === product
            : item.annotationType === type
        ) || [];
      const available = gpuItems.reduce((sum, item) => sum + (item.available || 0), 0);
      const total = gpuItems.reduce((sum, item) => sum + (item.count || 0), 0);

      if (!isEdit) {
        return available;
      }

      const originalGpu = oldDevboxEditData.current?.gpu;
      if (
        !originalGpu ||
        originalGpu.type !== type ||
        (env.gpuSchedulerMode === 'native' && originalGpu.product !== product)
      ) {
        return available;
      }

      return Math.min(available + (originalGpu.amount || 0), total);
    },
    [env.gpuSchedulerMode, isEdit, sourcePrice?.gpu]
  );

  useEffect(() => {
    const subscription = formHook.watch((value) => {
      if (value) {
        debouncedUpdateYaml(value as DevboxEditTypeV2, env);
      }
    });
    return () => {
      subscription.unsubscribe();
      debouncedUpdateYaml.cancel();
    };
  }, [debouncedUpdateYaml, env, formHook]);

  const currentMemory = formHook.watch('memory');

  useEffect(() => {
    if (isEdit) return;

    const currentFormData = formHook.getValues();
    const alignedFormData = alignDevboxMemoryToSlideMarks(currentFormData, memorySlideMarkList);

    if (alignedFormData === currentFormData) return;

    formHook.setValue('memory', alignedFormData.memory);
    if (alignedFormData.sharedMemory !== currentFormData.sharedMemory) {
      formHook.setValue('sharedMemory', alignedFormData.sharedMemory);
    }
    setYamlList(generateYamlList(alignedFormData, env));
  }, [currentMemory, env, formHook, isEdit, memorySlideMarkList]);

  const { refetch: refetchPrice } = useQuery(['init-price'], setSourcePrice, {
    enabled: !!sourcePrice?.gpu,
    refetchInterval: 6000
  });

  useQuery(
    ['initDevboxCreateData'],
    () => {
      if (!devboxName) {
        setYamlList(generateDefaultYamlList());
        return null;
      }
      setIsLoading(true);
      return setDevboxDetail(devboxName, env.sealosDomain);
    },
    {
      onSuccess(res) {
        if (!res) {
          return;
        }
        oldDevboxEditData.current = res;
        const editableDevboxData = omitMergeBaseImageTopLayer(res);
        formOldYamls.current = generateYamlList(editableDevboxData, env);
        crOldYamls.current = generateYamlList(editableDevboxData, env) as DevboxKindsType[];
        formHook.reset(res);
      },
      onError(err) {
        toast.error(String(err));
      },
      onSettled() {
        setIsLoading(false);
      }
    }
  );
  const { guideConfigDevbox } = useGuideStore();

  const hasConfigMapsChanged = useCallback(
    (formData: DevboxEditTypeV2) => {
      if (!isEdit || !oldDevboxEditData.current) return false;

      return (
        normalizeConfigMaps(oldDevboxEditData.current.configMaps) !==
        normalizeConfigMaps(formData.configMaps)
      );
    },
    [isEdit]
  );

  const buildGpuSchedulerCleanupPatchValue = useCallback(
    (formData: DevboxEditTypeV2): Record<string, any> | undefined => {
      const hasCurrentGpu = !!formData.gpu?.type;
      const hadGpu = !!oldDevboxEditData.current?.gpu;

      if (!hasCurrentGpu && !hadGpu) {
        return undefined;
      }

      const spec: Record<string, any> = {};
      if (hasCurrentGpu && env.gpuSchedulerMode === 'native') {
        spec.nodeSelector = {
          [gpuNodeSelectorKey]: formData.gpu?.product
        };
      } else if (!hasCurrentGpu || env.gpuSchedulerMode === 'hami') {
        spec.nodeSelector = {
          [gpuNodeSelectorKey]: null
        };
      }

      if (hasCurrentGpu && env.gpuSchedulerMode === 'hami') {
        spec.config = {
          annotations: {
            [gpuTypeAnnotationKey]: formData.gpu?.type
          }
        };
      } else if (!hasCurrentGpu || env.gpuSchedulerMode === 'native') {
        spec.config = {
          annotations: {
            [gpuTypeAnnotationKey]: null
          }
        };
      }

      return Object.keys(spec).length > 0
        ? {
            metadata: {
              name: formData.name
            },
            spec
          }
        : undefined;
    },
    [env.gpuSchedulerMode]
  );

  const validatePublicDomainPrefixes = useCallback(
    async (formData: DevboxEditTypeV2) => {
      if (env.customPublicDomainPrefixEnabled !== 'true') return true;

      const reservedPrefixes = normalizePublicDomainReservedPrefixes(
        env.publicDomainReservedPrefixes
      );
      const duplicates = getDuplicatePublicDomainHosts(formData.networks, env.ingressDomain);

      if (duplicates.length > 0) {
        toast.error(t('public_domain_prefix_duplicated'), {
          description: duplicates[0].host
        });
        return false;
      }

      for (const network of formData.networks) {
        if (!network.openPublicDomain || network.customDomain) continue;

        const prefix = getPublicDomainPrefix(network, env.ingressDomain);
        const domain = env.ingressDomain;
        const result = validatePublicDomainPrefix(prefix, reservedPrefixes);

        if (!result.valid) {
          toast.error(t('public_domain_prefix_invalid'));
          return false;
        }

        try {
          await checkPublicDomain({
            prefix: result.value,
            domain,
            devboxName: formData.name,
            networkName: network.networkName
          });
        } catch (error) {
          const errorCode = getPublicDomainCheckErrorCode(error);
          const host = getPublicDomainHost(
            {
              ...network,
              publicDomain: result.value,
              domain
            },
            env.ingressDomain
          );

          if (errorCode === 'PUBLIC_DOMAIN_CONFLICT') {
            const conflictOwner = getPublicDomainCheckConflictOwner(error);
            toast.error(
              conflictOwner?.displayType && conflictOwner?.displayName
                ? t('public_domain_prefix_conflict_owner', {
                    type: conflictOwner.displayType,
                    name: conflictOwner.displayName
                  })
                : t('public_domain_prefix_conflict'),
              {
                description: host
              }
            );
            return false;
          }

          if (errorCode === 'RESERVED_PUBLIC_DOMAIN') {
            toast.error(t('public_domain_prefix_reserved', { prefix: result.value }));
            return false;
          }

          if (errorCode === 'INVALID_PUBLIC_DOMAIN') {
            toast.error(t('public_domain_prefix_invalid'));
            return false;
          }

          toast.error(t('public_domain_prefix_check_failed'));
          return false;
        }
      }

      return true;
    },
    [
      env.customPublicDomainPrefixEnabled,
      env.ingressDomain,
      env.publicDomainReservedPrefixes,
      t
    ]
  );

  const validateCertificateCustomDomains = useCallback(
    async (formData: DevboxEditTypeV2) => {
      if (env.customDomainMode !== 'certificate') return true;

      const customDomains = formData.networks
        .filter((network) => network.openPublicDomain && network.customDomain)
        .map((network) => network.customDomain!)
        .filter(Boolean);

      for (const customDomain of customDomains) {
        try {
          const coverage = await checkCustomDomainCertificateCoverage({ customDomain });
          if (coverage.status !== 'covered') {
            toast.error(t('custom_domain_certificate_check_failed'), {
              description: t('custom_domain_certificate_not_configured', {
                customDomain: coverage.customDomain
              })
            });
            return false;
          }
        } catch (error) {
          toast.error(t('custom_domain_certificate_check_failed'), {
            description: getErrText(error, '')
          });
          return false;
        }
      }

      return true;
    },
    [env.customDomainMode, t]
  );

  const submitSuccess = async (formData: DevboxEditTypeV2) => {
    if (!guideConfigDevbox) {
      return router.push('/devbox/detail/devbox-mock');
    }

    if (!(await validatePublicDomainPrefixes(formData))) {
      return;
    }

    if (!(await validateCertificateCustomDomains(formData))) {
      return;
    }

    // gpu inventory check
    if (formData.gpu?.type) {
      if (env.gpuSchedulerMode === 'native' && !formData.gpu.product) {
        return toast.warning(t('submit_form_error'));
      }

      if (formData.gpu.amount > maxGpuAmount) {
        return toast.warning(t('Gpu amount over max Tip', { max: maxGpuAmount }));
      }

      const inventory = countGpuInventory(formData.gpu.type, formData.gpu.product);
      if (formData.gpu?.amount > inventory) {
        return toast.warning(
          t('Gpu under inventory Tip', {
            gputype: formData.gpu.type
          })
        );
      }
    }

    // update
    const shouldRestartAfterUpdate = isEdit && hasConfigMapsChanged(formData);

    if (isEdit) {
      const yamlList = generateYamlList(omitMergeBaseImageTopLayer(formData), env);
      setYamlList(yamlList);
      const parsedNewYamlList = yamlList.map((item) => item.value);
      const parsedOldYamlList = formOldYamls.current.map((item) => item.value);
      const areYamlListsEqual =
        new Set(parsedNewYamlList).size === new Set(parsedOldYamlList).size &&
        [...new Set(parsedNewYamlList)].every((item) => new Set(parsedOldYamlList).has(item));
      if (!parsedNewYamlList) {
        return toast.warning(t('submit_form_error'));
      }
      const cleanupPatchValue = buildGpuSchedulerCleanupPatchValue(formData);
      if (areYamlListsEqual && !cleanupPatchValue) {
        return toast.info(t('No changes detected'));
      }
      const patch = patchYamlList({
        parsedOldYamlList: parsedOldYamlList,
        parsedNewYamlList: parsedNewYamlList,
        originalYamlList: crOldYamls.current
      });
      if (cleanupPatchValue) {
        const devboxPatch = patch.find(
          (item): item is Extract<DevboxPatchPropsType[number], { type: 'patch' }> =>
            item.type === 'patch' && item.kind === YamlKindEnum.Devbox
        );

        if (devboxPatch) {
          mergeJsonMergePatch(devboxPatch.value, cleanupPatchValue);
        } else {
          patch.push({
            type: 'patch',
            kind: YamlKindEnum.Devbox,
            value: cleanupPatchValue
          });
        }
      }
      await executeOperation(
        async () => {
          await updateDevbox({
            patch,
            devboxName: formData.name
          });
          if (shouldRestartAfterUpdate) {
            await restartDevbox({ devboxName: formData.name });
          }
        },
        {
          onSuccess: () => {
            track({
              event: 'deployment_update',
              module: 'devbox',
              context: 'app'
            });
            if (shouldRestartAfterUpdate) {
              track({
                event: 'deployment_restart',
                module: 'devbox',
                context: 'app'
              });
            }
            addDevboxIDE('vscode', formData.name);
            if (sourcePrice?.gpu) {
              refetchPrice();
            }
            setStartedTemplate(undefined);
            router.push(`/devbox/detail/${formData.name}`);
          },
          successMessage: t(shouldRestartAfterUpdate ? 'update_and_restart_success' : applySuccess)
        }
      );
    } else {
      await executeOperation(() => createDevbox(formData), {
        onSuccess: () => {
          track({
            event: 'deployment_create',
            module: 'devbox',
            context: 'app',
            config: {
              template_name: startedTemplate?.name || '',
              template_version: templateList.find((t) => t.uid === formData.templateUid)?.name || ''
            },
            resources: {
              cpu_cores: formData.cpu,
              ram_mb: formData.memory
            }
          });
          addDevboxIDE('vscode', formData.name);
          if (sourcePrice?.gpu) {
            refetchPrice();
          }
          setStartedTemplate(undefined);
          router.push(`/devbox/detail/${formData.name}`);
        },
        successMessage: t(applySuccess)
      });
    }
  };

  const submitError = useCallback(
    (errors: FieldErrors<DevboxEditTypeV2>) => {
      // deep search message
      const deepSearch = (obj: any): string => {
        if (!obj || typeof obj !== 'object') {
          return t('submit_form_error');
        }
        if (!!obj.message) {
          return obj.message;
        }
        return deepSearch(Object.values(obj)[0]);
      };
      toast.error(deepSearch(errors));
    },
    [t]
  );

  const formData = formHook.watch();
  const quotaRequirements = useMemo(
    () =>
      buildDevboxQuotaRequirements({
        formData,
        oldDevboxData: oldDevboxEditData.current,
        isEdit,
        includeTraffic: !isEdit
      }),
    [formData, isEdit]
  );

  const handleApply = useQuotaGuarded(
    {
      requirements: quotaRequirements,
      immediate: false,
      allowContinue: false
    },
    () => {
      formHook.handleSubmit(
        (data) =>
          (hasConfigMapsChanged(data) ? openConfigMapRestartConfirm : openConfirm)(() =>
            submitSuccess(data)
          )(),
        submitError
      )();
    }
  );

  if (isLoading) return <Loading />;

  return (
    <>
      <FormProvider {...formHook}>
        <div className="flex h-[calc(100vh-28px)] min-w-[1024px] flex-col items-center">
          <Header
            yamlList={yamlList}
            title={title}
            applyBtnText={applyBtnText}
            name={captureDevboxName}
            from={captureFrom as 'list' | 'detail'}
            applyCb={handleApply}
          />
          <div className="w-full px-5 pt-10 pb-[7.5rem] md:px-10 lg:px-20">
            {tabType === 'form' ? (
              <Form
                isEdit={isEdit}
                oldDevboxData={oldDevboxEditData.current ?? null}
                countGpuInventory={countGpuInventory}
              />
            ) : (
              <Yaml yamlList={yamlList} />
            )}
          </div>
        </div>
      </FormProvider>
      <ConfirmChild />
      <ConfigMapRestartConfirmChild />
      <ErrorModal
        isOpen={errorModalState.isOpen}
        onClose={closeErrorModal}
        errorCode={errorModalState.errorCode}
        errorMessage={errorModalState.errorMessage}
      />
    </>
  );
};

export default DevboxCreatePage;
