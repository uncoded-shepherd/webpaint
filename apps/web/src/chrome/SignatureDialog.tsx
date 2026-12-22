import type { Bitmap } from '@app/engine';
import { colourToHex, fromImageData } from '@app/engine';
import type { PointerEvent } from 'react';
import { useEffect, useRef, useState } from 'react';
import { useEditor } from '../editor.ts';
import { codecs } from '../io/codecs.ts';
import { pictureCanvas } from '../io/files.ts';
import { openingProblem, pickFile } from '../io/open.ts';
import type { Signature } from '../io/signatures.ts';
import {
  deleteSignature,
  inkColour,
  keepsSignatures,
  saveSignature,
  savedSignatures,
  setKeepsSignatures,
  signatureFrom,
} from '../io/signatures.ts';
import { useAppState } from '../state/storeContext.ts';
import { IconButton, Toggle } from './controls.tsx';
import { Modal } from './Modal.tsx';

/** Wide and short, like a signature. Twice as fine as it looks, so it is never the softest thing in the picture. */
const PAD = { width: 460, height: 150, scale: 2, nib: 3 } as const;

export function SignatureDialog({ onClose }: { onClose(): void }) {
  const editor = useEditor();
  const colour = useAppState((state) => state.colours.foreground);
  const pad = useRef<HTMLCanvasElement>(null);
  const [isSigned, setIsSigned] = useState(false);
  const [keeps, setKeeps] = useState(keepsSignatures);
  const [saved, setSaved] = useState<readonly Signature[]>([]);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let isOpen = true;
    savedSignatures().then(
      (found) => {
        if (isOpen) setSaved(found);
      },
      () => {
        // Nothing can be kept in this browser. Signing still works.
        if (isOpen) setKeeps(false);
      },
    );
    return () => {
      isOpen = false;
    };
  }, []);

  const insert = (picture: Bitmap): void => {
    onClose();
    editor.clipboard.stamp(picture);
  };
  const take = (picture: Bitmap): void => {
    const ink = signatureFrom(picture, colour);
    if (typeof ink === 'string') {
      setProblem(ink);
      return;
    }
    insert(ink);
    if (!keeps) return;
    saveSignature(ink).catch(() => {
      editor.dialogs.report(
        'The signature could not be kept for next time.',
        'It is in your picture all the same.',
      );
    });
  };
  const clear = (): void => {
    const { current } = pad;
    current?.getContext('2d')?.clearRect(0, 0, current.width, current.height);
    setIsSigned(false);
    setProblem(null);
  };

  return (
    <Modal title="Signature" className="signature" onClose={onClose}>
      {saved.length > 0 && (
        <ul className="signatures" aria-label="Saved signatures">
          {saved.map((signature, index) => (
            <li key={signature.id}>
              <button
                type="button"
                className="signature-chip"
                aria-label={`Insert signature ${index + 1}`}
                title="Insert this signature"
                onClick={() => {
                  insert(signature.picture);
                }}
              >
                <Ink picture={signature.picture} />
              </button>
              <IconButton
                icon="close"
                label={`Delete signature ${index + 1}`}
                onClick={() => {
                  setSaved(saved.filter(({ id }) => id !== signature.id));
                  void deleteSignature(signature.id);
                }}
              />
            </li>
          ))}
        </ul>
      )}
      <Pad
        ref={pad}
        colour={`#${colourToHex(inkColour(colour))}`}
        isSigned={isSigned}
        onSign={() => {
          setIsSigned(true);
          setProblem(null);
        }}
      />
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <Toggle
        label="Keep it in this browser for next time"
        isOn={keeps}
        onChange={(isOn) => {
          setKeeps(isOn);
          setKeepsSignatures(isOn);
        }}
      />
      <footer>
        <button
          type="button"
          className="button left"
          title="A photo or a scan of your signature on paper"
          onClick={() => {
            pickFile((file) => {
              // The file may be the one that is too much for the browser.
              editor.recovery
                .keepNow()
                .then(() => codecs.decodeImage([file]))
                .then(take, (error: unknown) => {
                  setProblem(openingProblem(error).join(' '));
                });
            }, 'image/*');
          }}
        >
          Import image…
        </button>
        <button type="button" className="button" disabled={!isSigned} onClick={clear}>
          Clear
        </button>
        <button
          type="button"
          className="button primary"
          disabled={!isSigned}
          onClick={() => {
            const { current } = pad;
            const pixels = current
              ?.getContext('2d')
              ?.getImageData(0, 0, current.width, current.height);
            if (pixels) take(fromImageData(pixels));
          }}
        >
          Insert
        </button>
      </footer>
    </Modal>
  );
}

/** Paper, and paper is white in both themes. */
function Pad({
  ref,
  colour,
  isSigned,
  onSign,
}: {
  readonly ref: React.RefObject<HTMLCanvasElement | null>;
  readonly colour: string;
  readonly isSigned: boolean;
  onSign(): void;
}) {
  const points = useRef<{ x: number; y: number }[]>([]);

  const at = (event: { clientX: number; clientY: number }): { x: number; y: number } => {
    const canvas = ref.current!;
    const box = canvas.getBoundingClientRect();
    return {
      x: ((event.clientX - box.left) * canvas.width) / box.width,
      y: ((event.clientY - box.top) * canvas.height) / box.height,
    };
  };
  const draw = (event: { clientX: number; clientY: number }): void => {
    const ctx = ref.current?.getContext('2d');
    if (!ctx) return;
    points.current.push(at(event));
    const last = points.current.slice(-3);
    const [a, b, c] = last;
    const middle = (p: { x: number; y: number }, q: { x: number; y: number }) =>
      [(p.x + q.x) / 2, (p.y + q.y) / 2] as const;
    ctx.strokeStyle = colour;
    ctx.lineWidth = PAD.nib * PAD.scale;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    // Through the middles, so that a quick flourish is a curve and not a polygon.
    if (a && b && c) {
      ctx.moveTo(...middle(a, b));
      ctx.quadraticCurveTo(b.x, b.y, ...middle(b, c));
    } else if (a && b) {
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(...middle(a, b));
    } else if (a) {
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(a.x, a.y);
    }
    ctx.stroke();
  };
  const finish = (): void => {
    const ctx = ref.current?.getContext('2d');
    const [a, b] = points.current.slice(-2);
    if (ctx && a && b) {
      ctx.beginPath();
      ctx.moveTo((a.x + b.x) / 2, (a.y + b.y) / 2);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    points.current = [];
  };
  const isDown = (event: PointerEvent): boolean =>
    event.currentTarget.hasPointerCapture(event.pointerId);

  return (
    <div className="pad">
      <canvas
        ref={ref}
        width={PAD.width * PAD.scale}
        height={PAD.height * PAD.scale}
        role="img"
        aria-label="Sign here"
        onPointerDown={(event) => {
          if (event.button !== 0 || points.current.length > 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          draw(event);
          onSign();
        }}
        onPointerMove={(event) => {
          if (!isDown(event)) return;
          const between = event.nativeEvent.getCoalescedEvents?.() ?? [];
          for (const step of between.length > 0 ? between : [event]) draw(step);
        }}
        onLostPointerCapture={finish}
      />
      <span className="pad-line" aria-hidden="true" />
      {!isSigned && (
        <span className="pad-hint" aria-hidden="true">
          Sign here
        </span>
      )}
    </div>
  );
}

/** A saved signature, drawn at its own size and shrunk by the page. */
function Ink({ picture }: { readonly picture: Bitmap }) {
  const host = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    host.current?.replaceChildren(pictureCanvas(picture));
  }, [picture]);
  return <span ref={host} />;
}
