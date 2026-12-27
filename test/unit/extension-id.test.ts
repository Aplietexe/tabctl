import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extensionId } from '../../src/shared/extension-id.ts';

test('the ID is the one browsers derive', () => {
  // a key that was used before, and the ID that Chrome and Vivaldi gave it
  const key =
    'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAw99r1MBC+dj6T6SavB55iGpxUnb/qYJdxG/1/YrADEtydwcMoOjVje3zVUetyJLKyvjLmmmHyfcV6ivdhnW1DhOaxH6ziD1n+opCKVbds/lIQkmkDhfuj/bpVnQEp844zExJGYw7iOZ+rcsz6n+TR7oDYN+57yZM2O6mNUx7Ne3KG9p0FCPoQtcxmfEX0Ry1e2UE+ysgq1ptCoQAJM+KNOMqP5rO1MxLIg/h42naxni8FNx6RcAwOLU8xjXy/RuB/fGzekIVblrAhGCLRhyuOF5T8sFZXGmJFv80786xKygu3g0L44BMLbjB/jKlfXg2IGDKknAVSHVzLEdUXMf+YwIDAQAB';
  assert.equal(extensionId(key), 'gnnojbhjdlpnlfiheiaepjnanmmocmll');
});
