import type { CodecClient } from '@app/codecs';
import { createCodecClient } from '@app/codecs';

const reader = createCodecClient();
const pdfWriter = createCodecClient();
const writer = createCodecClient();

/**
 * Every file is read and written in a worker, so that a hostile or a huge one
 * cannot freeze the page. It starts with the first call.
 *
 * A worker does one thing at a time, and one that hangs on a file can take the tab
 * with it. So what keeps the user's work has a worker of its own, which never gets to
 * see a file from outside, and does not wait for the others. Neither does saving a
 * PDF, which reads the old file again.
 */
export const codecs: CodecClient = {
  ...reader,
  writePdf: pdfWriter.writePdf,
  encodeImage: writer.encodeImage,
  writeDocument: writer.writeDocument,
  dispose() {
    for (const client of [reader, pdfWriter, writer]) client.dispose();
  },
};
