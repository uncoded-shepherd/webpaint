import { useEffect, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { useEditor } from '../editor.ts';
import { ColourPicker } from './ColourPicker.tsx';
import { IconButton } from './controls.tsx';
import type { DialogState, Message, Question } from './dialogs.ts';
import { AboutDialog, PagesHelpDialog, ShortcutsDialog, SmallerPdfDialog } from './HelpDialogs.tsx';
import { ImageSizeDialog } from './ImageSizeDialog.tsx';
import { Modal } from './Modal.tsx';
import { NewDialog } from './NewDialog.tsx';
import { SaveDialog } from './SaveDialog.tsx';
import { SignatureDialog } from './SignatureDialog.tsx';
import { RotateDialog } from './RotateDialog.tsx';

const SHOWN_FOR = 7000;

export function DialogHost() {
  const { dialogs } = useEditor();
  const pick = <T,>(read: (state: DialogState) => T): T => read(dialogs.getState());
  const open = useSyncExternalStore(dialogs.subscribe, () => pick((state) => state.open));
  const picking = useSyncExternalStore(dialogs.subscribe, () => pick((state) => state.picking));
  const message = useSyncExternalStore(dialogs.subscribe, () => pick((state) => state.message));
  const question = useSyncExternalStore(dialogs.subscribe, () => pick((state) => state.question));

  const close = (): void => {
    dialogs.close();
  };
  const reply = (isYes: boolean | null): void => {
    dialogs.reply(isYes);
  };
  const panel = ((): ReactNode => {
    switch (open) {
      case 'newPicture':
        return <NewDialog onClose={close} />;
      case 'imageSize':
        return <ImageSizeDialog onClose={close} />;
      case 'rotate':
        return <RotateDialog onClose={close} />;
      case 'save':
      case 'saveOptions':
        return <SaveDialog startsWithOptions={open === 'saveOptions'} onClose={close} />;
      case 'shortcuts':
        return <ShortcutsDialog onClose={close} />;
      case 'about':
        return <AboutDialog onClose={close} />;
      case 'smallerPdf':
        return <SmallerPdfDialog onClose={close} />;
      case 'pagesHelp':
        return <PagesHelpDialog onClose={close} />;
      case 'colorPicker':
        return <ColourPicker picking={picking} />;
      case 'signature':
        return <SignatureDialog onClose={close} />;
      case null:
        return null;
    }
  })();

  return (
    <>
      {panel}
      {question && <Ask question={question} onReply={reply} />}
      <div className="messages" role="alert">
        {message && <Toast key={message.id} message={message} />}
      </div>
    </>
  );
}

function Toast({ message }: { readonly message: Message }) {
  const { dialogs } = useEditor();
  useEffect(() => {
    const timer = setTimeout(() => {
      dialogs.dismissMessage();
    }, SHOWN_FOR);
    return () => {
      clearTimeout(timer);
    };
  }, [dialogs]);
  return (
    <div className="toast">
      <div>
        <strong>{message.text}</strong>
        {message.recovery && <span>{message.recovery}</span>}
      </div>
      <IconButton
        icon="close"
        label="Dismiss"
        onClick={() => {
          dialogs.dismissMessage();
        }}
      />
    </div>
  );
}

function Ask({
  question,
  onReply,
}: {
  readonly question: Question;
  onReply(isYes: boolean | null): void;
}) {
  // Enter must never throw anything away.
  const safe = question.danger === 'yes' ? 'no' : 'yes';
  const look = (which: 'yes' | 'no') => `button ${which === safe ? 'primary' : 'danger'}`;
  return (
    <Modal
      title={question.title}
      onClose={() => {
        onReply(null);
      }}
    >
      <p>{question.text}</p>
      <footer>
        <button
          type="button"
          className={look('no')}
          data-first={safe === 'no'}
          onClick={() => onReply(false)}
        >
          {question.no}
        </button>
        <button
          type="button"
          className={look('yes')}
          data-first={safe === 'yes'}
          onClick={() => onReply(true)}
        >
          {question.yes}
        </button>
      </footer>
    </Modal>
  );
}
