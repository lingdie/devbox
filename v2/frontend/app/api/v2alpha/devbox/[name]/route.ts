import { NextRequest, NextResponse } from 'next/server';
import { PatchUtils } from '@kubernetes/client-node';
import { V1Ingress, V1Service } from '@kubernetes/client-node';

import { authSession } from '@/services/backend/auth';
import { getK8s } from '@/services/backend/kubernetes';
import {
  isKubernetesNotFoundError,
  waitForDevboxDeletion
} from '@/services/backend/devboxDeletion';
import { devboxKey } from '@/constants/devbox';
import { sendError, sendValidationError, ErrorType, ErrorCode } from '@/app/api/v2alpha/api-error';
import { json2Service, json2Ingress } from '@/utils/json2Yaml';
import { ProtocolType } from '@/types/devbox';
import { KBDevboxTypeV2 } from '@/types/k8s';
import { devboxDB } from '@/services/db/init';
import { calculateUptime, parseTemplateConfig } from '@/utils/tools';
import { UpdateDevboxRequestSchema, DeleteDevboxRequestSchema, nanoid } from './schema';
import { adaptIngressToNetwork, getNetworkExternalHost } from '@/utils/ingressNetwork';
import { cpuFormatToM, memoryFormatToMi } from '@labring/sealos-shared-sdk';
import { buildFallbackTemplateDetail, isValidTemplateID } from '@/utils/devboxTemplate';
import { resolveSSHGatePort, SSHGATE_PORT_ENV } from '@/utils/ssh';
import { validateDevboxNetworkAccess } from '@/services/backend/networkAccessValidation';

//need really realtime use force-dynamic
export const dynamic = 'force-dynamic';

const normalizeProtocol = (protocol?: string): ProtocolType => {
  const normalized = (protocol || 'HTTP').toString().toLowerCase();
  switch (normalized) {
    case 'grpc':
      return 'GRPC';
    case 'ws':
      return 'WS';
    case 'http':
    default:
      return 'HTTP';
  }
};

//19-34 PortError
class PortError extends Error {
  constructor(
    message: string,
    public code: number = 500,
    public details?: any
  ) {
    super(message);
    this.name = 'PortError';
  }
}

class PortConflictError extends PortError {
  constructor(message: string, details?: any) {
    super(message, 409, details);
    this.name = 'PortConflictError';
  }
}

class PortNotFoundError extends PortError {
  constructor(message: string, details?: any) {
    super(message, 404, details);
    this.name = 'PortNotFoundError';
  }
}

const sendPortOperationError = (error: PortError) => {
  if (error.code === 409) {
    return sendError({
      status: 409,
      type: ErrorType.RESOURCE_ERROR,
      code: ErrorCode.CONFLICT,
      message: error.message
    });
  }
  if (error.code === 400) {
    return sendError({
      status: 400,
      type: ErrorType.VALIDATION_ERROR,
      code: ErrorCode.INVALID_VALUE,
      message: error.message
    });
  }

  return sendError({
    status: error.code,
    type: ErrorType.OPERATION_ERROR,
    code: ErrorCode.OPERATION_FAILED,
    message: error.message
  });
};

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

//check-devbox-status
async function waitForDevboxStatus(
  k8sCustomObjects: any,
  namespace: string,
  devboxName: string,
  maxRetries = 10,
  interval = 1000
): Promise<KBDevboxTypeV2> {
  let retries = 0;
  while (retries < maxRetries) {
    const { body: devboxBody } = (await k8sCustomObjects.getNamespacedCustomObject(
      'devbox.sealos.io',
      'v1alpha2',
      namespace,
      'devboxes',
      devboxName
    )) as { body: KBDevboxTypeV2 };
    if (devboxBody.status) {
      return devboxBody;
    }
    await sleep(interval);
    retries++;
  }
  throw new Error('Timeout waiting for devbox status');
}

//convert-to-k8s-resource (partial)
function convertToK8sResourceFormat(resource: { cpu?: number; memory?: number }) {
  const result: any = {};
  if (typeof resource.cpu === 'number') {
    result.cpu = resource.cpu < 1 ? `${resource.cpu * 1000}m` : `${resource.cpu}`;
  }
  if (typeof resource.memory === 'number') {
    result.memory = `${resource.memory}Gi`;
  }
  return result;
}

