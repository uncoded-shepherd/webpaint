import { createCodecClient } from '@app/codecs';

/**
 * Every file is read and written in a worker, so that a hostile or a huge one
 * cannot freeze the page. It starts with the first call.
 */
export const codecs = createCodecClient();
