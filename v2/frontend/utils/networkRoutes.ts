import type { DevboxNetworkRouteType, NetworkRoutePathType } from '@/types/devbox';

export const DEFAULT_ROUTE_PATH_TYPE: NetworkRoutePathType = 'Prefix';

export const createDefaultNetworkRoute = (
  port: number,
  serviceName = ''
): DevboxNetworkRouteType => ({
  path: '/',
  pathType: DEFAULT_ROUTE_PATH_TYPE,
  serviceName,
  servicePort: port
});

export const normalizeNetworkRoutePath = (path = '') => {
  const trimmed = path.trim();
  return trimmed.startsWith('/') ? trimmed : `/${trimmed || ''}`;
};

export const normalizeNetworkRoutePathType = (pathType?: string): NetworkRoutePathType =>
  pathType === 'Exact' || pathType === 'ImplementationSpecific'
    ? pathType
    : DEFAULT_ROUTE_PATH_TYPE;

export const normalizeDevboxNetworkRoutes = (
  routes: DevboxNetworkRouteType[] | undefined,
  port: number,
  serviceName = ''
) => {
  const normalizedRoutes =
    routes && routes.length > 0 ? routes : [createDefaultNetworkRoute(port, serviceName)];

  return normalizedRoutes.map((route) => ({
    path: normalizeNetworkRoutePath(route.path || '/'),
    pathType: normalizeNetworkRoutePathType(route.pathType),
    serviceName: route.serviceName || serviceName || '',
    servicePort: Number(route.servicePort) || port
  }));
};

export const getDuplicateRouteIdentity = (routes: DevboxNetworkRouteType[]) => {
  const seen = new Set<string>();

  for (const route of routes) {
    const identity = `${normalizeNetworkRoutePath(route.path || '/')}:${normalizeNetworkRoutePathType(
      route.pathType
    )}`;

    if (seen.has(identity)) {
      return identity;
    }

    seen.add(identity);
  }

  return '';
};
