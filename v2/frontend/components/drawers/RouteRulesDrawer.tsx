import { useMemo, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerFooter
} from '@labring/sealos-ui/drawer';
import { Button } from '@labring/sealos-ui/button';
import { Input } from '@labring/sealos-ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@labring/sealos-ui/select';

import type {
  DevboxNetworkRouteType,
  DevboxRouteBackendServiceOption,
  NetworkRoutePathType
} from '@/types/devbox';
import {
  createDefaultNetworkRoute,
  getDuplicateRouteIdentity,
  normalizeDevboxNetworkRoutes,
  normalizeNetworkRoutePath,
  normalizeNetworkRoutePathType
} from '@/utils/networkRoutes';

export type RouteRulesDrawerParams = {
  serviceName: string;
  port: number;
  serviceOptions: DevboxRouteBackendServiceOption[];
  routes?: DevboxNetworkRouteType[];
};

const pathTypeOptions: Array<{ labelKey: string; value: NetworkRoutePathType }> = [
  { labelKey: 'route_match_prefix', value: 'Prefix' },
  { labelKey: 'route_match_exact', value: 'Exact' },
  { labelKey: 'route_match_implementation_specific', value: 'ImplementationSpecific' }
];

const getBackendServiceValue = (serviceName = '', servicePort?: number) =>
  `${serviceName}:${servicePort || ''}`;

const parseBackendServiceValue = (
  value: string
): Pick<DevboxNetworkRouteType, 'serviceName' | 'servicePort'> => {
  const [serviceName, servicePort] = value.split(':');

  return {
    serviceName,
    servicePort: Number(servicePort) || undefined
  };
};

const RouteRulesDrawer = ({
  serviceName,
  port,
  serviceOptions,
  routes,
  onClose,
  onSave
}: RouteRulesDrawerParams & {
  onClose: () => void;
  onSave: (routes: DevboxNetworkRouteType[]) => void;
}) => {
  const t = useTranslations();
  const targetServiceName = serviceName.trim();
  const backendServiceOptions = useMemo(() => {
    const options: DevboxRouteBackendServiceOption[] = [];
    const addOption = (option: DevboxRouteBackendServiceOption) => {
      if (
        !option.serviceName ||
        !Number.isFinite(option.servicePort) ||
        option.servicePort < 1 ||
        option.servicePort > 65535 ||
        options.some((item) => item.value === option.value)
      ) {
        return;
      }

      options.push(option);
    };

    if (targetServiceName) {
      addOption({
        label: `${targetServiceName}:${port}`,
        value: getBackendServiceValue(targetServiceName, port),
        serviceName: targetServiceName,
        servicePort: port
      });
    }

    serviceOptions.forEach(addOption);
    routes?.forEach((route) => {
      const routeServicePort = Number(route.servicePort);
      if (route.serviceName && Number.isFinite(routeServicePort)) {
        addOption({
          label: `${route.serviceName}:${routeServicePort}`,
          value: getBackendServiceValue(route.serviceName, routeServicePort),
          serviceName: route.serviceName,
          servicePort: routeServicePort
        });
      }
    });

    return options;
  }, [port, routes, serviceOptions, targetServiceName]);
  const defaultServiceName = backendServiceOptions[0]?.serviceName || targetServiceName;
  const defaultServicePort = backendServiceOptions[0]?.servicePort || port;
  const defaultRoutes = useMemo(
    () => normalizeDevboxNetworkRoutes(routes, defaultServicePort, defaultServiceName),
    [defaultServiceName, defaultServicePort, routes]
  );
  const [draftRoutes, setDraftRoutes] = useState<DevboxNetworkRouteType[]>(defaultRoutes);

  const updateRoute = (index: number, patch: Partial<DevboxNetworkRouteType>) => {
    setDraftRoutes((current) =>
      current.map((route, routeIndex) => (routeIndex === index ? { ...route, ...patch } : route))
    );
  };

  const handleSave = () => {
    if (!defaultServiceName || !defaultServicePort) {
      toast.error(t('route_rules_need_target_service'));
      return;
    }

    const normalizedRoutes = normalizeDevboxNetworkRoutes(
      draftRoutes,
      defaultServicePort,
      defaultServiceName
    );
    const invalidRoute = normalizedRoutes.find((route) => !route.path.startsWith('/'));
    if (invalidRoute) {
      toast.error(t('route_path_must_start_with_slash'));
      return;
    }

    if (normalizedRoutes.some((route) => !route.serviceName || !route.servicePort)) {
      toast.error(t('route_rules_need_target_service'));
      return;
    }

    if (getDuplicateRouteIdentity(normalizedRoutes)) {
      toast.error(t('route_path_duplicated'));
      return;
    }

    onSave(normalizedRoutes);
    onClose();
  };

  return (
    <Drawer open onOpenChange={() => onClose()}>
      <DrawerContent className="overflow-hidden">
        <DrawerHeader className="shrink-0">
          <DrawerTitle>{t('route_rules')}</DrawerTitle>
        </DrawerHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-2">
          {draftRoutes.map((route, index) => (
            <div key={index} className="border-b border-zinc-100 py-5 first:pt-2 last:border-b-0">
              <div className="mb-4 flex items-center justify-between">
                <span className="text-sm font-medium">
                  {t('route_rule_index', { index: String(index + 1).padStart(2, '0') })}
                </span>
                {draftRoutes.length > 1 && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8 text-neutral-500 hover:text-red-600"
                    onClick={() =>
                      setDraftRoutes((current) =>
                        current.filter((_, routeIndex) => routeIndex !== index)
                      )
                    }
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                )}
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_11rem]">
                <div className="flex flex-col gap-2">
                  <span className="text-xs font-medium text-zinc-600">{t('route_path')}</span>
                  <Input
                    value={route.path}
                    className="bg-zinc-50"
                    placeholder="/"
                    onChange={(event) =>
                      updateRoute(index, {
                        path: normalizeNetworkRoutePath(event.target.value)
                      })
                    }
                  />
                </div>
                <div className="flex flex-col gap-2">
                  <span className="text-xs font-medium text-zinc-600">{t('route_match_type')}</span>
                  <Select
                    value={normalizeNetworkRoutePathType(route.pathType)}
                    onValueChange={(value: NetworkRoutePathType) =>
                      updateRoute(index, { pathType: value })
                    }
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {pathTypeOptions.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {t(option.labelKey)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex flex-col gap-2 sm:col-span-2">
                  <span className="text-xs font-medium text-zinc-600">
                    {t('route_backend_service')}
                  </span>
                  <Select
                    value={getBackendServiceValue(
                      route.serviceName || defaultServiceName,
                      route.servicePort || defaultServicePort
                    )}
                    disabled={backendServiceOptions.length === 0}
                    onValueChange={(value) => updateRoute(index, parseBackendServiceValue(value))}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder={t('route_select_backend_service')} />
                    </SelectTrigger>
                    <SelectContent>
                      {backendServiceOptions.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            </div>
          ))}
          <Button
            variant="outline"
            className="mt-3 w-fit bg-white"
            onClick={() =>
              setDraftRoutes((current) => [
                ...current,
                createDefaultNetworkRoute(defaultServicePort, defaultServiceName)
              ])
            }
          >
            <Plus className="h-4 w-4 text-neutral-500" />
            {t('add_route_rule')}
          </Button>
        </div>
        <DrawerFooter className="shrink-0">
          <Button variant="outline" className="w-20" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button className="w-20" onClick={handleSave}>
            {t('save')}
          </Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
};

export default RouteRulesDrawer;
