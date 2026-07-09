import { NextRequest, NextResponse } from 'next/server';
import { PatchUtils } from '@kubernetes/client-node';
import { authSession } from '@/services/backend/auth';
import { getK8s } from '@/services/backend/kubernetes';
import { devboxDB } from '@/services/db/init';
import { sendError, sendValidationError, ErrorType, ErrorCode } from '@/app/api/v2alpha/api-error';
import { devboxKey } from '@/constants/devbox';
import { KBDevboxTypeV2 } from '@/types/k8s';
import { json2Devbox, json2Service, json2Ingress } from '@/utils/json2Yaml';
import { ProtocolType } from '@/types/devbox';
import { RequestSchema, nanoid } from './schema';
import { getRegionUid } from '@/utils/env';
import { parseTemplateConfig } from '@/utils/tools';
import { generateDevboxRbacAndJob } from '@/utils/rbacJobGenerator';
import { cpuFormatToM, memoryFormatToMi } from '@labring/sealos-shared-sdk';
import { CUSTOM_RUNTIME_ICON_ID, collectValidTemplateIDs } from '@/utils/devboxTemplate';
import { waitForDeletingDevboxBeforeCreate } from '@/services/backend/devboxDeletion';
import { validateDevboxNetworkAccess } from '@/services/backend/networkAccessValidation';

export const dynamic = 'force-dynamic';

const PROTOCOL_MAP: Record<string, ProtocolType> = {
  http: 'HTTP',
  grpc: 'GRPC',
  ws: 'WS'
};

const resolveProtocol = (protocol?: string): ProtocolType => {
  if (!protocol) return 'HTTP';
  const normalized = protocol.toLowerCase();
  return PROTOCOL_MAP[normalized] ?? 'HTTP';
};

const sendNetworkAccessError = (err: any) => {
  const status = err?.statusCode || 500;
  if (status === 409) {
    return sendError({
      status,
      type: ErrorType.RESOURCE_ERROR,
      code: ErrorCode.CONFLICT,
      message: err?.message || 'Network access conflict'
    });
  }
  if (status === 400) {
    return sendError({
      status,
      type: ErrorType.VALIDATION_ERROR,
      code: ErrorCode.INVALID_VALUE,
      message: err?.message || 'Invalid network access configuration'
    });
  }

  return sendError({
    status: 500,
    type: ErrorType.INTERNAL_ERROR,
    code: ErrorCode.INTERNAL_ERROR,
    message: err?.message || 'Internal server error'
  });
};

const RETRY_CONFIG = {
  MAX_RETRIES: 3,
  BASE_DELAY: 100,
  STATUS_CHECK_MAX_RETRIES: 10,
  STATUS_CHECK_INTERVAL: 100,
  READY_CHECK_MAX_RETRIES: 20,
  READY_CHECK_INTERVAL: 100
} as const;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

//retry—three
async function retryWithBackoff<T>(
  operation: () => Promise<T>,
  maxRetries: number = RETRY_CONFIG.MAX_RETRIES,
  baseDelay: number = RETRY_CONFIG.BASE_DELAY,
  context: string = ''
): Promise<T> {
  let lastError: Error;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      return await operation();
    } catch (error) {
      lastError = error as Error;

      if (attempt < maxRetries) {
        const delay = baseDelay * Math.pow(2, attempt - 1) + Math.random() * 100;
        await sleep(delay);
      }
    }
  }

  throw new Error(
    `${context} - All ${maxRetries} attempts failed. Last error: ${lastError!.message}`
  );
}

//check-devbox-status
async function waitForDevboxStatus(
  k8sCustomObjects: any,
  namespace: string,
  devboxName: string,
  maxRetries = RETRY_CONFIG.STATUS_CHECK_MAX_RETRIES,
  interval = RETRY_CONFIG.STATUS_CHECK_INTERVAL
): Promise<KBDevboxTypeV2> {
  for (let retries = 0; retries < maxRetries; retries++) {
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
  }
  throw new Error('Timeout waiting for devbox status');
}

