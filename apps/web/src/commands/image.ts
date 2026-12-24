import type { PixelPoint, PixelSize, Scaling } from '@app/engine';
import {
  Bitmap,
  flippedHorizontally,
  flippedVertically,
  resizedCanvas,
  rotated,
  scaled,
  turned,
} from '@app/engine';
import type { Command, CommandContext } from './command.ts';
import { land } from './land.ts';

/** Swap the picture for one made from it, as one undo step. */
function transform(
  ctx: CommandContext,
  name: string,
  make: (picture: Bitmap) => Bitmap | null,
): void {
  if (!land(ctx)) return;
  const { store, actions } = ctx;
  const next = make(store.engine.renderedCanvas());
  if (next) store.noteChange(store.engine.replaceCanvas(next, name));
  else actions.dialogs.report('The picture would be too large.', 'Choose a smaller size.');
}

export const resizeImage = (ctx: CommandContext, size: PixelSize, scaling: Scaling): void => {
  transform(ctx, 'Image size', (picture) => scaled(picture, size, scaling));
};
/** From the dialog and from the handles beside the picture. */
export const resizeCanvas = (ctx: CommandContext, size: PixelSize): void => {
  // Refused before anything is landed: the handles can ask for more than a picture may have.
  if (!Bitmap.isSizeSupported(size.width, size.height)) {
    ctx.actions.dialogs.report(
      'The picture would be too large.',
      'A picture has about 33 million pixels at most. Choose a smaller size.',
    );
    return;
  }
  const { background } = ctx.store.engine.colours;
  transform(ctx, 'Canvas size', (picture) => resizedCanvas(picture, size, background));
};
export const rotateImage = (ctx: CommandContext, degrees: number): void => {
  const { background } = ctx.store.engine.colours;
  transform(ctx, 'Rotate', (picture) => rotated(picture, degrees, background));
};

/** Clear what Remove background left fenced in, or the one area at a point. */
export function clearClosedAreas({ store, actions }: CommandContext, at?: PixelPoint): void {
  // Typing is no step yet, and taking the last step back would take it along.
  if (!actions.text.finishEditing()) return;
  store.noteChange(store.engine.clearClosedAreas(at));
}
export function keepClosedAreas({ store }: CommandContext): void {
  store.engine.keepClosedAreas();
  store.noteVisualChange(null);
}

const always = (): boolean => true;

export const imageCommands: readonly Command[] = [
  {
    id: 'image.flipHorizontal',
    label: 'Flip horizontal',
    group: 'image',
    section: 1,
    isEnabled: always,
    run: (ctx) => {
      transform(ctx, 'Flip horizontal', flippedHorizontally);
    },
  },
  {
    id: 'image.flipVertical',
    label: 'Flip vertical',
    group: 'image',
    section: 1,
    isEnabled: always,
    run: (ctx) => {
      transform(ctx, 'Flip vertical', flippedVertically);
    },
  },
  {
    id: 'image.rotateRight',
    label: 'Rotate right',
    group: 'image',
    section: 2,
    shortcuts: [{ key: ']', mod: true }],
    isEnabled: always,
    run: (ctx) => {
      transform(ctx, 'Rotate right', (picture) => turned(picture, 90));
    },
  },
  {
    id: 'image.rotateLeft',
    label: 'Rotate left',
    group: 'image',
    section: 2,
    shortcuts: [{ key: '[', mod: true }],
    isEnabled: always,
    run: (ctx) => {
      transform(ctx, 'Rotate left', (picture) => turned(picture, 270));
    },
  },
  {
    id: 'image.rotate180',
    label: 'Rotate 180°',
    group: 'image',
    section: 2,
    isEnabled: always,
    run: (ctx) => {
      transform(ctx, 'Rotate 180°', (picture) => turned(picture, 180));
    },
  },
  {
    id: 'image.rotate',
    label: 'Rotate by degrees…',
    group: 'image',
    section: 2,
    isEnabled: always,
    run: ({ actions }) => {
      actions.dialogs.show('rotate');
    },
  },
  {
    id: 'image.crop',
    label: 'Crop to selection',
    group: 'image',
    section: 3,
    shortcuts: [{ key: 'k', mod: true }],
    contextMenu: 32,
    isEnabled: (state) => state.hasSelection,
    run: ({ store, actions }) => {
      if (!actions.text.finishEditing()) return;
      const { applied, dirty } = store.engine.cropToSelection();
      store.noteChange(dirty);
      if (!applied) {
        actions.dialogs.report(
          'There is nothing to crop away.',
          'The selection already holds the whole picture.',
        );
      }
    },
  },
  {
    id: 'image.trim',
    label: 'Trim borders',
    group: 'image',
    section: 3,
    // The reference's Shift+T reopens a closed tab, and browsers keep it for that.
    shortcuts: [{ key: 'KeyK', mod: true, alt: true }],
    contextMenu: 33,
    isEnabled: always,
    run: (ctx) => {
      if (!land(ctx)) return;
      const { applied, dirty } = ctx.store.engine.trimBorders();
      ctx.store.noteChange(dirty);
      if (!applied) {
        ctx.actions.dialogs.report(
          'There is nothing to trim.',
          'Trim needs a plain border with something inside it.',
        );
      }
    },
  },
  {
    id: 'image.size',
    label: 'Image size…',
    group: 'image',
    section: 3,
    shortcuts: [{ key: 'KeyR', mod: true, alt: true }],
    contextMenu: 81,
    isEnabled: always,
    run: ({ actions }) => {
      actions.dialogs.show('imageSize');
    },
  },
  {
    id: 'image.removeBackground',
    label: 'Remove background',
    group: 'image',
    section: 4,
    isEnabled: always,
    run: (ctx) => {
      if (!land(ctx)) return;
      const { applied, dirty } = ctx.store.engine.removeBackground();
      ctx.store.noteChange(dirty);
      // On a phone the options lie where the panel about closed-in areas goes.
      if (ctx.store.engine.closedAreas) ctx.store.tuckOptions();
      if (!applied) {
        ctx.actions.dialogs.report(
          'There is no plain background to remove.',
          'Use Select with the Magic wand to pick the area yourself.',
        );
      }
    },
  },
  {
    id: 'image.invert',
    label: 'Invert colors',
    group: 'image',
    section: 4,
    shortcuts: [{ key: 'KeyI', mod: true, alt: true }],
    isEnabled: always,
    run: ({ store, actions }) => {
      if (actions.text.finishEditing()) store.noteChange(store.engine.invertColours());
    },
  },
  {
    id: 'image.clear',
    label: 'Clear image',
    group: 'image',
    section: 4,
    isEnabled: always,
    run: ({ store, actions }) => {
      if (actions.text.finishEditing()) store.noteChange(store.engine.clearCanvas());
    },
  },
];