//get-existing-ports
async function getExistingPorts(
  k8sCore: any,
  k8sNetworkingApp: any,
  devboxName: string,
  namespace: string
) {
  const existingPorts = [];

  try {
    const serviceResponse = await k8sCore.readNamespacedService(devboxName, namespace);
    const service = serviceResponse.body;

    const label = `${devboxKey}=${devboxName}`;
    const ingressesResponse = await k8sNetworkingApp.listNamespacedIngress(
      namespace,
      undefined,
      undefined,
      undefined,
      undefined,
      label
    );
    const existingIngresses = ingressesResponse.body.items || [];

    for (const port of service.spec?.ports || []) {
      const portNumber = port.port;
      const portName = port.name;

      const correspondingIngress = existingIngresses.find((ingress: V1Ingress) => {
        return adaptIngressToNetwork(ingress, {
          fallbackDomain: process.env.INGRESS_DOMAIN || '',
          customPublicDomainPrefixEnabled: process.env.CUSTOM_PUBLIC_DOMAIN_PREFIX_ENABLED
        }).port === portNumber;
      });

      let publicDomain = '';
      let domain = '';
      let customDomain = '';
      let networkName = '';
      let exposesPublicDomain = false;
      let protocol = 'HTTP';
      let routes: any[] = [];

      if (correspondingIngress) {
        const ingressInfo = adaptIngressToNetwork(correspondingIngress, {
          fallbackDomain: process.env.INGRESS_DOMAIN || '',
          customPublicDomainPrefixEnabled: process.env.CUSTOM_PUBLIC_DOMAIN_PREFIX_ENABLED
        });

        networkName = ingressInfo.networkName || '';
        protocol = normalizeProtocol(ingressInfo.protocol);
        exposesPublicDomain = !!ingressInfo.openPublicDomain;
        publicDomain = ingressInfo.publicDomain || '';
        domain = ingressInfo.domain || '';
        customDomain = ingressInfo.customDomain || '';
        routes = ingressInfo.routes || [];
      }

      existingPorts.push({
        portName,
        number: portNumber,
        protocol,
        networkName,
        exposesPublicDomain,
        publicDomain,
        domain,
        customDomain,
        routes,
        serviceName: service.metadata?.name,
        privateAddress: `http://${service.metadata?.name}.${namespace}:${portNumber}`
      });
    }
  } catch (error: any) {
    if (error.response?.statusCode !== 404) {
      throw new PortError(`Failed to fetch existing ports: ${error.message}`, 500, error);
    }
  }

  return existingPorts;
}

