import type { ExportFormat } from './formats.ts';
import { notBuilt } from './notBuilt.ts';

export interface Capabilities {
  /** Formats that really encode here, in menu order. Never one that only claims to. */
  readonly encode: readonly ExportFormat[];
  readonly decodesHeic: boolean;
  readonly decodesAvif: boolean;
}

/** Encodes a tiny image in each format and looks at the bytes. Runs once; the result is cached. */
export function probeCapabilities(): Promise<Capabilities> {
  return notBuilt('probeCapabilities');
}
