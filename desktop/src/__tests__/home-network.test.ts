import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { closeDoor, elevated, firewallAllow, firewallCheck, openDoor, setHomeEnv, withHomeDefaults, withNewCode } from '../home-network.js';

describe('who gets in from the home network', () => {
  const env = (cfg: Parameters<typeof setHomeEnv>[0]) => { const e: NodeJS.ProcessEnv = { TANDEMIND_HOME_CODE: 'old', TANDEMIND_HOME_NETWORK: '1' }; setHomeEnv(cfg, e); return e; };

  it('keeps it open for someone who had it on before the QR code', () => {
    const cfg = withHomeDefaults({ homeNetwork: true });
    expect(cfg.homeOpen).toBe(true);
    expect(env(cfg)).toEqual({ TANDEMIND_HOME_NETWORK: '1' });
    expect(withHomeDefaults({ ...cfg, homeNetwork: false }).homeOpen).toBe(true);
  });
  it('asks a new person\'s devices for the code', () => {
    const cfg = withHomeDefaults({ ...withHomeDefaults({}), homeNetwork: true });
    expect(cfg.homeOpen).toBe(false);
    expect(cfg.homeCode).toMatch(/^[\w-]{22}$/);
    expect(env(cfg)).toEqual({ TANDEMIND_HOME_NETWORK: '1', TANDEMIND_HOME_CODE: cfg.homeCode });
    expect(withNewCode(cfg).homeCode).not.toBe(cfg.homeCode);
  });
  it('is closed when off, and never open by a lost code', () => {
    expect(env({ homeNetwork: false, homeCode: 'x' })).toEqual({});
    expect(env({ homeNetwork: true }).TANDEMIND_HOME_CODE).toBeTruthy();
  });
});

it('opens and closes a second door to the same server without restarting it', async () => {
  const server = http.createServer((req, res) => res.end(`hello ${req.url}`));
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const door = await openDoor(server, 0, '127.0.0.1');
  const at = (s: http.Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}/x`;
  const url = at(door);
  expect(await (await fetch(url)).text()).toBe('hello /x');
  closeDoor(door);
  await expect(fetch(url)).rejects.toThrow();
  expect(await (await fetch(at(server))).text()).toBe('hello /x');
  server.close();
});

describe('the firewall scripts', () => {
  it('keep a strange folder name as text', () => {
    for (const script of [firewallCheck, firewallAllow]) expect(script("C:\\O'Neil; calc\\app.exe")).toContain("'C:\\O''Neil; calc\\app.exe'");
  });
  it('open only this program, over TCP, to the same private network', () => {
    expect(firewallAllow('C:\\app.exe')).toMatch(/-Program 'C:\\app.exe' -Protocol TCP -Profile Private -RemoteAddress LocalSubnet/);
    expect(elevated('x')).toMatch(/-Verb RunAs/);
  });
});
