type WebIDEPortParams = {
  enableWebideFeature?: string;
  port?: number;
  portName?: string;
  webIdePort: number;
};

export const getWebIDEPortName = (webIdePort: number) => `webide-${webIdePort}`;

export const isManagedWebIDEPort = ({
  enableWebideFeature,
  port,
  portName,
  webIdePort
}: WebIDEPortParams) =>
  enableWebideFeature === 'true' &&
  port === webIdePort &&
  portName === getWebIDEPortName(webIdePort);

export const isReservedWebIDEPort = (params: WebIDEPortParams) =>
  params.enableWebideFeature === 'true' &&
  params.port === params.webIdePort &&
  !isManagedWebIDEPort(params);