function convertResourceConfig(resource: { cpu: number; memory: number }) {
  return {
    cpu: resource.cpu * 1000,
    memory: resource.memory * 1024
  };
}

//check-devbox-pod
async function waitForDevboxReady(
  k8sCustomObjects: any,
  k8sCore: any,
  namespace: string,
  devboxName: string,
  maxRetries = RETRY_CONFIG.READY_CHECK_MAX_RETRIES,
  interval = RETRY_CONFIG.READY_CHECK_INTERVAL
): Promise<boolean> {
  for (let retries = 0; retries < maxRetries; retries++) {
    try {
      const { body: devboxBody } = (await k8sCustomObjects.getNamespacedCustomObject(
        'devbox.sealos.io',
        'v1alpha2',
        namespace,
        'devboxes',
        devboxName
      )) as { body: KBDevboxTypeV2 };

      if (devboxBody.status?.phase === 'Running') {
        const podsResponse = await k8sCore.listNamespacedPod(
          namespace,
          undefined,
          undefined,
          undefined,
          undefined,
          `${devboxKey}=${devboxName}`
        );

        const readyPod = podsResponse.body.items.find(
          (pod: any) =>
            pod.status?.phase === 'Running' &&
            pod.status?.conditions?.some(
              (condition: any) => condition.type === 'Ready' && condition.status === 'True'
            )
        );

        if (readyPod) {
          return true;
        }
      }
    } catch (error) {}

    await sleep(interval);
  }

  return false;
}

//service-manager——ports
class ServiceManager {
  private k8sCore: any;
  private namespace: string;
  private applyYamlList: any;

  constructor(k8sCore: any, namespace: string, applyYamlList: any) {
    this.k8sCore = k8sCore;
    this.namespace = namespace;
    this.applyYamlList = applyYamlList;
  }

