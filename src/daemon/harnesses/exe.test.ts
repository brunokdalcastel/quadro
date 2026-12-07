import { describe, expect, it } from 'vitest';
import { defaultExePath, pickExe, resolveAgentCommand, resolveAgentExe } from './exe.js';

describe('pickExe', () => {
  it('skips npm shims and takes the first .exe', () => {
    const out = 'C:\\Users\\u\\AppData\\Roaming\\npm\\codex\r\nC:\\Users\\u\\AppData\\Roaming\\npm\\codex.cmd\r\nC:\\Users\\u\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe\r\n';
    expect(pickExe(out)).toBe('C:\\Users\\u\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe');
    expect(pickExe('C:\\npm\\codex\nC:\\npm\\codex.cmd\n')).toBeUndefined();
  });
});

describe('defaultExePath without env', () => {
  it('falls back to the OS home when USERPROFILE/LOCALAPPDATA are missing', () => {
    expect(defaultExePath('codex', {})).toMatch(/AppData[\\/]Local[\\/]Programs[\\/]OpenAI[\\/]Codex[\\/]bin[\\/]codex\.exe$/);
    expect(defaultExePath('codex', {})).not.toMatch(/^AppData/);
  });
});

const env = { USERPROFILE: 'C:\\Users\\u', LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' };

describe('resolveAgentExe', () => {
  it('prefers the setting', () => {
    expect(resolveAgentExe('claude', { setting: 'D:\\c.exe', exists: () => true, env })).toBe('D:\\c.exe');
  });
  it('fails clearly when the setting points nowhere (no silent fallback)', () => {
    expect(() => resolveAgentExe('claude', { setting: 'D:\\x.exe', exists: () => false, env })).toThrow(/does not exist/);
  });
  it('uses the default install path', () => {
    const def = defaultExePath('claude', env);
    expect(def).toContain('.local');
    expect(resolveAgentExe('claude', { exists: (p) => p === def, env })).toBe(def);
  });
  it('falls back to where, then errors', () => {
    expect(resolveAgentExe('codex', { exists: () => false, where: () => 'E:\\codex.exe', env })).toBe('E:\\codex.exe');
    expect(() => resolveAgentExe('agy', { exists: () => false, where: () => undefined, env })).toThrow(/not found/);
  });
});

describe('resolveAgentCommand', () => {
  it('runs a regular .exe directly', () => {
    expect(resolveAgentCommand('claude', { setting: 'D:\\c.exe', exists: () => true, env })).toEqual({ exe: 'D:\\c.exe', prefixArgs: [] });
  });
  it('runs a .mjs fake on Node when QUADRO_TEST_AGENT_SCRIPTS=1', () => {
    const cmd = resolveAgentCommand('codex', { setting: 'D:\\fake-codex.mjs', exists: () => true, env: { ...env, QUADRO_TEST_AGENT_SCRIPTS: '1' } });
    expect(cmd).toEqual({ exe: process.execPath, prefixArgs: ['D:\\fake-codex.mjs'] });
  });
  it('refuses a .mjs path without the variable', () => {
    expect(() => resolveAgentCommand('agy', { setting: 'D:\\fake-agy.MJS', exists: () => true, env })).toThrow(/only \.exe paths are supported/);
    expect(() => resolveAgentCommand('agy', { setting: 'D:\\fake-agy.mjs', exists: () => true, env: { ...env, QUADRO_TEST_AGENT_SCRIPTS: '0' } })).toThrow(/only \.exe/);
  });
  it('a missing .mjs is still an error with the variable', () => {
    expect(() => resolveAgentCommand('claude', { setting: 'D:\\x.mjs', exists: () => false, env: { ...env, QUADRO_TEST_AGENT_SCRIPTS: '1' } })).toThrow(/does not exist/);
  });
});
