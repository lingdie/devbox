import { useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { toast } from 'sonner';
import { useQuery } from '@tanstack/react-query';
import { useTranslations } from 'next-intl';
import { Plus, Route, Trash2 } from 'lucide-react';
import { useFieldArray, useFormContext, useWatch } from 'react-hook-form';

import { getBackendServices } from '@/api/devbox';
import { checkPublicDomain } from '@/api/platform';
import { nanoid } from '@/utils/tools';
import { useEnvStore } from '@/stores/env';
import { useConfirm } from '@/hooks/useConfirm';
import { ProtocolList } from '@/constants/devbox';
import { isManagedWebIDEPort, isReservedWebIDEPort } from '@/utils/webidePort';
import {
  DevboxEditTypeV2,
  DevboxRouteBackendServiceOption,
  ProtocolType
} from '@/types/devbox';
import {
  getPublicDomainCheckConflictOwner,
  checkPublicDomainPrefixLocalStatus,
  getPublicDomainCheckErrorCode,
  getPublicDomainHost,
  getPublicDomainPrefix,
  normalizePublicDomainReservedPrefixes,
  validatePublicDomainPrefix
} from '@/utils/publicDomain';

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@labring/sealos-ui/select';
import { Input } from '@labring/sealos-ui/input';
import { Switch } from '@labring/sealos-ui/switch';
import { Button } from '@labring/sealos-ui/button';
import { Separator } from '@labring/sealos-ui/separator';

export type CustomAccessModalParams = {
  networkIndex: number;
  rowKey: string;
  publicDomain: string;
  customDomain: string;
};

export type RouteRulesDrawerParams = {
  networkIndex: number;
  serviceName: string;
  port: number;
  routes?: DevboxEditTypeV2['networks'][number]['routes'];
};

const getBackendServiceValue = (serviceName = '', servicePort?: number) =>
  `${serviceName}:${servicePort || ''}`;

const getNetworkRowKey = (
  network?: Partial<DevboxEditTypeV2['networks'][number]>,
  fallback = ''
) => network?.portName || network?.networkName || fallback;

type PublicDomainPrefixStatus = {
  state: 'checking' | 'available' | 'invalid' | 'duplicate' | 'conflict' | 'error';
  message: string;
};

const CustomAccessDrawer = dynamic(() => import('@/components/drawers/CustomAccessDrawer'));
const RouteRulesDrawer = dynamic(() => import('@/components/drawers/RouteRulesDrawer'));

export default function Network({
  isEdit
}: React.HTMLAttributes<HTMLDivElement> & { isEdit: boolean }) {
  const { register, getValues, setValue, control } = useFormContext<DevboxEditTypeV2>();
  const [customAccessModalData, setCustomAccessModalData] = useState<CustomAccessModalParams>();
  const [routeRulesDrawerData, setRouteRulesDrawerData] = useState<RouteRulesDrawerParams>();
  const [publicDomainPrefixStatus, setPublicDomainPrefixStatus] = useState<
    Record<string, PublicDomainPrefixStatus | undefined>
  >({});
  const publicDomainPrefixTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const publicDomainPrefixRequestSeqRef = useRef<Record<string, number>>({});
  const { env } = useEnvStore();
  const t = useTranslations();
  const isPublicDomainPrefixEnabled = env.customPublicDomainPrefixEnabled === 'true';
  const reservedPublicDomainPrefixes = normalizePublicDomainReservedPrefixes(
    env.publicDomainReservedPrefixes
  );
  const backendServicesQuery = useQuery(['devbox-backend-services'], getBackendServices, {
    staleTime: 30000,
    retry: false
  });

  const {
    fields: networks,
    update: updateNetworks,
    append: _appendNetworks,
    remove: removeNetworks
  } = useFieldArray({
    control,
    name: 'networks'
  });
  const watchedNetworks = useWatch({
    control,
    name: 'networks'
  });

  const getNextPublicDomain = (network: DevboxEditTypeV2['networks'][number]) => {
    if (!isPublicDomainPrefixEnabled) {
      return {
        publicDomain: network.publicDomain || `${nanoid()}.${env.ingressDomain}`,
        domain: network.domain
      };
    }

    return {
      publicDomain: getPublicDomainPrefix(network, env.ingressDomain) || nanoid(),
      domain: network.domain || env.ingressDomain
    };
  };

  useEffect(() => {
    const timers = publicDomainPrefixTimersRef.current;
    return () => {
      Object.values(timers).forEach((timer) => clearTimeout(timer));
    };
  }, []);

  const clearPublicDomainPrefixStatus = (rowKey: string) => {
    const timer = publicDomainPrefixTimersRef.current[rowKey];
    if (timer) {
      clearTimeout(timer);
      delete publicDomainPrefixTimersRef.current[rowKey];
    }
    publicDomainPrefixRequestSeqRef.current[rowKey] =
      (publicDomainPrefixRequestSeqRef.current[rowKey] || 0) + 1;
    setPublicDomainPrefixStatus((current) => {
      if (!current[rowKey]) return current;
      const next = { ...current };
      delete next[rowKey];
      return next;
    });
  };

  const setPrefixStatus = (rowKey: string, status: PublicDomainPrefixStatus) => {
    setPublicDomainPrefixStatus((current) => ({
      ...current,
      [rowKey]: status
    }));
  };

  const runPublicDomainPrefixCheck = async ({
    rowKey,
    index,
    prefix,
    domain
  }: {
    rowKey: string;
    index: number;
    prefix: string;
    domain: string;
  }) => {
    const requestSeq = (publicDomainPrefixRequestSeqRef.current[rowKey] || 0) + 1;
    publicDomainPrefixRequestSeqRef.current[rowKey] = requestSeq;

    const currentNetworks = getValues('networks');
    const resolvedIndex = currentNetworks.findIndex(
      (network) => getNetworkRowKey(network) === rowKey
    );
    const currentIndex = resolvedIndex >= 0 ? resolvedIndex : index;
    const currentNetwork = currentNetworks[currentIndex];
    const currentRowKey = getNetworkRowKey(currentNetwork);

    if (
      !isPublicDomainPrefixEnabled ||
      !currentNetwork?.openPublicDomain ||
      currentNetwork.customDomain ||
      (!!currentRowKey && currentRowKey !== rowKey)
    ) {
      clearPublicDomainPrefixStatus(rowKey);
      return;
    }

    const targetDomain = env.ingressDomain || domain;
    const localStatus = checkPublicDomainPrefixLocalStatus({
      networks: currentNetworks,
      index: currentIndex,
      prefix,
      domain: targetDomain,
      fallbackDomain: env.ingressDomain,
      reservedPrefixes: reservedPublicDomainPrefixes
    });
    const host = localStatus.host;

    if (!localStatus.valid) {
      setPrefixStatus(rowKey, {
        state: localStatus.reason === 'duplicate' ? 'duplicate' : 'invalid',
        message:
          localStatus.reason === 'duplicate'
            ? t('public_domain_prefix_duplicated_in_form', { host: localStatus.host })
            : localStatus.reason === 'reserved'
              ? t('public_domain_prefix_reserved', { prefix: localStatus.value })
              : t('public_domain_prefix_invalid')
      });
      return;
    }

    setPrefixStatus(rowKey, {
      state: 'checking',
      message: t('public_domain_prefix_checking', { host })
    });

    try {
      await checkPublicDomain({
        prefix: localStatus.value,
        domain: targetDomain,
        devboxName: getValues('name'),
        networkName: currentNetwork.networkName
      });

      if (publicDomainPrefixRequestSeqRef.current[rowKey] !== requestSeq) return;

      setPrefixStatus(rowKey, {
        state: 'available',
        message: t('public_domain_prefix_available', { host })
      });
    } catch (error: any) {
      if (publicDomainPrefixRequestSeqRef.current[rowKey] !== requestSeq) return;

      const errorCode = getPublicDomainCheckErrorCode(error);
      if (errorCode === 'PUBLIC_DOMAIN_CONFLICT') {
        const conflictOwner = getPublicDomainCheckConflictOwner(error);
        setPrefixStatus(rowKey, {
          state: 'conflict',
          message:
            conflictOwner?.displayType && conflictOwner?.displayName
              ? t('public_domain_prefix_conflict_owner', {
                  type: conflictOwner.displayType,
                  name: conflictOwner.displayName
                })
              : t('public_domain_prefix_conflict')
        });
        return;
      }

      if (errorCode === 'RESERVED_PUBLIC_DOMAIN') {
        setPrefixStatus(rowKey, {
          state: 'invalid',
          message: t('public_domain_prefix_reserved', { prefix: localStatus.value })
        });
        return;
      }

      if (errorCode === 'INVALID_PUBLIC_DOMAIN') {
        setPrefixStatus(rowKey, {
          state: 'invalid',
          message: t('public_domain_prefix_invalid')
        });
        return;
      }

      setPrefixStatus(rowKey, {
        state: 'error',
        message: t('public_domain_prefix_check_failed')
      });
    }
  };

  const queuePublicDomainPrefixCheck = ({
    rowKey,
    index,
    prefix,
    domain,
    delay = 600
  }: {
    rowKey: string;
    index: number;
    prefix: string;
    domain: string;
    delay?: number;
  }) => {
    const timer = publicDomainPrefixTimersRef.current[rowKey];
    if (timer) {
      clearTimeout(timer);
    }
    publicDomainPrefixRequestSeqRef.current[rowKey] =
      (publicDomainPrefixRequestSeqRef.current[rowKey] || 0) + 1;

    publicDomainPrefixTimersRef.current[rowKey] = setTimeout(() => {
      void runPublicDomainPrefixCheck({
        rowKey,
        index,
        prefix,
        domain
      });
    }, delay);
  };

  const { openConfirm: openDeletePortConfirm, ConfirmChild: DeletePortConfirmChild } = useConfirm({
    title: 'delete_port',
    content: 'delete_port_prompt',
    confirmText: 'confirm_delete',
    confirmButtonVariant: 'destructive'
  });

  const appendNetworks = () => {
    const currentNetworks = getValues('networks');
    const config = getValues('templateConfig');
    const parsedConfig = JSON.parse(config as string) as {
      appPorts: [{ port: number; name: string; protocol: string }];
    };

    // Get default ports from template config
    const defaultPorts = parsedConfig.appPorts.map((port) => port.port);

    // If no ports exist, use the first unused default port
    if (currentNetworks.length === 0) {
      _appendNetworks({
        networkName: '',
        portName: nanoid(),
        port: defaultPorts[0] || 3000, // Fallback to 3000 if no default ports
        protocol: 'HTTP' as ProtocolType,
        openPublicDomain: false,
        publicDomain: '',
        customDomain: ''
      });
      return;
    }

    // Get all used ports
    const usedPorts = new Set(currentNetworks.map((network) => network.port));

    // Try to find an unused default port first
    const unusedDefaultPort = defaultPorts.find((port) => !usedPorts.has(port));
    if (unusedDefaultPort) {
      _appendNetworks({
        networkName: '',
        portName: nanoid(),
        port: unusedDefaultPort,
        protocol: 'HTTP' as ProtocolType,
        openPublicDomain: false,
        publicDomain: '',
        customDomain: ''
      });
      return;
    }

    // If all default ports are used, increment from the last port
    const lastPort = currentNetworks[currentNetworks.length - 1].port;
    _appendNetworks({
      networkName: '',
      portName: nanoid(),
      port: lastPort + 1,
      protocol: 'HTTP' as ProtocolType,
      openPublicDomain: false,
      publicDomain: '',
      customDomain: ''
    });
  };

  const getRouteBackendServiceOptions = (): DevboxRouteBackendServiceOption[] => {
    const currentForm = getValues();
    const currentServiceName = currentForm.name?.trim();
    const currentServiceOptions = currentForm.networks
      .map((network) => ({
        label: `${currentServiceName}:${network.port}`,
        value: getBackendServiceValue(currentServiceName, Number(network.port)),
        serviceName: currentServiceName,
        servicePort: Number(network.port)
      }))
      .filter(
        (option) =>
          option.serviceName &&
          Number.isFinite(option.servicePort) &&
          option.servicePort >= 1 &&
          option.servicePort <= 65535
      );

    const backendServiceOptions =
      backendServicesQuery.data?.flatMap((service) =>
        service.ports.map((port) => ({
          label: `${service.name}:${port.port}`,
          value: getBackendServiceValue(service.name, port.port),
          serviceName: service.name,
          servicePort: port.port
        }))
      ) || [];

    return [...currentServiceOptions, ...backendServiceOptions].filter(
      (option, index, list) => list.findIndex((item) => item.value === option.value) === index
    );
  };

  return (
    <>
      <div
        className="flex flex-col gap-6 rounded-2xl border border-zinc-200 bg-white p-8"
        id="network"
      >
        <span className="text-lg/7 font-medium">{t('Network Settings')}</span>
        <div className="flex flex-col items-start gap-3">
          {/* Add Port Button when no port */}
          {networks.length === 0 && <AppendNetworksButton onClick={() => appendNetworks()} />}
          {/* Port List */}
          {networks.map((field, i) => {
            const network = watchedNetworks?.[i] || field;
            const isManagedWebIDEPortConfig = isManagedWebIDEPort({
              enableWebideFeature: env.enableWebideFeature,
              port: network.port,
              portName: network.portName,
              webIdePort: env.webIdePort
            });
            const publicDomainHost = getPublicDomainHost(network, env.ingressDomain);
            const displayAddress = network.customDomain || publicDomainHost || network.publicDomain;
            const publicDomainPrefix = getPublicDomainPrefix(network, env.ingressDomain);
            const publicDomainSuffix = env.ingressDomain || network.domain || '';
            const rowKey = getNetworkRowKey(network, field.id);
            const prefixStatus = publicDomainPrefixStatus[rowKey];
            const shouldShowPrefixStatus =
              isPublicDomainPrefixEnabled &&
              network.openPublicDomain &&
              !network.customDomain &&
              !isManagedWebIDEPortConfig &&
              prefixStatus;
            return (
              <div key={field.id} className="flex w-full flex-col gap-3">
                <div className="guide-network-configuration flex w-full items-start gap-4">
                  {/* left part */}
                  <div className="flex flex-shrink-0 items-start gap-8">
                    {/* container port */}
                    <div className="flex flex-col gap-3">
                      <span className="text-sm font-medium text-foreground">
                        {t('Container Port')}
                      </span>
                      <Input
                        className="h-10 w-[6.25rem]"
                        type="number"
                        min={1}
                        max={65535}
                        disabled={isManagedWebIDEPortConfig}
                        {...register(`networks.${i}.port`, {
                          valueAsNumber: true,
                          min: {
                            value: 1,
                            message: t('The minimum exposed port is 1')
                          },
                          max: {
                            value: 65535,
                            message: t('The maximum number of exposed ports is 65535')
                          },
                          validate: {
                            repeatPort: (value) => {
                              const ports = getValues('networks').map((network, index) => ({
                                port: network.port,
                                index
                              }));
                              const isDuplicate = ports.some(
                                (item) => item.port === value && item.index !== i
                              );
                              return !isDuplicate || t('The port number cannot be repeated');
                            },
                            reservedPort: (value) => {
                              if (
                                isReservedWebIDEPort({
                                  enableWebideFeature: env.enableWebideFeature,
                                  port: value,
                                  portName: network.portName,
                                  webIdePort: env.webIdePort
                                })
                              ) {
                                return t('port_reserved', { port: env.webIdePort });
                              }
                              return true;
                            }
                          }
                        })}
                      />
                    </div>
                    {/* open public access */}
                    <div className="flex flex-col gap-3">
                      <span className="text-sm font-medium text-foreground">
                        {t('Open Public Access')}
                      </span>
                      <div className="flex h-10 items-center justify-between gap-5">
                        <div className="flex items-center gap-2">
                          <Switch
                            className="driver-deploy-network-switch"
                            id={`openPublicDomain-${i}`}
                            checked={!!network.openPublicDomain}
                            disabled={isManagedWebIDEPortConfig}
                            onCheckedChange={(checked) => {
                              const devboxName = getValues('name');
                              if (!devboxName) {
                                toast.error(t('Please enter the devbox name first'));
                                return;
                              }
                              const nextPublicDomain = getNextPublicDomain(network);
                              updateNetworks(i, {
                                ...getValues('networks')[i],
                                networkName: network.networkName || `${devboxName}-${nanoid()}`,
                                protocol: network.protocol || ('HTTP' as ProtocolType),
                                openPublicDomain: checked,
                                ...nextPublicDomain
                              });
                              if (checked && isPublicDomainPrefixEnabled && !network.customDomain) {
                                queuePublicDomainPrefixCheck({
                                  rowKey,
                                  index: i,
                                  prefix: nextPublicDomain.publicDomain,
                                  domain: nextPublicDomain.domain || env.ingressDomain
                                });
                              } else {
                                clearPublicDomainPrefixStatus(rowKey);
                              }
                            }}
                          />
                        </div>
                        {network.openPublicDomain && (
                          <div className="flex items-center">
                            <Select
                              value={network.protocol}
                              disabled={isManagedWebIDEPortConfig}
                              onValueChange={(val: ProtocolType) => {
                                updateNetworks(i, {
                                  ...getValues('networks')[i],
                                  protocol: val
                                });
                              }}
                            >
                              <SelectTrigger className="w-[6.75rem] rounded-r-none">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {ProtocolList.map((protocol) => (
                                  <SelectItem key={protocol.value} value={protocol.value}>
                                    {protocol.label}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            <div className="flex h-10 min-w-0 flex-shrink-0 flex-grow items-center overflow-hidden rounded-r-md border border-l-0 bg-white">
                              {isPublicDomainPrefixEnabled && !network.customDomain ? (
                                <div className="flex min-w-64 flex-1 items-stretch self-stretch">
                                  <Input
                                    value={publicDomainPrefix}
                                    className="h-full w-40 rounded-none border-0 bg-transparent px-3 focus-visible:ring-0 focus-visible:ring-offset-0"
                                    disabled={isManagedWebIDEPortConfig}
                                    onBlur={() => {
                                      const result = validatePublicDomainPrefix(
                                        publicDomainPrefix,
                                        reservedPublicDomainPrefixes
                                      );
                                      if (result.valid) {
                                        setValue(`networks.${i}.publicDomain`, result.value, {
                                          shouldDirty: true,
                                          shouldValidate: false
                                        });
                                      }
                                      queuePublicDomainPrefixCheck({
                                        rowKey,
                                        index: i,
                                        prefix: result.valid ? result.value : publicDomainPrefix,
                                        domain: publicDomainSuffix,
                                        delay: 0
                                      });
                                    }}
                                    onChange={(event) => {
                                      const nextPrefix = event.target.value;
                                      setValue(`networks.${i}.publicDomain`, nextPrefix, {
                                        shouldDirty: true,
                                        shouldValidate: false
                                      });
                                      setValue(`networks.${i}.domain`, publicDomainSuffix, {
                                        shouldDirty: true,
                                        shouldValidate: false
                                      });
                                      queuePublicDomainPrefixCheck({
                                        rowKey,
                                        index: i,
                                        prefix: nextPrefix,
                                        domain: publicDomainSuffix
                                      });
                                    }}
                                  />
                                  <div className="flex h-full items-center border-l px-3 text-sm text-muted-foreground">
                                    .{publicDomainSuffix}
                                  </div>
                                </div>
                              ) : (
                                <div className="min-w-64 flex-1 truncate px-3 text-sm/5 text-muted-foreground select-all">
                                  {displayAddress}
                                </div>
                              )}
                              <Button
                                variant="ghost"
                                className="mx-1 h-8 gap-1.5 px-2 text-sm/5 whitespace-nowrap text-neutral-600 hover:bg-zinc-50 hover:text-blue-700"
                                disabled={isManagedWebIDEPortConfig}
                                onClick={() => {
                                  const currentNetwork = getValues('networks')[i];
                                  const targetServiceName = getValues('name')?.trim();
                                  const targetServicePort = Number(currentNetwork?.port);

                                  if (!targetServiceName) {
                                    toast.error(t('route_rules_need_target_service'));
                                    return;
                                  }
                                  if (
                                    !Number.isFinite(targetServicePort) ||
                                    targetServicePort < 1 ||
                                    targetServicePort > 65535
                                  ) {
                                    toast.error(t('route_rules_need_valid_port'));
                                    return;
                                  }
                                  setRouteRulesDrawerData({
                                    networkIndex: i,
                                    serviceName: targetServiceName,
                                    port: targetServicePort,
                                    routes: currentNetwork?.routes
                                  });
                                }}
                              >
                                <Route className="h-4 w-4" />
                                {t('configure_route_rules')}
                              </Button>
                              <Button
                                variant="ghost"
                                className="mr-2 cursor-pointer text-sm/5 whitespace-nowrap text-blue-600 hover:bg-zinc-50 hover:text-blue-700"
                                disabled={isManagedWebIDEPortConfig}
                                onClick={() =>
                                  setCustomAccessModalData({
                                    networkIndex: i,
                                    rowKey,
                                    publicDomain: publicDomainHost,
                                    customDomain: network.customDomain!
                                  })
                                }
                              >
                                {t('Custom Domain')}
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                      {shouldShowPrefixStatus && prefixStatus && (
                        <div
                          aria-live="polite"
                          className={`max-w-[42rem] break-all text-xs/5 ${
                            prefixStatus.state === 'available'
                              ? 'text-emerald-600'
                              : prefixStatus.state === 'checking'
                                ? 'text-muted-foreground'
                                : 'text-red-600'
                          }`}
                        >
                          {prefixStatus.message}
                        </div>
                      )}
                    </div>
                  </div>
                  {/* trash button  */}
                  {networks.length >= 1 && (
                    <div className="pt-8">
                      <Button
                        variant="outline"
                        size="icon"
                        className="h-9 w-9 bg-white text-neutral-500 hover:border-red-200 hover:bg-red-50 hover:text-red-600"
                        disabled={isManagedWebIDEPortConfig}
                        onClick={() =>
                          openDeletePortConfirm(() => {
                            clearPublicDomainPrefixStatus(rowKey);
                            removeNetworks(i);
                          })()
                        }
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  )}
                </div>
                <Separator />
                {/* Add Port Button when last port */}
                {i === networks.length - 1 && networks.length < 15 && (
                  <AppendNetworksButton onClick={() => appendNetworks()} />
                )}
              </div>
            );
          })}
        </div>
      </div>
      {!!customAccessModalData && (
        <CustomAccessDrawer
          {...customAccessModalData}
          onClose={() => setCustomAccessModalData(undefined)}
          onSuccess={(e) => {
            const i = customAccessModalData.networkIndex;
            if (i === -1) return;
            updateNetworks(i, {
              ...getValues('networks')[i],
              customDomain: e
            });
            clearPublicDomainPrefixStatus(customAccessModalData.rowKey);
            setCustomAccessModalData(undefined);
          }}
        />
      )}
      {!!routeRulesDrawerData && (
        <RouteRulesDrawer
          serviceName={routeRulesDrawerData.serviceName}
          port={routeRulesDrawerData.port}
          serviceOptions={getRouteBackendServiceOptions()}
          routes={routeRulesDrawerData.routes}
          onClose={() => setRouteRulesDrawerData(undefined)}
          onSave={(routes) => {
            const i = routeRulesDrawerData.networkIndex;
            updateNetworks(i, {
              ...getValues('networks')[i],
              routes
            });
          }}
        />
      )}
      <DeletePortConfirmChild />
    </>
  );
}

const AppendNetworksButton = ({ ...props }: React.ComponentPropsWithoutRef<typeof Button>) => {
  const t = useTranslations();
  return (
    <Button className="w-[6.25rem] rounded-lg bg-white" variant="outline" {...props}>
      <Plus className="h-4 w-4 text-neutral-500" />
      {t('Add Port')}
    </Button>
  );
};
