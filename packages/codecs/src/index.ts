// The codecs' public surface: bytes in, bitmaps out, and back. No file access,
// no downloads and no UI. Everything here can run in a worker.

export { CodecError, type CodecErrorCode } from './errors.ts';
export * from './formats.ts';
export * from './raster.ts';
export * from './capabilities.ts';
export * from './pdf.ts';
export * from './pdfPlanTypes.ts';
export * from './paper.ts';
export * from './pdfCompression.ts';
export * from './document.ts';
export {
  type CallOptions,
  type CodecClient,
  type ClientOptions,
  createCodecClient,
} from './worker/client.ts';