//create-new-port
async function createNewPort(
  portConfig: any,
  devboxName: string,
  namespace: string,
  k8sCore: any,
  apiClient: any,
  k8sNetworkingApp: any,
  applyYamlList: any
) {
  const { INGRESS_SECRET, INGRESS_DOMAIN } = process.env;

  const {
    number: port,
    protocol = 'HTTP',
    exposesPublicDomain = true,
    customDomain,
    publicDomain,
    domain,
    routes
  } = portConfig;
  const normalizedProtocol = normalizeProtocol(protocol);

  const networkName = `${devboxName}-${nanoid()}`;
  const generatedPublicDomain = publicDomain || `${nanoid()}.${INGRESS_DOMAIN}`;
  const portName = `port-${nanoid()}`;
  const networkConfig = {
    name: devboxName,
    networks: [
      {
        networkName,
        portName,
        port,
        protocol: normalizedProtocol,
        openPublicDomain: exposesPublicDomain,
        publicDomain: generatedPublicDomain,
        domain: domain || '',
        customDomain: customDomain || '',
        routes: routes || []
      }
    ]
  };
  let validatedNetworkConfig = networkConfig;

  try {
    if (exposesPublicDomain && INGRESS_SECRET) {
      validatedNetworkConfig = await validateDevboxNetworkAccess(networkConfig, {
        apiClient,
        k8sNetworkingApp,
        namespace,
        ingressDomain: INGRESS_DOMAIN,
        customDomainMode: process.env.CUSTOM_DOMAIN_MODE,
        customDomainCertificateSecretName: process.env.CUSTOM_DOMAIN_CERTIFICATE_SECRET_NAME,
        customPublicDomainPrefixEnabled: process.env.CUSTOM_PUBLIC_DOMAIN_PREFIX_ENABLED,
        devboxName
      });
    }

    let existingService: V1Service | null = null;
    try {
      const serviceResponse = await k8sCore.readNamespacedService(devboxName, namespace);
      existingService = serviceResponse.body;
    } catch (error: any) {
      if (error.response?.statusCode !== 404) {
        throw new PortError(`Failed to check existing service: ${error.message}`, 500, error);
      }
    }

    if (existingService) {
      const existingServicePorts = existingService.spec?.ports || [];

      const portExistsInService = existingServicePorts.some((p: any) => p.port === port);
      if (portExistsInService) {
        throw new PortConflictError(`Port ${port} already exists in service`, {
          portNumber: port,
          conflictingPorts: existingServicePorts
            .filter((p: any) => p.port === port)
            .map((p: any) => p.name)
        });
      }

      const updatedPorts = [
        ...existingServicePorts,
        {
          port: port,
          targetPort: port,
          name: portName
        }
      ];

      await k8sCore.patchNamespacedService(
        devboxName,
        namespace,
        {
          spec: {
            ports: updatedPorts
          }
        },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { headers: { 'Content-type': PatchUtils.PATCH_FORMAT_JSON_MERGE_PATCH } }
      );
    } else {
      await applyYamlList([json2Service(validatedNetworkConfig)], 'create');
    }

    // Create ingress if public domain is enabled
    if (exposesPublicDomain && INGRESS_SECRET) {
      await applyYamlList([json2Ingress(validatedNetworkConfig, INGRESS_SECRET)], 'create');
    }
    const validatedNetwork = validatedNetworkConfig.networks[0];

    return {
      portName,
      number: port,
      protocol: normalizedProtocol,
      networkName,
      exposesPublicDomain,
      publicDomain: exposesPublicDomain ? validatedNetwork.publicDomain || generatedPublicDomain : '',
      domain: validatedNetwork.domain || domain || '',
      customDomain: customDomain || '',
      routes: validatedNetwork.routes || routes || [],
      serviceName: devboxName,
      privateAddress: `http://${devboxName}.${namespace}:${port}`
    };
  } catch (error: any) {
    if (error instanceof PortError) {
      throw error;
    }
    throw new PortError(
      `Failed to create port ${port}: ${error.message}`,
      error.statusCode || 500,
      error.details || error
    );
  }
}

