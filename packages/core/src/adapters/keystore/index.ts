export { EnvelopeKeyService } from '@/adapters/keystore/envelope-key-service.adapter';
export {
  DEFAULT_KDF_STRATEGY,
  KDF_STRATEGIES,
  KDF_SCRYPT,
  ScryptKdfStrategy,
  SCRYPT_PARAMS_LENGTH,
  type KdfStrategy,
} from '@/adapters/keystore/kdf-strategy';
export {
  DEK_BLOB_VERSION,
  build_header_bytes,
  parse_dek_blob,
  serialize_dek_blob,
  type DekBlobHeader,
  type ParsedDekBlob,
} from '@/adapters/keystore/dek-blob-codec';
