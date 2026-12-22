// What the bundler does with a "?url" or "?worker" import, and the package
// files used here that ship without types.

declare module '*?url' {
  const url: string;
  export default url;
}

declare module '*?worker' {
  const Factory: new (options?: { name?: string }) => Worker;
  export default Factory;
}

interface ImportMeta {
  glob(
    pattern: string,
    options: { query: '?url'; import: 'default'; eager: true },
  ): Record<string, string>;
}

declare module '@jsquash/avif/codec/enc/avif_enc.js' {
  interface AvifEncoder {
    encode(
      rgba: Uint8Array,
      width: number,
      height: number,
      options: Readonly<Record<string, number | boolean>>,
    ): Uint8Array | null;
  }
  export default function start(options: {
    noInitialRun: boolean;
    locateFile?: () => string;
    wasmBinary?: Uint8Array;
  }): Promise<AvifEncoder>;
}

declare module '@jsquash/avif/meta.js' {
  export const defaultOptions: Readonly<Record<string, number | boolean>>;
}