//update-existing-port
async function updateExistingPort(
  portConfig: any,
  devboxName: string,
  namespace: string,
  k8sCore: any,
  apiClient: any,
  k8sNetworkingApp: any,
  applyYamlList: any,
  existingPorts: any[]
) {
  const { portName, ...updateFields } = portConfig;

  const existingPort = existingPorts.find((p) => p.portName === portName);
  if (!existingPort) {
    throw new PortNotFoundError(`Port with name '${portName}' not found`, {
      requestedPortName: portName,
      availablePortNames: existingPorts.map((p) => p.portName)
    });
  }

  // Check for port number conflicts
  if (updateFields.number && updateFields.number !== existingPort.number) {
    const conflictingPort = existingPorts.find(
      (p) => p.number === updateFields.number && p.portName !== portName
    );
    if (conflictingPort) {
      throw new PortConflictError(
        `Port ${updateFields.number} is already in use by port '${conflictingPort.portName}'`,
        {
          conflictingPortName: conflictingPort.portName,
          portNumber: updateFields.number
        }
      );
    }
  }

  const normalizedProtocol = updateFields.protocol
    ? normalizeProtocol(updateFields.protocol)
    : undefined;
  const updatedPort = {
    ...existingPort,
    ...updateFields,
    ...(normalizedProtocol ? { protocol: normalizedProtocol } : {})
  };

  try {
    // Update service port number if changed
    if (updateFields.number && updateFields.number !== existingPort.number) {
      const serviceResponse = await k8sCore.readNamespacedService(devboxName, namespace);
      const existingService = serviceResponse.body;
      const updatedPorts = existingService.spec.ports.map((p: any) =>
        p.name === portName
          ? { ...p, port: updateFields.number, targetPort: updateFields.number }
          : p
      );

      await k8sCore.patchNamespacedService(
        devboxName,
        namespace,
        {
          spec: {
            ports: updatedPorts
          }
        },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { headers: { 'Content-type': PatchUtils.PATCH_FORMAT_JSON_MERGE_PATCH } }
      );

      updatedPort.privateAddress = `http://${devboxName}.${namespace}:${updateFields.number}`;
    }

    // Check if ingress needs to be rebuilt
    const needsIngressRebuild =
      updateFields.hasOwnProperty('exposesPublicDomain') ||
      updateFields.customDomain !== undefined ||
      updateFields.publicDomain !== undefined ||
      updateFields.domain !== undefined ||
      updateFields.routes !== undefined ||
      (updateFields.protocol && updateFields.protocol !== existingPort.protocol);

    if (needsIngressRebuild) {
      const { INGRESS_SECRET, INGRESS_DOMAIN } = process.env;

      // Create new ingress if public domain is enabled and secret exists
      if (updatedPort.exposesPublicDomain && INGRESS_SECRET) {
        const generatedPublicDomain = updatedPort.publicDomain || `${nanoid()}.${INGRESS_DOMAIN}`;
        const newNetworkName = existingPort.networkName || `${devboxName}-${nanoid()}`;

        const networkConfig = {
          name: devboxName,
          networks: [
            {
              networkName: newNetworkName,
              portName: updatedPort.portName,
              port: updatedPort.number,
              protocol: normalizeProtocol(updatedPort.protocol),
              openPublicDomain: true,
              publicDomain: generatedPublicDomain,
              domain: updatedPort.domain || '',
              customDomain: updatedPort.customDomain || '',
              routes: updatedPort.routes || []
            }
          ]
        };

        const validatedNetworkConfig = await validateDevboxNetworkAccess(networkConfig, {
          apiClient,
          k8sNetworkingApp,
          namespace,
          ingressDomain: INGRESS_DOMAIN,
          customDomainMode: process.env.CUSTOM_DOMAIN_MODE,
          customDomainCertificateSecretName: process.env.CUSTOM_DOMAIN_CERTIFICATE_SECRET_NAME,
          customPublicDomainPrefixEnabled: process.env.CUSTOM_PUBLIC_DOMAIN_PREFIX_ENABLED,
          devboxName
        });
        if (existingPort.networkName) {
          try {
            await k8sNetworkingApp.deleteNamespacedIngress(existingPort.networkName, namespace);
          } catch (error: any) {
            // Ignore 404 errors
          }
        }
        await applyYamlList([json2Ingress(validatedNetworkConfig, INGRESS_SECRET)], 'create');
        const validatedNetwork = validatedNetworkConfig.networks[0];

        updatedPort.networkName = newNetworkName;
        updatedPort.publicDomain = validatedNetwork.publicDomain || generatedPublicDomain;
        updatedPort.domain = validatedNetwork.domain || updatedPort.domain || '';
        updatedPort.routes = validatedNetwork.routes || updatedPort.routes || [];
      } else {
        if (existingPort.networkName) {
          try {
            await k8sNetworkingApp.deleteNamespacedIngress(existingPort.networkName, namespace);
          } catch (error: any) {
            // Ignore 404 errors
          }
        }
        updatedPort.networkName = '';
        updatedPort.publicDomain = '';
      }
    }

    return updatedPort;
  } catch (error: any) {
    if (error instanceof PortError) {
      throw error;
    }
    throw new PortError(
      `Failed to update port '${portName}': ${error.message}`,
      error.statusCode || 500,
      error.details || error
    );
  }
}

