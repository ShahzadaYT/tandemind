import type { NetworkInterfaceInfo } from 'node:os';

/** The addresses another device at home can open, without virtual adapters (Hyper-V, WSL, VMs). */
export function homeUrls(adapters: NodeJS.Dict<NetworkInterfaceInfo[]>, port: number): string[] {
  return Object.entries(adapters)
    .filter(([name]) => !/vEthernet|WSL|VirtualBox|VMware|Hyper-V|docker/i.test(name))
    .flatMap(([, list]) => list ?? [])
    .filter(a => a.family === 'IPv4' && !a.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address))
    .map(a => `http://${a.address}:${port}`);
}
