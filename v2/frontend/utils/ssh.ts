export const DEFAULT_SSHGATE_PORT = 2233;
export const SSHGATE_PORT_ENV = 'SSHGATE_PORT';
export const UNREADY_NODEPORT = 0;
export const LEGACY_UNREADY_NODEPORT = 65535;

export const resolveSSHGatePort = (rawPort?: string | number) => {
  const port = Number(rawPort);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : DEFAULT_SSHGATE_PORT;
};

export const resolveSSHPort = (
  networkType?: string,
  nodePort?: number,
  sshgatePort?: string | number
) => (networkType === 'SSHGate' ? resolveSSHGatePort(sshgatePort) : nodePort || UNREADY_NODEPORT);

export const isSSHPortReady = (port?: number): port is number =>
  Number.isInteger(port) && (port ?? 0) > 0 && port !== LEGACY_UNREADY_NODEPORT;