//delete-port
async function deletePort(
  portName: string,
  devboxName: string,
  namespace: string,
  k8sCore: any,
  k8sNetworkingApp: any,
  existingPorts: any[]
) {
  const portToDelete = existingPorts.find((p) => p.portName === portName);
  if (!portToDelete) {
    return;
  }

  try {
    const serviceResponse = await k8sCore.readNamespacedService(devboxName, namespace);
    const existingService = serviceResponse.body;
    const updatedPorts = existingService.spec.ports.filter((p: any) => p.name !== portName);

    if (updatedPorts.length === 0) {
      await k8sCore.deleteNamespacedService(devboxName, namespace);
    } else {
      await k8sCore.patchNamespacedService(
        devboxName,
        namespace,
        {
          spec: {
            ports: updatedPorts
          }
        },
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        { headers: { 'Content-type': PatchUtils.PATCH_FORMAT_JSON_MERGE_PATCH } }
      );
    }

    if (portToDelete.networkName) {
      try {
        await k8sNetworkingApp.deleteNamespacedIngress(portToDelete.networkName, namespace);
      } catch (error: any) {
        // Ignore 404 errors
      }
    }
  } catch (error: any) {
    throw new PortError(`Failed to delete port '${portName}': ${error.message}`, 500, error);
  }
}

async function updateDevboxResource(
  devboxName: string,
  quota: { cpu?: number; memory?: number },
  k8sCustomObjects: any,
  namespace: string
) {
  // Check if devbox exists
  try {
    await k8sCustomObjects.getNamespacedCustomObject(
      'devbox.sealos.io',
      'v1alpha2',
      namespace,
      'devboxes',
      devboxName
    );
  } catch (error: any) {
    if (error.statusCode === 404) {
      throw new Error('Devbox not found');
    }
    throw error;
  }

  const k8sResource = convertToK8sResourceFormat(quota);

  await k8sCustomObjects.patchNamespacedCustomObject(
    'devbox.sealos.io',
    'v1alpha2',
    namespace,
    'devboxes',
    devboxName,
    {
      spec: {
        resource: k8sResource
      }
    },
    undefined,
    undefined,
    undefined,
    {
      headers: {
        'Content-Type': PatchUtils.PATCH_FORMAT_JSON_MERGE_PATCH
      }
    }
  );
}

async function updateDevboxPorts(
  devboxName: string,
  requestPorts: any[],
  k8sCore: any,
  apiClient: any,
  k8sNetworkingApp: any,
  applyYamlList: any,
  namespace: string
) {
  const existingPorts = await getExistingPorts(k8sCore, k8sNetworkingApp, devboxName, namespace);

  const resultPorts = [];
  const requestPortNames = new Set<string>();

  for (const portConfig of requestPorts) {
    try {
      if ('portName' in portConfig && portConfig.portName) {
        requestPortNames.add(portConfig.portName);
        const updatedPort = await updateExistingPort(
          portConfig,
          devboxName,
          namespace,
          k8sCore,
          apiClient,
          k8sNetworkingApp,
          applyYamlList,
          existingPorts
        );
        resultPorts.push(updatedPort);
      } else {
        const createdPort = await createNewPort(
          portConfig,
          devboxName,
          namespace,
          k8sCore,
          apiClient,
          k8sNetworkingApp,
          applyYamlList
        );
        resultPorts.push(createdPort);
      }
    } catch (error: any) {
      if (error instanceof PortError) {
        throw error;
      }
      throw new PortError(`Failed to process port configuration: ${error.message}`, 500, error);
    }
  }

  // Delete ports not in the request
  const portsToDelete = existingPorts.filter(
    (existingPort) => !requestPortNames.has(existingPort.portName)
  );

  for (const portToDelete of portsToDelete) {
    await deletePort(
      portToDelete.portName,
      devboxName,
      namespace,
      k8sCore,
      k8sNetworkingApp,
      existingPorts
    );
  }

  return resultPorts;
}

