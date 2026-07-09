import { NextRequest } from 'next/server';

import { authSession } from '@/services/backend/auth';
import { getK8s } from '@/services/backend/kubernetes';
import { jsonRes } from '@/services/backend/response';
import { defaultEnv } from '@/stores/env';
import type { Env } from '@/types/static';
import { normalizeGpuSchedulerMode } from '@/constants/devbox';
import { getAppBrandNameFromEnv } from '@/utils/brand';
import { normalizeCustomDomainMode } from '@/utils/customDomain';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const parsedNfsMaxSize = Number(process.env.NFS_MAX_SIZE);
    const nfsMaxSize =
      Number.isFinite(parsedNfsMaxSize) && parsedNfsMaxSize >= 1
        ? Math.floor(parsedNfsMaxSize)
        : defaultEnv.nfsMaxSize;

    const headerList = req.headers;

    const { namespace } = await getK8s({
      kubeconfig: await authSession(headerList)
    });

    return jsonRes<Env>({
      data: {
        appBrandName: getAppBrandNameFromEnv(),
        documentUrlZH: process.env.DOCUMENT_URL_ZH || defaultEnv.documentUrlZH,
        documentUrlEN: process.env.DOCUMENT_URL_EN || defaultEnv.documentUrlEN,
        entrypointDocUrlZH:
          process.env.ENTRYPOINT_DOC_URL_ZH || defaultEnv.entrypointDocUrlZH,
        entrypointDocUrlEN:
          process.env.ENTRYPOINT_DOC_URL_EN || defaultEnv.entrypointDocUrlEN,
        privacyUrlZH: process.env.PRIVACY_URL_ZH || defaultEnv.privacyUrlZH,
        privacyUrlEN: process.env.PRIVACY_URL_EN || defaultEnv.privacyUrlEN,
        enablePrivacyPolicy: process.env.ENABLE_PRIVACY_POLICY || defaultEnv.enablePrivacyPolicy,
        sealosDomain: process.env.SEALOS_DOMAIN || defaultEnv.sealosDomain,
        sshDomain: process.env.SSH_DOMAIN || process.env.SEALOS_DOMAIN || defaultEnv.sshDomain,
        ingressSecret: process.env.INGRESS_SECRET || defaultEnv.ingressSecret,
        customPublicDomainPrefixEnabled:
          process.env.CUSTOM_PUBLIC_DOMAIN_PREFIX_ENABLED ||
          defaultEnv.customPublicDomainPrefixEnabled,
        publicDomainReservedPrefixes:
          process.env.PUBLIC_DOMAIN_RESERVED_PREFIXES || defaultEnv.publicDomainReservedPrefixes,
        customDomainMode: normalizeCustomDomainMode(process.env.CUSTOM_DOMAIN_MODE),
        customDomainCertificateSecretName:
          process.env.CUSTOM_DOMAIN_CERTIFICATE_SECRET_NAME ||
          defaultEnv.customDomainCertificateSecretName,
        registryAddr: process.env.REGISTRY_ADDR || defaultEnv.registryAddr,
        devboxAffinityEnable: process.env.DEVBOX_AFFINITY_ENABLE || defaultEnv.devboxAffinityEnable,
        runtimeClassName: process.env.DEVBOX_RUNTIME_CLASS_NAME || defaultEnv.runtimeClassName,
        gpuSchedulerMode: normalizeGpuSchedulerMode(process.env.GPU_SCHEDULER_MODE),
        storageLimit: process.env.STORAGE_LIMIT || defaultEnv.storageLimit,
        namespace: namespace || defaultEnv.namespace,
        rootRuntimeNamespace: process.env.ROOT_RUNTIME_NAMESPACE || defaultEnv.rootRuntimeNamespace,
        ingressDomain: process.env.INGRESS_DOMAIN || defaultEnv.ingressDomain,
        currencySymbol: (process.env.CURRENCY_SYMBOL || defaultEnv.currencySymbol) as
          | 'shellCoin'
          | 'cny'
          | 'usd',
        enableImportFeature: process.env.ENABLE_IMPORT_FEATURE || defaultEnv.enableImportFeature,
        imagePortsEnabled: process.env.IMAGE_PORTS_ENABLED || defaultEnv.imagePortsEnabled,
        enableWebideFeature: process.env.ENABLE_WEBIDE_FEATURE || defaultEnv.enableWebideFeature,
        enabledIDEs: process.env.ENABLED_IDES || defaultEnv.enabledIDEs,
        enableAdvancedEnvAndConfigmap:
          process.env.ENABLE_ADVANCED_ENV_AND_CONFIGMAP || defaultEnv.enableAdvancedEnvAndConfigmap,
        enableAdvancedNfs: process.env.ENABLE_ADVANCED_NFS || defaultEnv.enableAdvancedNfs,
        enableAdvancedSharedMemory:
          process.env.ENABLE_ADVANCED_SHARED_MEMORY || defaultEnv.enableAdvancedSharedMemory,
        cpuSlideMarkList: process.env.CPU_SLIDE_MARK_LIST || defaultEnv.cpuSlideMarkList,
        memorySlideMarkList: process.env.MEMORY_SLIDE_MARK_LIST || defaultEnv.memorySlideMarkList,
        storageSlideMarkList:
          process.env.STORAGE_SLIDE_MARK_LIST || defaultEnv.storageSlideMarkList,
        nfsStorageClassName: process.env.NFS_STORAGE_CLASS_NAME || defaultEnv.nfsStorageClassName,
        nfsMaxSize,
        webIdePort: Number(process.env.WEBIDE_PORT) || defaultEnv.webIdePort
      }
    });
  } catch (err: any) {
    console.log(err);
    return jsonRes({
      code: 500,
      error: err
    });
  }
}
