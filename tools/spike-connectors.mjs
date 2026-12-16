// Spike for 0.11 (connectors): not packaged. Run with `node tools/spike-connectors.mjs`.
// 1. Starts @modelcontextprotocol/server-everything through npx with the SDK stdio client,
//    lists tools, calls a text, an image and a resource tool, closes and checks for leftover children.
// 2. Times DPAPI Protect/Unprotect through PowerShell (10 rounds, 40-char value).
import { execFileSync, spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';

const PKG = '@modelcontextprotocol/server-everything@2.4.1';

function childPids(parent) {
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `Get-CimInstance Win32_Process -Filter "ParentProcessId=${parent}" | ForEach-Object { "$($_.ProcessId) $($_.Name)" }`], { encoding: 'utf8' });
  return out.split(/\r?\n/).filter(Boolean);
}

function describeContent(c) {
  if (c.type === 'text') return `text(${c.text.length} chars)`;
  if (c.type === 'image' || c.type === 'audio') return `${c.type}(${c.mimeType}, ${Math.round((c.data.length * 3) / 4 / 1024)} KB)`;
  if (c.type === 'resource') return `resource(${c.resource.uri}, ${'text' in c.resource ? 'text' : 'blob'})`;
  if (c.type === 'resource_link') return `resource_link(${c.uri})`;
  return c.type;
}

async function mcpSpike() {
  const t0 = performance.now();
  const transport = new StdioClientTransport({
    command: 'npx', args: ['-y', PKG, 'stdio'],
    env: { ...getDefaultEnvironment(), SPIKE_SECRET: 'abc123secret' },
    cwd: process.cwd(), stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', (d) => { stderr = (stderr + d).slice(-4096); });
  const client = new Client({ name: 'quadro-spike', version: '0.0.0' });
  await client.connect(transport, { timeout: 90_000 });
  const tConnect = performance.now() - t0;
  const pid = transport.pid;
  console.log(`connect: ${Math.round(tConnect)} ms, pid ${pid}, server ${JSON.stringify(client.getServerVersion())}`);
  const { tools } = await client.listTools();
  console.log(`tools (${tools.length}): ${tools.map((t) => `${t.name}${t.annotations?.readOnlyHint ? '[ro]' : ''}`).join(', ')}`);
  const pick = (re) => tools.find((t) => re.test(t.name));
  for (const [label, tool, args] of [
    ['text', pick(/^echo$/), { message: 'hello' }],
    ['image', pick(/image/i), {}],
    ['resource', pick(/resource/i), {}],
    ['embedded', pick(/^get-resource-reference$/), { resourceType: 'Text', resourceId: 1 }],
    ['structured', pick(/^get-structured-content$/), {}],
    ['env', pick(/^get-env$/), {}],
  ]) {
    if (!tool) { console.log(`${label}: no tool`); continue; }
    try {
      const ta = performance.now();
      const res = await client.callTool({ name: tool.name, arguments: fillArgs(tool, args) }, undefined, { timeout: 120_000 });
      console.log(`${label} ${tool.name}: ${Math.round(performance.now() - ta)} ms → ${(res.content ?? []).map(describeContent).join(' + ')}${res.isError ? ' [isError]' : ''}${res.structuredContent ? ' +structured' : ''}`);
    } catch (e) {
      console.log(`${label} ${tool.name}: ERROR ${e.message}`);
    }
  }
  const before = childPids(pid);
  console.log(`children of ${pid} before close: ${before.join(' | ') || '(none)'}`);
  const tc = performance.now();
  await client.close();
  await new Promise((r) => setTimeout(r, 3000));
  let alive = true;
  try { process.kill(pid, 0); } catch { alive = false; }
  const leftovers = before.filter((l) => { const p = Number(l.split(' ')[0]); try { process.kill(p, 0); return true; } catch { return false; } });
  console.log(`close: ${Math.round(performance.now() - tc - 3000)} ms (+3 s wait); root alive=${alive}; leftovers: ${leftovers.join(' | ') || '(none)'}`);
  if (stderr) console.log(`stderr tail: ${stderr.slice(-300).replace(/\s+/g, ' ')}`);
  return { pid, leftovers };
}

function fillArgs(tool, args) {
  const out = { ...args };
  const props = tool.inputSchema?.properties ?? {};
  for (const name of tool.inputSchema?.required ?? []) {
    if (name in out) continue;
    const p = props[name] ?? {};
    out[name] = p.enum ? p.enum[0] : p.type === 'number' || p.type === 'integer' ? 1 : p.type === 'boolean' ? false : 'x';
  }
  return out;
}

const PS = `$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$req = [Console]::In.ReadToEnd() | ConvertFrom-Json
$scope = [System.Security.Cryptography.DataProtectionScope]::CurrentUser
$out = @(foreach ($v in $req.items) {
  $b = [Convert]::FromBase64String($v)
  if ($req.op -eq 'protect') { $r = [System.Security.Cryptography.ProtectedData]::Protect($b, $null, $scope) }
  else { $r = [System.Security.Cryptography.ProtectedData]::Unprotect($b, $null, $scope) }
  [Convert]::ToBase64String($r)
})
[Console]::Out.Write((ConvertTo-Json -InputObject @($out) -Compress))`;

function dpapi(op, items) {
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(PS, 'utf16le').toString('base64');
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { windowsHide: true });
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve(JSON.parse(out)) : reject(new Error(`exit ${code}: ${err.slice(0, 300)}`))));
    p.stdin.end(JSON.stringify({ op, items }));
  });
}

async function dpapiSpike() {
  const value = 'ghp_' + 'A1b2C3d4E5'.repeat(4).slice(0, 36);
  const prot = [], unprot = [];
  for (let i = 0; i < 10; i++) {
    let t = performance.now();
    const [cipher] = await dpapi('protect', [Buffer.from(value).toString('base64')]);
    prot.push(performance.now() - t);
    t = performance.now();
    const [plain] = await dpapi('unprotect', [cipher]);
    unprot.push(performance.now() - t);
    if (Buffer.from(plain, 'base64').toString() !== value) throw new Error('round trip mismatch');
  }
  const t = performance.now();
  const many = await dpapi('protect', Array.from({ length: 5 }, () => Buffer.from(value).toString('base64')));
  const batch = performance.now() - t;
  const stat = (a) => `min ${Math.round(Math.min(...a))} / med ${Math.round(a.sort((x, y) => x - y)[5])} / max ${Math.round(Math.max(...a))} ms`;
  console.log(`DPAPI protect: ${stat(prot)}; unprotect: ${stat(unprot)}; batch of ${many.length}: ${Math.round(batch)} ms; cipher ${Buffer.from(many[0], 'base64').length} bytes`);
}

const which = process.argv[2] ?? 'all';
if (which === 'all' || which === 'mcp') await mcpSpike();
if (which === 'all' || which === 'dpapi') await dpapiSpike();
