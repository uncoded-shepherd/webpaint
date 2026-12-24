import type { MouseEvent } from 'react';
import { useEffect } from 'react';
import { APP_NAME } from './brand.ts';
import { Canvas } from './chrome/Canvas.tsx';
import { ClosedAreasBar } from './chrome/ClosedAreasBar.tsx';
import { ContextMenu } from './chrome/ContextMenu.tsx';
import { DialogHost } from './chrome/DialogHost.tsx';
import { MenuBar } from './chrome/MenuBar.tsx';
import { PageStrip } from './chrome/PageStrip.tsx';
import { SelectionBar } from './chrome/SelectionBar.tsx';
import { StatusBar } from './chrome/StatusBar.tsx';
import { ToolNote } from './chrome/ToolNote.tsx';
import { ToolOptions } from './chrome/ToolOptions.tsx';
import { ToolRail } from './chrome/ToolRail.tsx';
import { useEditor } from './editor.ts';
import { useAppState } from './state/storeContext.ts';

export function App() {
  const editor = useEditor();
  const edge = useAppState((state) => state.railEdge);
  useEffect(() => editor.listen(), [editor]);

  // A mouse click leaves the keyboard on what was clicked, and the next Space or
  // arrow key would go there and not to the canvas. Keyboard users keep their place.
  const giveBackKeyboard = (event: MouseEvent): void => {
    if (event.detail === 0 || !(event.target instanceof Element)) return;
    if (event.target.closest('dialog, [role=menu], [role=menubar], .hex')) return;
    if (event.target.closest('button, label, input')) editor.view.focus();
  };

  return (
    <main aria-label={APP_NAME} className="app" data-rail={edge} onClick={giveBackKeyboard}>
      <h1 className="only-heard">{APP_NAME}</h1>
      <MenuBar />
      <ToolRail />
      <ToolOptions />
      <div className="stage">
        <Canvas />
        <SelectionBar />
        <ClosedAreasBar />
        <ToolNote />
      </div>
      <PageStrip />
      <StatusBar />
      <ContextMenu />
      <DialogHost />
    </main>
  );
}
