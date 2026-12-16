import { describe, expect, it } from 'vitest';
import { nullLogger } from '../log.js';
import { createDpapiVault, createMemoryVault, createVault, DPAPI_SCRIPT, VaultError } from './vault.js';

describe('memory vault', () => {
  it('round-trips values, including unicode and empty batches', async () => {
    const v = createMemoryVault();
    const values = ['ghp_abc123', 'senha com ç e 🙂', ''];
    const ciphers = await v.protect(values);
    expect(ciphers.every((c) => Buffer.isBuffer(c))).toBe(true);
    expect(ciphers[0]?.toString('utf8')).not.toContain('ghp_abc123');
    expect(await v.unprotect(ciphers)).toEqual(values);
    expect(await v.protect([])).toEqual([]);
  });

  it('refuses a cipher it did not make', async () => {
    await expect(createMemoryVault().unprotect([Buffer.from('garbage')])).rejects.toBeInstanceOf(VaultError);
  });
});

describe('createVault', () => {
  it('uses the memory vault only with QUADRO_TEST_VAULT=1', async () => {
    const v = createVault(nullLogger, { QUADRO_TEST_VAULT: '1' }, 'win32');
    expect(await v.unprotect(await v.protect(['x']))).toEqual(['x']);
  });

  it('fails closed off Windows', async () => {
    const v = createVault(nullLogger, {}, 'linux');
    await expect(v.protect(['x'])).rejects.toBeInstanceOf(VaultError);
    await expect(v.unprotect([Buffer.from('x')])).rejects.toBeInstanceOf(VaultError);
  });
});

describe('DPAPI vault', () => {
  it('keeps data out of the script', () => {
    expect(DPAPI_SCRIPT).not.toMatch(/\$\{|`/);
    expect(DPAPI_SCRIPT).toContain('[Console]::In.ReadToEnd()');
  });

  it('does not spawn for an empty batch', async () => {
    const v = createDpapiVault(nullLogger, { exe: 'Z:/does-not-exist.exe' });
    expect(await v.protect([])).toEqual([]);
    expect(await v.unprotect([])).toEqual([]);
  });

  it('turns a missing executable into VaultError', async () => {
    const v = createDpapiVault(nullLogger, { exe: 'Z:/does-not-exist.exe' });
    await expect(v.protect(['x'])).rejects.toBeInstanceOf(VaultError);
  });
});
