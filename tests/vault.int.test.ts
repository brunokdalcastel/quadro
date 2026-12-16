import { describe, expect, it } from 'vitest';
import { nullLogger } from '../src/daemon/log.js';
import { createDpapiVault, VaultError } from '../src/daemon/connectors/vault.js';

describe.runIf(process.platform === 'win32')('DPAPI vault (real PowerShell)', () => {
  it('round-trips a batch, and the cipher does not contain the value', async () => {
    const v = createDpapiVault(nullLogger);
    const values = ['ghp_0123456789abcdefghijABCDEFGHIJ012345', 'com acento ç 🙂'];
    const ciphers = await v.protect(values);
    expect(ciphers).toHaveLength(2);
    for (const c of ciphers) expect(c.toString('latin1')).not.toContain('ghp_0123');
    expect(await v.unprotect(ciphers)).toEqual(values);
  });

  it('refuses a cipher that is not DPAPI', async () => {
    await expect(createDpapiVault(nullLogger).unprotect([Buffer.from('not a dpapi blob')])).rejects.toBeInstanceOf(VaultError);
  });
});
