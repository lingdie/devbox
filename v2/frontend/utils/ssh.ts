export const SSHGATE_PORT = 2233;
export const UNREADY_NODEPORT = 0;
export const LEGACY_UNREADY_NODEPORT = 65535;

export const resolveSSHPort = (networkType?: string, nodePort?: number) =>
  networkType === 'SSHGate' ? SSHGATE_PORT : nodePort || UNREADY_NODEPORT;

export const isSSHPortReady = (port?: number): port is number =>
  Number.isInteger(port) && (port ?? 0) > 0 && port !== LEGACY_UNREADY_NODEPORT;
