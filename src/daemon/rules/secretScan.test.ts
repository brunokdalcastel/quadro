import { describe, expect, it } from 'vitest';
import { secretScan } from './secretScan.js';

describe('secretScan', () => {
  it.each([
    ['-----BEGIN RSA PRIVATE KEY-----\nMIIE...', 'private_key', '----'],
    ['-----BEGIN OPENSSH PRIVATE KEY-----', 'private_key', '----'],
    ['use a chave AKIAIOSFODNN7EXAMPLE no deploy', 'aws_key', 'AKIA'],
    ['token ghp_abcdefghijklmnopqrstuvwxyz0123456789', 'github_token', 'ghp_'],
    ['github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz', 'github_token', 'gith'],
    ['DefaultEndpointsProtocol=https;AccountName=x;AccountKey=abc123DEF456ghi789==;EndpointSuffix=core', 'azure_key', 'abc1'],
    ['Endpoint=sb://x/;SharedAccessKeyName=r;SharedAccessKey=Zm9vYmFyYmF6cXV4', 'azure_key', 'Zm9v'],
    ['export OPENAI_KEY=sk-proj-abcdefghijklmnopqrstuvwx', 'api_key', 'sk-p'],
    ['Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U', 'jwt', 'eyJh'],
    ['senha: Pr0dX!2026', 'password', 'Pr0d'],
    ['PASSWORD="hunter22"', 'password', 'hunt'],
    ['pwd=abcdef', 'password', 'abcd'],
  ])('finds %s', (text, kind, preview) => {
    expect(secretScan(text)).toMatchObject({ kind, preview });
  });

  it.each([
    'Rode npm test e me mande o resultado',
    'password: ${DB_PASSWORD}',
    'senha = process.env.SENHA',
    'password: <sua senha aqui>',
    'pwd: ******',
    'A tela pede password e confirmação',
    'risk-assessment and task-management are fine',
    'commit 1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b',
    'see ghp_short',
    'senha: 123', // too short
  ])('ignores %s', (text) => {
    expect(secretScan(text)).toBeUndefined();
  });

  it('never returns more than 4 characters of the value', () => {
    const hit = secretScan('AKIAIOSFODNN7EXAMPLE');
    expect(hit?.preview).toHaveLength(4);
    expect(JSON.stringify(hit)).not.toContain('IOSFODNN7');
  });
});