export async function GET(req: NextRequest, { params }: { params: { name: string } }) {
  try {
    const { name: devboxName } = params;

    if (!devboxName) {
      return sendError({
        status: 400,
        type: ErrorType.VALIDATION_ERROR,
        code: ErrorCode.INVALID_PARAMETER,
        message: 'Devbox name is required'
      });
    }

    const { k8sCustomObjects, namespace, k8sCore, k8sNetworkingApp } = await getK8s({
      kubeconfig: await authSession(req.headers)
    });

    // Get devbox resource from Kubernetes
    const { body: devboxBody } = (await k8sCustomObjects.getNamespacedCustomObject(
      'devbox.sealos.io',
      'v1alpha2',
      namespace,
      'devboxes',
      devboxName
    )) as { body: KBDevboxTypeV2 };

    const templateID = devboxBody.spec.templateID;
    const template = isValidTemplateID(templateID)
      ? await devboxDB.template.findUnique({
          where: {
            uid: templateID
          },
          select: {
            templateRepository: {
              select: {
                uid: true,
                iconId: true,
                name: true,
                kind: true,
                description: true
              }
            },
            uid: true,
            image: true,
            name: true,
            config: true
          }
        })
      : null;
    const resolvedTemplate =
      template ||
      buildFallbackTemplateDetail(templateID, devboxBody.spec.image || '', devboxBody.spec.config);

    const label = `${devboxKey}=${devboxName}`;
    const podLabel = `app.kubernetes.io/name=${devboxName}`;
    const sshDomain = process.env.SSH_DOMAIN || process.env.SEALOS_DOMAIN;

    // Get ingresses, service, secret, and pods
    const [ingressesResponse, serviceResponse, secretResponse, podsResponse] = await Promise.all([
      k8sNetworkingApp
        .listNamespacedIngress(namespace, undefined, undefined, undefined, undefined, label)
        .catch(() => null),
      k8sCore.readNamespacedService(devboxName, namespace).catch(() => null),
      k8sCore.readNamespacedSecret(devboxName, namespace).catch(() => null),
      k8sCore
        .listNamespacedPod(namespace, undefined, undefined, undefined, undefined, podLabel)
        .catch(() => null)
    ]);

    const ingresses = ingressesResponse?.body.items || [];
    const service = serviceResponse?.body;
    const secret = secretResponse?.body;
    const pods = podsResponse?.body.items || [];

    const config = parseTemplateConfig(resolvedTemplate.config);

    // Build SSH information
    const sshPort =
      devboxBody.spec.network.type === 'SSHGate'
        ? resolveSSHGatePort(process.env[SSHGATE_PORT_ENV])
        : devboxBody.status?.network?.nodePort || null;
    const base64PrivateKey = secret?.data?.['SEALOS_DEVBOX_PRIVATE_KEY'] as string | undefined;

    const ssh = {
      host: sshDomain || '',
      port: sshPort,
      user: config.user || 'devbox',
      workingDir: config.workingDir || '/home/devbox/project',
      ...(base64PrivateKey && { privateKey: base64PrivateKey })
    };

    const quota = {
      cpu: cpuFormatToM(devboxBody.spec.resource.cpu) / 1000,
      memory: memoryFormatToMi(devboxBody.spec.resource.memory) / 1024
    };

    const specConfig = devboxBody.spec.config as any;
    const env = specConfig?.env || [];

    const createdAt = devboxBody.metadata?.creationTimestamp || '';
    const earliestPodCreateTime = (() => {
      const times = pods
        .map((pod: any) => pod?.metadata?.creationTimestamp)
        .filter(Boolean)
        .map((ts: string) => new Date(ts))
        .filter((d: Date) => !Number.isNaN(d.getTime()))
        .sort((a: Date, b: Date) => a.getTime() - b.getTime());
      return times[0];
    })();
    const upTime = earliestPodCreateTime ? calculateUptime(earliestPodCreateTime) : undefined;

    const ingressList = ingresses.map((item: V1Ingress) =>
      adaptIngressToNetwork(item, {
        fallbackDomain: process.env.INGRESS_DOMAIN || '',
        customPublicDomainPrefixEnabled: process.env.CUSTOM_PUBLIC_DOMAIN_PREFIX_ENABLED
      })
    );

    const ports =
      service?.spec?.ports?.map((svcport: any) => {
        const ingressInfo = ingressList.find((ingress) => ingress.port === svcport.port);
        const portNumber = svcport.port;
        const protocol = (ingressInfo?.protocol || 'HTTP').toLowerCase();
        const privateHost = `${devboxName}.${namespace}`;
        const publicScheme = protocol === 'grpc' ? 'grpcs' : protocol === 'ws' ? 'wss' : 'https';

        const externalHost = ingressInfo ? getNetworkExternalHost(ingressInfo) : '';

        return {
          number: portNumber,
          portName: svcport.name,
          protocol,
          privateAddress: `http://${privateHost}:${portNumber}`,
          ...(ingressInfo?.publicDomain && { publicDomain: ingressInfo.publicDomain }),
          ...(externalHost && {
            publicAddress: `${publicScheme}://${externalHost}`
          }),
          ...(ingressInfo?.domain && { domain: ingressInfo.domain }),
          ...(ingressInfo?.routes?.length && { routes: ingressInfo.routes }),
          ...(ingressInfo?.customDomain && { customDomain: ingressInfo.customDomain })
        };
      }) || [];

    const podsData = pods.map((pod: any) => ({
      name: pod.metadata?.name || '',
      status: (pod.status?.phase || 'Unknown').toLowerCase()
    }));

    const data = {
      name: devboxBody.metadata.name || devboxName,
      createdAt,
      upTime,
      uid: devboxBody.metadata?.uid || '',
      resourceType: 'devbox',
      runtime: resolvedTemplate.templateRepository.iconId || '',
      image: resolvedTemplate.image,
      status: (devboxBody.status?.phase || 'Pending').toLowerCase(),
      quota,
      ssh,
      env,
      ports,
      pods: podsData,
      operationalStatus: devboxBody.status
    };

    return NextResponse.json(data);
  } catch (err: any) {
    console.error('Get devbox detail error:', err);

    if (err.statusCode === 404 || err.response?.statusCode === 404) {
      return sendError({
        status: 404,
        type: ErrorType.RESOURCE_ERROR,
        code: ErrorCode.NOT_FOUND,
        message: 'Devbox not found'
      });
    }

    return sendError({
      status: 500,
      type: ErrorType.INTERNAL_ERROR,
      code: ErrorCode.INTERNAL_ERROR,
      message: err?.message || 'Internal server error'
    });
  }
}

