export type CodecErrorCode =
  /** The bytes are damaged, or are not what they claim to be. */
  | 'unreadable'
  /** Recognized, but this browser cannot decode it. */
  | 'unsupported'
  /** Over the canvas limit, or a decompression bomb. */
  | 'tooLarge'
  /** An encrypted PDF, with a password or without one. */
  | 'locked'
  /** A PDF with no pages. */
  | 'empty'
  | 'encodeFailed';

/** The one error type this package throws. The app turns `code` into words. */
export class CodecError extends Error {
  readonly code: CodecErrorCode;
  constructor(code: CodecErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'CodecError';
    this.code = code;
  }
}