  //ensure-service-with-ports:exists-update not-exists-create
  async ensureServiceWithPorts(devboxName: string, ports: any[]): Promise<void> {
    return retryWithBackoff(
      async () => {
        try {
          const serviceResponse = await this.k8sCore.readNamespacedService(
            devboxName,
            this.namespace
          );
          const existingService = serviceResponse.body;

          const existingPortNumbers = new Set(
            (existingService.spec?.ports || []).map((p: any) => p.port)
          );

          const newPorts = ports.filter((port) => !existingPortNumbers.has(port.number));

          if (newPorts.length > 0) {
            await this.k8sCore.patchNamespacedService(
              devboxName,
              this.namespace,
              {
                spec: {
                  ports: [
                    ...(existingService.spec?.ports || []),
                    ...newPorts.map((port) => ({
                      port: port.number,
                      targetPort: port.number,
                      name: `port-${nanoid()}`
                    }))
                  ]
                }
              },
              undefined,
              undefined,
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
        } catch (error: any) {
          if (error.response?.statusCode === 404) {
            await this.createServiceWithAllPorts(devboxName, ports);
          } else {
            throw error;
          }
        }
      },
      RETRY_CONFIG.MAX_RETRIES,
      200,
      `Service management for ${devboxName}`
    );
  }

  private async createServiceWithAllPorts(devboxName: string, ports: any[]): Promise<void> {
    const networkConfig = {
      name: devboxName,
      networks: ports.map((port) => ({
        networkName: `${devboxName}-${nanoid()}`,
        portName: `port-${nanoid()}`,
        port: port.number,
        protocol: resolveProtocol(port.protocol),
        openPublicDomain: port.isPublic || false,
        publicDomain: '',
        domain: port.domain || '',
        customDomain: port.customDomain || '',
        routes: port.routes || []
      }))
    };

    await this.applyYamlList([json2Service(networkConfig)], 'create');
  }

  async getServicePortInfo(
    devboxName: string,
    portNumber: number
  ): Promise<{ portName: string } | null> {
    try {
      const serviceResponse = await this.k8sCore.readNamespacedService(devboxName, this.namespace);
      const existingService = serviceResponse.body;
      const existingPorts = existingService.spec?.ports || [];

      const portInfo = existingPorts.find((p: any) => p.port === portNumber);
      return portInfo ? { portName: portInfo.name } : null;
    } catch (error) {
      return null;
    }
  }
}

class IngressManager {
  private applyYamlList: any;
  private ingressSecret: string;
  private ingressDomain: string;
  private apiClient: any;
  private k8sNetworkingApp: any;
  private namespace: string;

  constructor(
    applyYamlList: any,
    ingressSecret: string,
    ingressDomain: string,
    apiClient: any,
    k8sNetworkingApp: any,
    namespace: string
  ) {
    this.applyYamlList = applyYamlList;
    this.ingressSecret = ingressSecret;
    this.ingressDomain = ingressDomain;
    this.apiClient = apiClient;
    this.k8sNetworkingApp = k8sNetworkingApp;
    this.namespace = namespace;
  }

  async createIngress(
    devboxName: string,
    portConfig: any
  ): Promise<{ networkName: string; publicDomain: string; domain: string }> {
    const networkName = `${devboxName}-${nanoid()}`;
    const generatedPublicDomain = portConfig.publicDomain || `${nanoid()}.${this.ingressDomain}`;

    return retryWithBackoff(
      async () => {
        const networkConfig = {
          name: devboxName,
          networks: [
            {
              networkName,
              portName: `port-${nanoid()}`,
              port: portConfig.number,
              protocol: resolveProtocol(portConfig.protocol),
              openPublicDomain: portConfig.isPublic || false,
              publicDomain: generatedPublicDomain,
              domain: portConfig.domain || '',
              customDomain: portConfig.customDomain || '',
              routes: portConfig.routes || []
            }
          ]
        };

        const validatedNetworkConfig = await validateDevboxNetworkAccess(networkConfig, {
          apiClient: this.apiClient,
          k8sNetworkingApp: this.k8sNetworkingApp,
          namespace: this.namespace,
          ingressDomain: this.ingressDomain,
          customDomainMode: process.env.CUSTOM_DOMAIN_MODE,
          customDomainCertificateSecretName: process.env.CUSTOM_DOMAIN_CERTIFICATE_SECRET_NAME,
          customPublicDomainPrefixEnabled: process.env.CUSTOM_PUBLIC_DOMAIN_PREFIX_ENABLED,
          devboxName
        });
        const ingressYaml = json2Ingress(validatedNetworkConfig, this.ingressSecret);
        await this.applyYamlList([ingressYaml], 'create');

        return {
          networkName,
          publicDomain: validatedNetworkConfig.networks[0]?.publicDomain || generatedPublicDomain,
          domain: validatedNetworkConfig.networks[0]?.domain || portConfig.domain || ''
        };
      },
      RETRY_CONFIG.MAX_RETRIES,
      200,
      `Ingress creation for ${devboxName}:${portConfig.number}`
    );
  }
}

//create-ports-and-networks
async function createPortsAndNetworks(
  ports: CreatePortInput[],
  devboxName: string,
  namespace: string,
  k8sCore: any,
  apiClient: any,
  k8sNetworkingApp: any,
  applyYamlList: any
) {
  if (!ports.length) {
    return [];
  }

  const { INGRESS_SECRET, INGRESS_DOMAIN } = process.env;
  const serviceManager = new ServiceManager(k8sCore, namespace, applyYamlList);
  const ingressManager = INGRESS_SECRET
    ? new IngressManager(
        applyYamlList,
        INGRESS_SECRET,
        INGRESS_DOMAIN!,
        apiClient,
        k8sNetworkingApp,
        namespace
      )
    : null;

  try {
    await serviceManager.ensureServiceWithPorts(devboxName, ports);

    const portResults = await Promise.allSettled(
      ports.map(async (portConfig) => {
        const servicePortInfo = await serviceManager.getServicePortInfo(
          devboxName,
          portConfig.number
        );
        const portName = servicePortInfo?.portName || `port-${nanoid()}`;

        let networkName = '';
        let publicDomain = '';
        let domain = portConfig.domain || '';

        if (portConfig.isPublic && ingressManager) {
          const ingressResult = await ingressManager.createIngress(devboxName, portConfig);
          networkName = ingressResult.networkName;
          publicDomain = ingressResult.publicDomain;
          domain = ingressResult.domain;
        }

        return {
          portName,
          number: portConfig.number,
          protocol: portConfig.protocol || 'http',
          networkName,
          isPublic: portConfig.isPublic || false,
          publicDomain: portConfig.isPublic && publicDomain ? publicDomain : '',
          domain,
          customDomain: portConfig.customDomain || '',
          routes: portConfig.routes || [],
          serviceName: devboxName,
          privateAddress: `http://${devboxName}.${namespace}:${portConfig.number}`
        };
      })
    );

    return portResults.map((result, index) => {
      const portConfig = ports[index];

      if (result.status === 'fulfilled') {
        return result.value;
      }

      return {
        portName: `port-${portConfig.number}-failed`,
        number: portConfig.number,
        protocol: portConfig.protocol || 'http',
        networkName: '',
        isPublic: portConfig.isPublic || false,
        publicDomain: '',
        domain: portConfig.domain || '',
        customDomain: portConfig.customDomain || '',
        routes: portConfig.routes || [],
        serviceName: devboxName,
        privateAddress: `http://${devboxName}.${namespace}:${portConfig.number}`,
        error: result.reason?.message || 'Unknown error'
      };
    });
  } catch (error: any) {
    return ports.map((portConfig) => ({
      portName: `port-${portConfig.number}-failed`,
      number: portConfig.number,
      protocol: portConfig.protocol || 'http',
      networkName: '',
      isPublic: portConfig.isPublic || false,
      publicDomain: '',
      domain: portConfig.domain || '',
      customDomain: portConfig.customDomain || '',
      routes: portConfig.routes || [],
      serviceName: devboxName,
      privateAddress: `http://${devboxName}.${namespace}:${portConfig.number}`,
      error: `Service creation failed: ${error.message}`
    }));
  }
}

//handle-autostart
async function handleAutostart(
  devboxName: string,
  namespace: string,
  devboxUID: string,
  applyYamlList: any,
  execCommand?: string
): Promise<boolean> {
  try {
    //1.generate-rbac-and-job-yamls
    const rbacJobYamls = generateDevboxRbacAndJob({
      devboxName,
      devboxNamespace: namespace,
      devboxUID,
      execCommand
    });

    //2.apply-rbac-and-job-yamls
    await applyYamlList(rbacJobYamls, 'create');
    return true;
  } catch (error) {
    console.error('Failed to create autostart resources:', error);
    return false;
  }
}

type PortResult = {
  portName: string;
  number: number;
  protocol: string;
  networkName: string;
  isPublic: boolean;
  publicDomain: string;
  domain: string;
  customDomain: string;
  routes: any[];
  serviceName: string;
  privateAddress: string;
  error?: string;
};

type CreatePortInput = {
  number: number;
  protocol?: string;
  isPublic?: boolean;
  publicDomain?: string;
  domain?: string;
  customDomain?: string;
  routes?: any[];
};

const prepareAndValidateCreatePorts = async (
  ports: CreatePortInput[],
  devboxName: string,
  namespace: string,
  apiClient: any,
  k8sNetworkingApp: any
) => {
  const { INGRESS_SECRET, INGRESS_DOMAIN } = process.env;
  if (!ports.length || !INGRESS_SECRET) return ports;

  const preparedPorts = ports.map((port) =>
    port.isPublic
      ? {
          ...port,
          publicDomain: port.publicDomain || `${nanoid()}.${INGRESS_DOMAIN}`
        }
      : port
  );
  const publicNetworks = preparedPorts
    .filter((port) => port.isPublic)
    .map((port) => ({
      networkName: '',
      portName: '',
      port: port.number,
      protocol: resolveProtocol(port.protocol),
      openPublicDomain: true,
      publicDomain: port.publicDomain || '',
      domain: port.domain || '',
      customDomain: port.customDomain || '',
      routes: port.routes || []
    }));

  if (publicNetworks.length > 0) {
    await validateDevboxNetworkAccess(
      {
        name: devboxName,
        networks: publicNetworks
      },
      {
        apiClient,
        k8sNetworkingApp,
        namespace,
        ingressDomain: INGRESS_DOMAIN,
        customDomainMode: process.env.CUSTOM_DOMAIN_MODE,
        customDomainCertificateSecretName: process.env.CUSTOM_DOMAIN_CERTIFICATE_SECRET_NAME,
        customPublicDomainPrefixEnabled: process.env.CUSTOM_PUBLIC_DOMAIN_PREFIX_ENABLED,
        devboxName
      }
    );
  }

  return preparedPorts;
};

function buildPortResponseData(
  createdPorts: PortResult[],
  adaptedData: any,
  base64PrivateKey: string,
  userName: string,
  workingDir: string,
  domain: string | undefined,
  autostartSuccess: boolean | undefined
) {
  const failedPorts = createdPorts.filter(
    (port): port is PortResult & { error: string } => !!port.error
  );
  const successfulPorts = createdPorts.filter((port) => !port.error);

  return {
    name: adaptedData.name,
    sshPort: adaptedData.sshPort,
    base64PrivateKey,
    userName,
    workingDir,
    domain,
    ports: createdPorts,
    ...(autostartSuccess !== undefined && { autostarted: autostartSuccess }),
    ...(failedPorts.length > 0 && {
      portErrors: failedPorts.map((p) => ({ port: p.number, error: p.error }))
    }),
    summary: {
      totalPorts: createdPorts.length,
      successfulPorts: successfulPorts.length,
      failedPorts: failedPorts.length
    }
  };
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const validationResult = RequestSchema.safeParse(body);

    if (!validationResult.success) {
      return sendValidationError(validationResult.error, 'Invalid request body');
    }

    const devboxForm = validationResult.data;
    const { apiClient, applyYamlList, k8sCustomObjects, namespace, k8sCore, k8sNetworkingApp } =
      await getK8s({
        kubeconfig: await authSession(req.headers)
      });

    const { body: devboxListBody } = (await k8sCustomObjects.listNamespacedCustomObject(
      'devbox.sealos.io',
      'v1alpha2',
      namespace,
      'devboxes'
    )) as { body: { items: KBDevboxTypeV2[] } };

    const existingDevbox = devboxListBody?.items?.find(
      (item) => item.metadata.name === devboxForm.name
    );
    if (existingDevbox) {
      const availability = await waitForDeletingDevboxBeforeCreate(
        k8sCustomObjects,
        namespace,
        devboxForm.name,
        { existingDevbox }
      );

      if (availability === 'deleting-timeout') {
        return sendError({
          status: 500,
          type: ErrorType.OPERATION_ERROR,
          code: ErrorCode.OPERATION_FAILED,
          message:
            'Devbox deletion is still in progress. Please refresh and try again in a few seconds.'
        });
      }

      if (availability !== 'available') {
        return sendError({
          status: 409,
          type: ErrorType.RESOURCE_ERROR,
          code: ErrorCode.ALREADY_EXISTS,
          message: 'Devbox already exists'
        });
      }
    }

    const regionUid = getRegionUid();

    const template = await devboxDB.template.findFirst({
      where: {
        isDeleted: false,
        templateRepository: {
          isDeleted: false,
          regionUid,
          isPublic: true,
          iconId: devboxForm.runtime,
          templateRepositoryTags: {
            some: {
              tag: {
                type: 'OFFICIAL_CONTENT'
              }
            }
          }
        }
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
    });

    if (!template) {
      return sendError({
        status: 404,
        type: ErrorType.RESOURCE_ERROR,
        code: ErrorCode.NOT_FOUND,
        message: `Runtime '${devboxForm.runtime}' not found or not available`
      });
    }

    // Parse template config to get default ports
    const templateConfig = parseTemplateConfig(template.config);
    let finalPorts: CreatePortInput[] = devboxForm.ports || [];

    // If user didn't specify ports, use template's default appPorts
    if (!devboxForm.ports || devboxForm.ports.length === 0) {
      if (templateConfig.appPorts && templateConfig.appPorts.length > 0) {
        finalPorts = templateConfig.appPorts.map((appPort: any) => ({
          number: appPort.port,
          protocol: appPort.protocol?.toLowerCase() || 'http',
          isPublic: true // Default to public for template ports
        }));
      }
    }
    finalPorts = await prepareAndValidateCreatePorts(
      finalPorts,
      devboxForm.name,
      namespace,
      apiClient,
      k8sNetworkingApp
    );

    const resourceConfig = convertResourceConfig(devboxForm.quota);
    const { DEVBOX_AFFINITY_ENABLE, STORAGE_LIMIT, GPU_SCHEDULER_MODE, DEVBOX_RUNTIME_CLASS_NAME } =
      process.env;
    const devbox = json2Devbox(
      {
        ...devboxForm,
        ...resourceConfig,
        templateConfig: template.config,
        image: template.image,
        templateUid: template.uid,
        networks: [],
        env: devboxForm.env || []
      },
      DEVBOX_AFFINITY_ENABLE,
      STORAGE_LIMIT,
      GPU_SCHEDULER_MODE,
      DEVBOX_RUNTIME_CLASS_NAME
    );

    await Promise.all([
      applyYamlList([devbox], 'create'),
      finalPorts?.length
        ? createPortsAndNetworks(
            finalPorts,
            devboxForm.name,
            namespace,
            k8sCore,
            apiClient,
            k8sNetworkingApp,
            applyYamlList
          )
        : Promise.resolve([])
    ]);

    // Return 202 Accepted immediately — devbox creation is async, poll GET /devbox/{name} for status
    return NextResponse.json({ name: devboxForm.name, status: 'creating' }, { status: 202 });
  } catch (err: any) {
    return sendNetworkAccessError(err);
  }
}

export async function GET(req: NextRequest) {
  try {
    const { k8sCustomObjects, namespace } = await getK8s({
      kubeconfig: await authSession(req.headers)
    });
    //1.Kubernetes get DevBox-list
    const devboxResponse = await k8sCustomObjects.listNamespacedCustomObject(
      'devbox.sealos.io',
      'v1alpha2',
      namespace,
      'devboxes'
    );

    const devboxBody = devboxResponse.body as { items: KBDevboxTypeV2[] };
    //2.get-template-uid
    const uidList = collectValidTemplateIDs(devboxBody.items.map((item) => item.spec.templateID));
    //3.uid to database search template
    const templateResultList = await devboxDB.template.findMany({
      where: {
        uid: {
          in: uidList
        }
      },
      select: {
        uid: true,
        templateRepository: {
          select: {
            iconId: true
          }
        }
      }
    });

    const templateMap = new Map(
      templateResultList.map((template) => [template.uid, template.templateRepository.iconId])
    );

    const data = devboxBody.items
      .map((item) => {
        const runtime = templateMap.get(item.spec.templateID) || CUSTOM_RUNTIME_ICON_ID;

        return {
          name: item.metadata.name,
          uid: item.metadata.uid,
          resourceType: 'devbox' as const,
          runtime,
          status: (item.status?.phase || 'pending').toLowerCase(),
          quota: {
            cpu: cpuFormatToM(item.spec.resource.cpu) / 1000,
            memory: memoryFormatToMi(item.spec.resource.memory) / 1024
          }
        };
      });

    return NextResponse.json(data);
  } catch (err: any) {
    return sendError({
      status: 500,
      type: ErrorType.INTERNAL_ERROR,
      code: ErrorCode.INTERNAL_ERROR,
      message: err?.message || 'Internal server error'
    });
  }
}
