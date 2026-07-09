export interface SourcePrice {
  cpu: number;
  memory: number;
  storage?: number;
  gpu?: {
    annotationType: string;
    product?: string;
    price: number;
    available: number;
    count: number;
    vm: number;
    icon?: string;
    name?: {
      zh?: string;
      en?: string;
    };
    resource?: Record<string, string>;
    nodes?: string[];
  }[];
}

export interface Env {
  appBrandName: string;
  documentUrlZH: string;
  documentUrlEN: string;
  entrypointDocUrlZH: string;
  entrypointDocUrlEN: string;
  privacyUrlZH: string;
  privacyUrlEN: string;
  enablePrivacyPolicy: string;
  sealosDomain: string;
  sshDomain: string;
  ingressSecret: string;
  customPublicDomainPrefixEnabled: string;
  publicDomainReservedPrefixes: string;
  customDomainMode: import('./devbox').CustomDomainMode;
  customDomainCertificateSecretName: string;
  registryAddr: string;
  devboxAffinityEnable: string;
  runtimeClassName: string;
  gpuSchedulerMode: 'hami' | 'native';
  namespace: string;
  rootRuntimeNamespace: string;
  ingressDomain: string;
  currencySymbol: 'shellCoin' | 'cny' | 'usd';
  storageLimit: string;
  enableImportFeature: string;
  imagePortsEnabled: string;
  enableWebideFeature: string;
  enabledIDEs: string;
  enableAdvancedEnvAndConfigmap: string;
  enableAdvancedNfs: string;
  enableAdvancedSharedMemory: string;
  cpuSlideMarkList: string;
  memorySlideMarkList: string;
  storageSlideMarkList: string;
  nfsStorageClassName: string;
  nfsMaxSize: number;
  webIdePort: number;
}

export interface RuntimeTypeMap {
  id: string;
  label: string;
  gpu: boolean;
}

// RuntimeTypeMap
// {
//   id: 'go'
//   label: 'go'
// }

export interface RuntimeVersionMap {
  [key: string]: {
    id: string;
    label: string;
    defaultPorts: number[];
  }[];
}

// RuntimeVersionMap
// {
//   go: [
//     {
//       id: '1.17'
//       label: 'go-1.17'
//       defaultPorts: [80]
//     }
//   ]
// }

export interface RuntimeNamespaceMap {
  [key: string]: string;
}