export async function PATCH(req: NextRequest, { params }: { params: { name: string } }) {
  try {
    const { name: devboxName } = params;

    if (!devboxName) {
      return sendError({
        status: 400,
        type: ErrorType.VALIDATION_ERROR,
        code: ErrorCode.INVALID_PARAMETER,
        message: 'Devbox name is required'
      });
    }

    const body = await req.json();
    const validationResult = UpdateDevboxRequestSchema.safeParse(body);

    if (!validationResult.success) {
      return sendValidationError(validationResult.error, 'Invalid request body');
    }

    const { quota, ports } = validationResult.data;

    const { applyYamlList, k8sCore, apiClient, k8sNetworkingApp, k8sCustomObjects, namespace } =
      await getK8s({
        kubeconfig: await authSession(req.headers)
      });

    let resourceResult = null;
    let portsResult = null;

    // Update resource if provided
    if (quota) {
      try {
        resourceResult = await updateDevboxResource(devboxName, quota, k8sCustomObjects, namespace);
      } catch (error: any) {
        if (error.message === 'Devbox not found') {
          return sendError({
            status: 404,
            type: ErrorType.RESOURCE_ERROR,
            code: ErrorCode.NOT_FOUND,
            message: 'Devbox not found'
          });
        }

        if (error.statusCode === 422 || error.statusCode === 400) {
          return sendError({
            status: 422,
            type: ErrorType.OPERATION_ERROR,
            code: ErrorCode.INVALID_RESOURCE_SPEC,
            message: error.message || 'Invalid resource specification'
          });
        }

        throw error;
      }
    }

    // Update ports if provided
    if (ports) {
      try {
        // Map isPublic -> exposesPublicDomain for internal logic
        const mappedPorts = ports.map((p: any) =>
          p && Object.prototype.hasOwnProperty.call(p, 'isPublic')
            ? { ...p, exposesPublicDomain: p.isPublic }
            : p
        );

        portsResult = await updateDevboxPorts(
          devboxName,
          mappedPorts,
          k8sCore,
          apiClient,
          k8sNetworkingApp,
          applyYamlList,
          namespace
        );
      } catch (error: any) {
        console.error('Ports update failed:', error);

        if (error instanceof PortConflictError) {
          return sendError({
            status: 409,
            type: ErrorType.RESOURCE_ERROR,
            code: ErrorCode.ALREADY_EXISTS,
            message: error.message
          });
        }

        if (error instanceof PortNotFoundError) {
          return sendError({
            status: 404,
            type: ErrorType.RESOURCE_ERROR,
            code: ErrorCode.NOT_FOUND,
            message: error.message
          });
        }

        if (error instanceof PortError) {
          return sendPortOperationError(error);
        }

        throw error;
      }
    }

    const responseData: any = {};

    if (resourceResult) {
      responseData.quota = resourceResult;
    }

    if (portsResult) {
      responseData.ports = portsResult.map((p: any) => ({
        ...p,
        isPublic: p.exposesPublicDomain,
        exposesPublicDomain: undefined
      }));
    }

    return new NextResponse(null, { status: 204 });
  } catch (err: any) {
    console.error('Devbox update error:', err);
    return sendError({
      status: 500,
      type: ErrorType.INTERNAL_ERROR,
      code: ErrorCode.INTERNAL_ERROR,
      message: err?.message || 'Internal server error'
    });
  }
}

