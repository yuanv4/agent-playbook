import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export const psQuote = value => "'" + String(value).replaceAll("'", "''") + "'";
export const encoded = script => ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')];

async function probe(script) {
  const { stdout } = await exec('powershell.exe', encoded(`$ErrorActionPreference='Stop'; [Console]::OutputEncoding = [Text.Encoding]::UTF8; ${script}`), { windowsHide: true, maxBuffer: 2 * 1024 * 1024, timeout: 15000 });
  return stdout.trim() ? JSON.parse(stdout.replace(/^\uFEFF/, '')) : null;
}

export async function registryEngine(association) {
  return probe(`$a=${psQuote(association)}; $p=Get-ItemProperty -LiteralPath 'HKCU:\\SOFTWARE\\Epic Games\\Unreal Engine\\Builds' -ErrorAction SilentlyContinue; $v=$null; if($p){$v=$p.PSObject.Properties[$a].Value}; if(!$v){$p=Get-ItemProperty -LiteralPath ('HKLM:\\SOFTWARE\\EpicGames\\Unreal Engine\\'+$a) -ErrorAction SilentlyContinue; $v=$p.InstalledDirectory}; if($v){ConvertTo-Json -InputObject ([string]$v) -Compress}`);
}

export async function editors() {
  const value = await probe("$p=@(Get-CimInstance Win32_Process -Filter \"Name = 'UE4Editor.exe'\" | Select-Object ProcessId,CommandLine,ExecutablePath); ConvertTo-Json -InputObject $p -Compress");
  if (!Array.isArray(value)) throw new Error('Editor process probe did not return a process list');
  return value;
}

export async function reopen({ engineRoot, project }) {
  await new Promise((resolve, reject) => {
    const child = spawn(path.join(engineRoot, 'Engine/Binaries/Win64/UE4Editor.exe'), [project], { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}
