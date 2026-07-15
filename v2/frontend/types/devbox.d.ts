import {
  V1ConfigMap,
  V1Deployment,
  V1HorizontalPodAutoscaler,
  V1Ingress,
  V1Pod,
  V1ContainerStatus,
  V1Secret,
  V1Service,
  V1StatefulSet
} from '@kubernetes/client-node';

import {
  DevboxReleaseStatusEnum,
  DevboxStatusEnum,
  FrameworkTypeEnum,
  LanguageTypeEnum,
  OSTypeEnum,
  PodStatusEnum,
  YamlKindEnum
} from '@/constants/devbox';
import { PortInfos } from './ingress';
import { MonitorDataResult, RWStorageData } from './monitor';

export type DevboxStatusValueType = `${DevboxStatusEnum}`;
export type DevboxReleaseStatusValueType = `${DevboxReleaseStatusEnum}`;
export type RuntimeType = `${FrameworkTypeEnum}` | `${LanguageTypeEnum}` | `${OSTypeEnum}`;
export type ProtocolType = 'HTTP' | 'GRPC' | 'WS';
export type CustomDomainMode = 'cname' | 'certificate';
export type NetworkRoutePathType = 'Prefix' | 'Exact' | 'ImplementationSpecific';

export interface DevboxNetworkRouteType {
  path: string;
  pathType: NetworkRoutePathType;
  serviceName?: string;
  servicePort?: number;
}

export type DevboxBackendServiceItemType = {
  name: string;
  ports: {
    name?: string;
    port: number;
    protocol?: string;
  }[];
};

export type DevboxRouteBackendServiceOption = {
  label: string;
  value: string;
  serviceName: string;
  servicePort: number;
};

export type ShutdownModeType = 'Stopped' | 'Shutdown' | 'Paused';

export type GpuType = {
  manufacturers: string;
  type: string;
  product?: string;
  amount: number;
  resource?: Record<string, string>;
};

export interface DevboxEnvType {
  name: string;
  value?: string;
  valueFrom?: {
    secretKeyRef: {
      name: string;
      key: string;
    };
  };
}

export interface DevboxEditType {
  name: string;
  runtimeType: string;
  runtimeVersion: string;
  cpu: number;
  memory: number;
  gpu?: GpuType;
  networks: {
    networkName: string;
    portName: string;
    port: number;
    protocol: ProtocolType;
    openPublicDomain: boolean;
    publicDomain: string; // default domain
    domain?: string; // public domain suffix
    customDomain: string; // custom domain
    routes?: DevboxNetworkRouteType[];
  }[];
  env?: DevboxEnvType[];
}

export interface DevboxConfigMapType {
  id?: string;
  path: string;
  content: string;
}

export interface DevboxVolumeType {
  id?: string;
  path: string;
  size: number;
}

export interface SharedMemoryType {
  enabled: boolean;
  sizeLimit: number;
}

export interface DevboxEditTypeV2 {
  name: string;
  templateUid: string;
  templateRepositoryUid: string;
  templateConfig: string; //json
  image: string;
  cpu: number;
  memory: number;
  storageLimit?: string;
  gpu?: GpuType;
  networks: PortInfos;
  networkType?: 'NodePort' | 'Tailnet' | 'SSHGate';
  env?: DevboxEnvType[];
  envs?: Array<{ key: string; value: string }>;
  configMaps?: DevboxConfigMapType[];
  volumes?: DevboxVolumeType[];
  sharedMemory?: SharedMemoryType;
  mergeBaseImageTopLayer?: boolean;
}

export interface DevboxStatusMapType {
  label: string;
  value: DevboxStatusValueType;
  color: string;
  backgroundColor: string;
  dotColor: string;
}
export interface DevboxReleaseStatusMapType {
  label: string;
  value: DevboxReleaseStatusValueType;
  color: string;
  backgroundColor: string;
  dotColor: string;
}

export interface DevboxConditionItemType {
  lastTransitionTime: string;
  message: string;
  observedGeneration: number;
  reason: string;
  status: 'True' | 'False' | 'Unknown';
  type: string;
}

export type DevboxStorageDiagnostic = {
  type: 'storageFull';
  reason: 'StorageFull';
  message?: string;
  messageKey: string;
};

