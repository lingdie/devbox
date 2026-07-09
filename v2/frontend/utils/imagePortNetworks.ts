import type { ImageExposedPort } from '@/services/backend/imageExposedPorts';
import type { ProtocolType } from '@/types/devbox';
import type { PortInfos } from '@/types/ingress';
import { isReservedWebIDEPort } from './webidePort';

export const MAX_DETECTED_IMAGE_PORTS = 15;

export type BuildDetectedImagePortNetworksOptions = {
  ports: ImageExposedPort[];
  devboxName: string;
  ingressDomain: string;
  customPublicDomainPrefixEnabled?: string;
  enableWebideFeature?: string;
  webIdePort: number;
  makeId: () => string;
};

const normalizeNetworkForSignature = (network: PortInfos[number]) => ({
  networkName: network.networkName || '',
  portName: network.portName || '',
  port: Number(network.port),
  protocol: network.protocol || '',
  openPublicDomain: !!network.openPublicDomain,
  publicDomain: network.publicDomain || '',
  domain: network.domain || '',
  customDomain: network.customDomain || '',
  routes:
    network.routes?.map((route) => ({
      path: route.path,
      pathType: route.pathType,
      serviceName: route.serviceName || '',
      servicePort: route.servicePort ? Number(route.servicePort) : undefined
    })) || []
});

export const getNetworkAutoSignature = (networks: PortInfos = []) =>
  JSON.stringify(networks.map(normalizeNetworkForSignature));

export const canAutoReplaceNetworks = (networks: PortInfos = [], lastAutoSignature = '') =>
  networks.length === 0 ||
  (!!lastAutoSignature && getNetworkAutoSignature(networks) === lastAutoSignature);

export const buildDetectedImagePortNetworks = ({
  ports,
  devboxName,
  ingressDomain,
  customPublicDomainPrefixEnabled,
  enableWebideFeature,
  webIdePort,
  makeId
}: BuildDetectedImagePortNetworksOptions): PortInfos => {
  const seenPorts = new Set<number>();
  const tcpPorts = ports
    .filter((item) => item.protocol === 'TCP')
    .map((item) => item.port)
    .filter((port) => Number.isInteger(port) && port >= 1 && port <= 65535)
    .filter((port) => {
      if (seenPorts.has(port)) return false;
      seenPorts.add(port);
      return true;
    })
    .filter(
      (port) =>
        !isReservedWebIDEPort({
          enableWebideFeature,
          port,
          webIdePort
        })
    )
    .slice(0, MAX_DETECTED_IMAGE_PORTS);

  return tcpPorts.map((port) => ({
    networkName: `${devboxName}-${makeId()}`,
    portName: makeId(),
    port,
    protocol: 'HTTP' as ProtocolType,
    openPublicDomain: false,
    publicDomain: '',
    domain: customPublicDomainPrefixEnabled === 'true' ? ingressDomain : '',
    customDomain: ''
  }));
};