export async function DELETE(req: NextRequest, { params }: { params: { name: string } }) {
  try {
    const { name: devboxName } = params;

    if (!devboxName) {
      return sendError({
        status: 400,
        type: ErrorType.VALIDATION_ERROR,
        code: ErrorCode.INVALID_PARAMETER,
        message: 'Devbox name is required'
      });
    }

    const validationResult = DeleteDevboxRequestSchema.safeParse({ devboxName });

    if (!validationResult.success) {
      return sendValidationError(validationResult.error, 'Invalid request parameters');
    }

    const headerList = req.headers;

    const { k8sCustomObjects, k8sCore, namespace } = await getK8s({
      kubeconfig: await authSession(headerList)
    });

    try {
      await k8sCustomObjects.deleteNamespacedCustomObject(
        'devbox.sealos.io',
        'v1alpha2',
        namespace,
        'devboxes',
        devboxName
      );
    } catch (err: any) {
      if (isKubernetesNotFoundError(err)) {
        return new NextResponse(null, { status: 204 });
      }
      throw err;
    }

    const ingressResponse = (await k8sCustomObjects.listNamespacedCustomObject(
      'networking.k8s.io',
      'v1',
      namespace,
      'ingresses',
      undefined,
      undefined,
      undefined,
      undefined,
      `${devboxKey}=${devboxName}`
    )) as {
      body: {
        items: any[];
      };
    };

    const ingressList = ingressResponse.body.items;

    const safeDelete = async (group: string, version: string, plural: string, name: string) => {
      try {
        await k8sCustomObjects.deleteNamespacedCustomObject(
          group,
          version,
          namespace,
          plural,
          name
        );
      } catch (err) {
        console.warn('Failed to delete an item, ignoring:', plural, name, err);
      }
    };

    const safeDeleteCore = async (
      deleteFunc: () => Promise<any>,
      resourceType: string,
      name: string
    ) => {
      try {
        await deleteFunc();
      } catch (err) {
        console.warn('Failed to delete an item, ignoring:', resourceType, name, err);
      }
    };

    const deletePromises = [
      safeDeleteCore(
        () => k8sCore.deleteNamespacedService(devboxName, namespace),
        'service',
        devboxName
      )
    ];

    ingressList.forEach((ingress: any) => {
      const networkName = ingress.metadata.name;
      deletePromises.push(
        safeDelete('networking.k8s.io', 'v1', 'ingresses', networkName),
        // this two muse have customDomain
        safeDelete('cert-manager.io', 'v1', 'issuers', networkName),
        safeDelete('cert-manager.io', 'v1', 'certificates', networkName)
      );
    });

    await Promise.all(deletePromises);

    const deleted = await waitForDevboxDeletion(k8sCustomObjects, namespace, devboxName);
    if (!deleted) {
      return sendError({
        status: 500,
        type: ErrorType.OPERATION_ERROR,
        code: ErrorCode.OPERATION_FAILED,
        message:
          'Devbox deletion is still in progress. Please refresh and try again in a few seconds.'
      });
    }

    // Success: return 204 No Content
    return new NextResponse(null, { status: 204 });
  } catch (err: any) {
    return sendError({
      status: 500,
      type: ErrorType.INTERNAL_ERROR,
      code: ErrorCode.INTERNAL_ERROR,
      message: err?.message || 'Internal server error'
    });
  }
}
