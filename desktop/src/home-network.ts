import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import http, { type Server } from 'node:http';
import type { DesktopConfig } from './config.js';

// "Use on your phone": the whole app in a browser on the home network. The server itself
// stays on 127.0.0.1; this opens a second door to it on the home network, so switching it
// on or off restarts nothing.

const newCode = () => randomBytes(16).toString('base64url');

/** Someone who had this on before the QR code existed keeps it as it was: open to every device at home. */
export function withHomeDefaults(cfg: DesktopConfig): DesktopConfig {
  return cfg.homeCode ? cfg : { ...cfg, homeCode: newCode(), homeOpen: cfg.homeOpen ?? cfg.homeNetwork === true };
}
export const withNewCode = (cfg: DesktopConfig): DesktopConfig => ({ ...cfg, homeCode: newCode() });

/** The server reads these per request (server/src/lib/loopback.ts, routes/auth.ts). */
export function setHomeEnv(cfg: DesktopConfig, env: NodeJS.ProcessEnv = process.env): void {
  delete env.TANDEMIND_HOME_NETWORK;
  delete env.TANDEMIND_HOME_CODE;
  if (!cfg.homeNetwork) return;
  // Without a code nothing opens: a config that lost it must not turn into "everyone".
  if (!cfg.homeOpen) env.TANDEMIND_HOME_CODE = cfg.homeCode || newCode();
  env.TANDEMIND_HOME_NETWORK = '1';
}

export function openDoor(server: Server, port: number, host = '0.0.0.0'): Promise<Server> {
  const door = http.createServer((req, res) => { server.emit('request', req, res); });
  return new Promise((resolve, reject) => door.once('error', reject).listen(port, host, () => resolve(door)));
}
export function closeDoor(door: Server | null): void {
  door?.close();
  door?.closeAllConnections();
}

// ── Windows Firewall ─────────────────────────────────────────────────────────
// Asked before the door opens, or Windows shows its own question first, and an unanswered
// one leaves a rule that blocks the app for good.

const RULE = 'Tandemind on the home network';
const quoted = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** Prints {allowed, blocked, home}. Reading needs no permission. Private = profile 2. */
export const firewallCheck = (exe: string): string => `
$ErrorActionPreference = 'Stop'
$r = @((New-Object -ComObject HNetCfg.FwPolicy2).Rules | Where-Object { $_.Enabled -and $_.Direction -eq 1 -and $_.ApplicationName -eq ${quoted(exe)} -and ($_.Protocol -eq 6 -or $_.Protocol -eq 256) -and ($_.Profiles -band 2) })
$n = @(Get-NetConnectionProfile -ErrorAction SilentlyContinue)
@{ allowed = [bool]@($r | Where-Object { $_.Action -eq 1 }).Count; blocked = [bool]@($r | Where-Object { $_.Action -eq 0 }).Count; home = ($n.Count -eq 0) -or [bool]@($n | Where-Object { $_.NetworkCategory -ne 'Public' }).Count } | ConvertTo-Json -Compress`;

/** Takes away this app's own block rules and lets devices on the same private network in. Nothing else. */
export const firewallAllow = (exe: string): string => `
$ErrorActionPreference = 'Stop'
Get-NetFirewallApplicationFilter -Program ${quoted(exe)} -ErrorAction SilentlyContinue | Get-NetFirewallRule | Where-Object { $_.Direction -eq 'Inbound' -and ($_.Action -eq 'Block' -or $_.DisplayName -eq ${quoted(RULE)}) } | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName ${quoted(RULE)} -Direction Inbound -Action Allow -Program ${quoted(exe)} -Protocol TCP -Profile Private -RemoteAddress LocalSubnet | Out-Null`;

const encoded = (script: string) => Buffer.from(script, 'utf16le').toString('base64');
/** The same script behind Windows' own permission question. */
export const elevated = (script: string): string =>
  `$p = Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encoded(script)}'; exit $p.ExitCode`;

const powershell = (script: string, timeout: number) => new Promise<string>((resolve, reject) => {
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded(script)], { windowsHide: true, timeout },
    (err, out) => (err ? reject(err) : resolve(out)));
});

export interface Firewall { allowed: boolean; blocked: boolean; home: boolean }
/** null: could not be read (another system, or Windows would not say). */
export async function readFirewall(exe = process.execPath): Promise<Firewall | null> {
  if (process.platform !== 'win32') return null;
  try { return JSON.parse(await powershell(firewallCheck(exe), 20_000)) as Firewall; } catch { return null; }
}

/** True when devices can get in. Windows asks its one question only when something has to change. */
export async function ensureFirewall(exe = process.execPath): Promise<boolean> {
  if (process.platform !== 'win32') return true;
  const now = await readFirewall(exe);
  if (now?.allowed && !now.blocked) return true;
  try { await powershell(elevated(firewallAllow(exe)), 180_000); return true; } catch { return false; }
}