export interface DevboxDetailType extends DevboxEditType {
  id: string;
  upTime?: string;
  createTime: string;
  isPause?: boolean;
  status: DevboxStatusMapType;
  usedCpu?: MonitorDataResult;
  usedMemory?: MonitorDataResult;
  sshConfig?: {
    sshUser: string;
    sshDomain: string;
    sshPort: number;
    sshPrivateKey: string;
    token: string;
  };
  sshPort?: number;
}
export interface DevboxDetailTypeV2 extends json2DevboxData {
  id: string;
  upTime?: string;
  createTime: string;
  isPause?: boolean;
  iconId: string;
  templateName: string;
  templateRepositoryName: string;
  templateRepositoryDescription: string | null;
  status: DevboxStatusMapType;
  statusPhase: DevboxStatusEnum;
  state: DevboxStatusEnum;
  usedCpu?: MonitorDataResult;
  usedMemory?: MonitorDataResult;
  usedStorage?: MonitorDataResult;
  rwStorage?: RWStorageData;
  conditions?: DevboxConditionItemType[];
  lastContainerStatus?: V1ContainerStatus;
  storageDiagnostic?: DevboxStorageDiagnostic;
  isCommitting?: boolean;
  sshConfig?: {
    sshUser: string;
    sshDomain: string;
    sshPort: number;
    sshPrivateKey: string;
    token: string;
  };
  sshPort?: number;
}
export interface NetworkType {
  networkName: string;
  portName: string;
  port: number;
  protocol: ProtocolType;
  openPublicDomain: boolean;
  publicDomain: string; // default domain
  domain?: string; // public domain suffix
  customDomain: string; // custom domain
  routes?: DevboxNetworkRouteType[];
}

export interface DevboxListItemTypeV2 {
  id: string;
  name: string;
  remark?: string;
  template: {
    templateRepository: {
      iconId: string | null;
    };
    uid: string;
    name: string;
  };
  status: DevboxStatusMapType;
  statusPhase: DevboxStatusEnum;
  state: DevboxStatusEnum;
  createTime: string;
  cpu: number;
  memory: number;
  gpu?: GpuType;
  usedCpu?: MonitorDataResult;
  usedMemory?: MonitorDataResult;
  usedStorage?: MonitorDataResult;
  rwStorage?: RWStorageData;
  conditions?: DevboxConditionItemType[];
  lastContainerStatus?: V1ContainerStatus;
  storageDiagnostic?: DevboxStorageDiagnostic;
  isCommitting?: boolean;
  sshPort: number;
  networkType?: 'NodePort' | 'Tailnet' | 'SSHGate';
}
export interface DevboxVersionListItemType {
  id: string;
  name: string;
  devboxName: string;
  tag: string;
  createTime: string;
  description: string;
  startDevboxAfterRelease: boolean;
  status: DevboxReleaseStatusMapType;
}

export type DevboxPatchPropsType = (
  | { type: 'delete'; kind: `${YamlKindEnum}`; name: string }
  | { type: 'patch'; kind: `${YamlKindEnum}`; value: Record<string, any> }
  | { type: 'create'; kind: `${YamlKindEnum}`; value: string }
)[];

export type DevboxKindsType =
  | V1Deployment
  | V1StatefulSet
  | V1ConfigMap
  | V1Service
  | V1Ingress
  | V1Secret
  | V1HorizontalPodAutoscaler;

export interface ValueType {
  id: string;
  label: string;
}

export interface VersionMapType {
  [key: string]: ValueTypeWithPorts[];
}

export interface ValueTypeWithPorts extends ValueType {
  defaultPorts: number[];
}

export interface runtimeNamespaceMapType {
  [key: string]: string;
}

export interface PodStatusMapType {
  label: string;
  value: `${PodStatusEnum}`;
  color: string;
  reason?: string;
  message?: string;
}

export interface PodDetailType extends V1Pod {
  podName: string;
  upTime: string;
  status: PodStatusMapType;
  nodeName: string;
  ip: string;
  restarts: number;
  age: string;
  usedCpu?: MonitorDataResult;
  usedMemory?: MonitorDataResult;
  cpu: number;
  memory: number;
  podReason?: string;
  podMessage?: string;
  containerStatus: PodStatusMapType;
}

export interface json2DevboxData extends DevboxEditTypeV2 {
  templateConfig: string;
  image: string;
}
