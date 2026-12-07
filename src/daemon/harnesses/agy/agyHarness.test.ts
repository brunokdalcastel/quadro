import { describe, expect, it } from 'vitest';
import { agyModeId, autoAllows, buildAgyArgs, isQuadroTool, pickPermissionOption } from './agyHarness.js';

describe('agy helpers', () => {
  it('adds the skip flag only for bypass and always disables telemetry', () => {
    expect(buildAgyArgs('ask')).toEqual(['acp', '--disable-telemetry']);
    expect(buildAgyArgs('bypass')).toEqual(['acp', '--disable-telemetry', '--dangerously-skip-permissions']);
  });

  it('maps permission modes to ACP modes', () => {
    expect(agyModeId('ask')).toBe('default');
    expect(agyModeId('auto')).toBe('default');
    expect(agyModeId('acceptEdits')).toBe('accept-edits');
    expect(agyModeId('bypass')).toBeUndefined();
  });

  it('picks the matching permission option or cancels', () => {
    const allow = { optionId: 'a', name: 'Allow', kind: 'allow_once' as const };
    const deny = { optionId: 'd', name: 'Deny', kind: 'reject_once' as const };
    expect(pickPermissionOption([allow, deny], 'allow')).toBe('a');
    expect(pickPermissionOption([allow, deny], 'deny')).toBe('d');
    expect(pickPermissionOption([allow], 'deny')).toBeUndefined();
  });
});

describe('isQuadroTool', () => {
  const call = (name?: string, title?: string) => ({ toolCallId: 'x', ...(name && { name }), ...(title && { title }) }) as never;
  it('matches our MCP tools by name or title', () => {
    expect(isQuadroTool(call('mcp_quadro_spawn_worker'))).toBe(true);
    expect(isQuadroTool(call(undefined, 'Run mcp_quadro_list_panes'))).toBe(true);
  });
  it('does not match other tools', () => {
    expect(isQuadroTool(call('run_command', 'Run rm -rf mcp_quadro_x'))).toBe(false);
    expect(isQuadroTool(call(undefined, 'Run mcp_other_tool'))).toBe(false);
    expect(isQuadroTool(call(undefined, 'Run mcp_quadro_x; del *'))).toBe(false);
  });
});

describe('autoAllows', () => {
  const req = (title: string, rawInput?: unknown) => ({ sessionId: 's', options: [], toolCall: { toolCallId: 'x', title, rawInput } }) as never;
  it('allows safe actions only in auto mode', () => {
    expect(autoAllows(req('Run Get-Date', { command: 'Get-Date' }), 'auto')).toBe(true);
    expect(autoAllows(req('Edit src/a.ts'), 'auto')).toBe(true);
    expect(autoAllows(req('Run Get-Date'), 'ask')).toBe(false);
  });
  it('sends destructive commands to the user', () => {
    expect(autoAllows(req('Run command', { command: 'Remove-Item -Recurse -Force C:/data' }), 'auto')).toBe(false);
    expect(autoAllows(req('Run git push --force'), 'auto')).toBe(false);
  });
});
