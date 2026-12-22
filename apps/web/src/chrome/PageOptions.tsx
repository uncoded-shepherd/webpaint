import type { PdfPaper } from '@app/codecs';
import { layOnPaper } from '@app/codecs';
import { useEffect, useRef } from 'react';
import type { PageChoice, PaperUnit } from '../io/paper.ts';
import { PAPER_SIZES, inUnit, pageWords } from '../io/paper.ts';
import { Choice } from './controls.tsx';

interface Size {
  readonly width: number;
  readonly height: number;
}

/** The longer side of the page in the preview. */
const PREVIEW = 104;

/** What page a PDF gets, with a small picture of the outcome. */
export function PageOptions({
  choice,
  isSideways,
  paper,
  own,
  isOpened,
  picture,
  thumbnail,
  onChange,
  onTurn,
}: {
  readonly choice: PageChoice;
  readonly isSideways: boolean;
  /** The chosen sheet; `null` for the picture's own page and for a size that cannot be. */
  readonly paper: PdfPaper | null;
  /** The picture's own page, in points. */
  readonly own: Size;
  /** Whether the page came out of a PDF. */
  readonly isOpened: boolean;
  readonly picture: Size;
  readonly thumbnail: HTMLCanvasElement | null;
  onChange(choice: PageChoice): void;
  onTurn(isSideways: boolean): void;
}) {
  const isOwn = choice.size === 'same';
  const isWrong = !isOwn && !paper;
  const page = paper ?? own;
  const { part, box } = paper
    ? layOnPaper(picture, paper)
    : { part: { x: 0, y: 0, ...picture }, box: { x: 0, y: 0, ...own } };
  const isCut = part.width < picture.width || part.height < picture.height;
  const change = (patch: Partial<PageChoice>): void => {
    onChange({ ...choice, ...patch });
  };
  const side = (name: 'width' | 'height', label: string) => (
    <label>
      {label}
      <input
        type="text"
        inputMode="decimal"
        aria-label={`Page ${name}`}
        aria-invalid={isWrong}
        maxLength={8}
        value={choice[name]}
        onChange={(event) => {
          change({ [name]: event.target.value });
        }}
      />
    </label>
  );

  return (
    <div className="page-options">
      <div className="page-choices">
        <label className="field">
          <span className="field-head">Page</span>
          <select
            value={choice.size}
            onChange={(event) => {
              change({ size: event.target.value as PageChoice['size'] });
            }}
          >
            {PAPER_SIZES.map(({ value, label }) => (
              <option key={value} value={value}>
                {value === 'same' && isOpened ? 'As it was in the PDF' : label}
              </option>
            ))}
          </select>
        </label>
        {choice.size === 'custom' && (
          <div className="numbers">
            {side('width', 'Width')}
            <span aria-hidden="true">×</span>
            {side('height', 'Height')}
            <select
              aria-label="Unit"
              value={choice.unit}
              onChange={(event) => {
                const unit = event.target.value as PaperUnit;
                change({
                  unit,
                  width: inUnit(choice.width, choice.unit, unit),
                  height: inUnit(choice.height, choice.unit, unit),
                });
              }}
            >
              <option value="in">inches</option>
              <option value="mm">mm</option>
            </select>
          </div>
        )}
        {!isOwn && choice.size !== 'custom' && (
          <Choice
            label="Direction"
            isWide
            value={isSideways ? 'sideways' : 'upright'}
            options={[
              { value: 'upright', label: 'Upright' },
              { value: 'sideways', label: 'Sideways' },
            ]}
            onChange={(value) => {
              onTurn(value === 'sideways');
            }}
          />
        )}
        {!isOwn && (
          <>
            <Choice
              label="Picture"
              isWide
              value={choice.fits ? 'fit' : 'actual'}
              options={[
                { value: 'fit', label: 'Fit to the page' },
                { value: 'actual', label: 'Actual size' },
              ]}
              onChange={(value) => {
                change({ fits: value === 'fit' });
              }}
            />
            <Choice
              label="Margins"
              isWide
              value={choice.margin}
              options={[
                { value: 'none', label: 'None' },
                { value: 'small', label: 'Small' },
                { value: 'normal', label: 'Normal' },
              ]}
              onChange={(margin) => {
                change({ margin });
              }}
            />
          </>
        )}
      </div>
      {isWrong ? (
        <p className="problem" role="alert">
          A page is 1 to 200 inches (25 to 5080 mm) on each side.
        </p>
      ) : (
        <div className="page-preview">
          <div className="page-room">
            <Sheet page={page} part={part} box={box} picture={picture} thumbnail={thumbnail} />
          </div>
          <p className="hint" role="status">
            {pageWords(page)}
            {isCut && (
              <strong className="page-cut">
                The picture is larger than the page. Its edges are cut off.
              </strong>
            )}
          </p>
        </div>
      )}
    </div>
  );
}

function Sheet({
  page,
  part,
  box,
  picture,
  thumbnail,
}: {
  readonly page: Size;
  readonly part: { readonly x: number; readonly y: number } & Size;
  readonly box: { readonly x: number; readonly y: number } & Size;
  readonly picture: Size;
  readonly thumbnail: HTMLCanvasElement | null;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const scale = PREVIEW / Math.max(page.width, page.height);
  const at = (points: number): number => points * scale;
  const { x, y, width, height } = part;
  useEffect(() => {
    const context = canvas.current?.getContext('2d');
    if (!context || !thumbnail) return;
    // The thumbnail is the whole picture, only smaller.
    const across = thumbnail.width / picture.width;
    const down = thumbnail.height / picture.height;
    const { width: right, height: bottom } = context.canvas;
    context.clearRect(0, 0, right, bottom);
    const from = [x * across, y * down, width * across, height * down] as const;
    context.drawImage(thumbnail, ...from, 0, 0, right, bottom);
  }, [thumbnail, picture.width, picture.height, x, y, width, height]);
  return (
    <div
      className="page-sheet"
      role="img"
      aria-label="The picture on the page"
      style={{ width: at(page.width), height: at(page.height) }}
    >
      <canvas
        ref={canvas}
        width={2 * PREVIEW}
        height={2 * PREVIEW}
        style={{ left: at(box.x), top: at(box.y), width: at(box.width), height: at(box.height) }}
      />
    </div>
  );
}
