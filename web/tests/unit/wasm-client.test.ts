import { describe, expect, it } from 'vitest';
import { CoreError, WasmCoreClient } from '../../src/lib/core';

describe('WasmCoreClient', () => {
  it('maps missing WASM modules to WASM_UNAVAILABLE', async () => {
    const client = new WasmCoreClient('/missing-wasm-base/');
    await expect(client.capabilities()).rejects.toMatchObject({ code: 'WASM_UNAVAILABLE' });
    try {
      await client.capabilities();
      throw new Error('expected failure');
    } catch (error) {
      expect(error).toBeInstanceOf(CoreError);
      expect((error as CoreError).code).toBe('WASM_UNAVAILABLE');
    }
  });
});
