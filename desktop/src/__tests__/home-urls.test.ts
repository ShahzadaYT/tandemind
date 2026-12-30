import { expect, it } from 'vitest';
import { homeUrls } from '../home-urls.js';

it('lists only addresses another device at home can open', () => {
  const v4 = (address: string, internal = false) => [{ address, family: 'IPv4', internal }] as never;
  expect(homeUrls({
    Ethernet: v4('192.168.1.161'), 'Loopback Pseudo-Interface 1': v4('127.0.0.1', true),
    'vEthernet (WSL)': v4('172.20.0.1'), Tailscale: v4('100.101.1.2'), WiFi: v4('169.254.3.4'),
  }, 31416)).toEqual(['http://192.168.1.161:31416']);
});
