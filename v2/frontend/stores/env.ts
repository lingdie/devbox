import { create } from 'zustand';
import { devtools, persist } from 'zustand/middleware';
import { immer } from 'zustand/middleware/immer';

import { getAppEnv } from '@/api/platform';
import { Env } from '@/types/static';
import { DEFAULT_APP_BRAND_NAME } from '@/utils/brand';

export const defaultEnv: Env = {
  appBrandName: DEFAULT_APP_BRAND_NAME,
  documentUrlZH: 'https://sealos.run/docs/overview/intro',
  documentUrlEN: 'https://sealos.io/docs/overview/intro',
  entrypointDocUrlZH: 'https://sealos.run/docs/guides/fundamentals/entrypoint-sh',
  entrypointDocUrlEN: 'https://sealos.io/docs/guides/fundamentals/entrypoint-sh',
  sealosDomain: 'dev.sealos.plus',
  sshDomain: 'dev.sealos.plus',
  ingressSecret: 'wildcard-cert',
  customPublicDomainPrefixEnabled: 'false',
  publicDomainReservedPrefixes: '',
  customDomainMode: 'cname',
  customDomainCertificateSecretName: 'wildcard-cert',
  registryAddr: 'hub.dev.sealos.plus',
  devboxAffinityEnable: 'true',
  runtimeClassName: 'devbox-runtime',
  gpuSchedulerMode: 'native',
  namespace: 'default',
  privacyUrlZH: 'https://sealos.run/docs/msa/privacy-policy',
  privacyUrlEN: 'https://sealos.io/docs/msa/privacy-policy',
  enablePrivacyPolicy: 'true',
  rootRuntimeNamespace: 'devbox-system',
  ingressDomain: 'sealosusw.site',
  currencySymbol: 'shellCoin',
  storageLimit: '10Gi',
  enableImportFeature: 'false',
  imagePortsEnabled: 'false',
  enableWebideFeature: 'false',
  enabledIDEs: '',
  enableAdvancedEnvAndConfigmap: 'false',
  enableAdvancedNfs: 'false',
  enableAdvancedSharedMemory: 'false',
  cpuSlideMarkList: '1,2,4,8,16',
  memorySlideMarkList: '2,4,8,16,32',
  storageSlideMarkList: '10,20,30,40,50',
  nfsStorageClassName: 'nfs-csi',
  nfsMaxSize: 20,
  webIdePort: 9999
};

type State = {
  env: Env;
  setEnv: () => Promise<Env>;
};

export const useEnvStore = create<State>()(
  devtools(
    persist(
      immer((set) => ({
        env: defaultEnv,
        async setEnv() {
          const res = await getAppEnv();
          set((state) => {
            state.env = res;
          });
          return res;
        }
      })),
      {
        name: 'env-storage'
      }
    )
  )
);
