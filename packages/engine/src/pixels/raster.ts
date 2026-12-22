export const STROKE_DASHES = ['solid', 'dashed', 'dotted'] as const;
export type StrokeDash = (typeof STROKE_DASHES)[number];
