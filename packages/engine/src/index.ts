// The engine's public surface. Everything the app or the codecs may use is
// exported here, by name; deeper imports are a lint error.

export * from './pixels/geometry.ts';
export * from './pixels/rgba.ts';
export { Bitmap, type PixelPatch } from './pixels/bitmap.ts';
export { type StraightImage, fromImageData, toImageData } from './pixels/imageData.ts';
export {
  BRUSH_SHAPES,
  Brush,
  PENCIL_SHAPES,
  type BrushShape,
  type PencilShape,
} from './pixels/brush.ts';
export { slantedNib } from './pixels/sweep.ts';
export { STROKE_DASHES, type StrokeDash } from './pixels/raster.ts';
export * from './colour/paintColour.ts';
export * from './colour/palette.ts';
export * from './tools/toolKind.ts';
export * from './tools/toolSettings.ts';
export * from './tools/selectionMask.ts';
export type { FloatingSelection } from './tools/floatingSelection.ts';
export * from './tools/paintEngine.ts';
export * from './text/textModel.ts';
export * from './text/layout.ts';
export * from './text/textSession.ts';
export * from './text/textBox.ts';
export { typingStyleAt } from './text/styledText.ts';
export { UndoStack, nextUndoSerial, undoClock } from './undo/undoStack.ts';
export type { PixelEdit } from './undo/rectPatch.ts';
export type { ClosedAreas } from './image/background.ts';
export * from './image/transform.ts';
export * from './image/inkExtractor.ts';
