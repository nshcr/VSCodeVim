import * as assert from 'assert';
import * as vscode from 'vscode';

import { getAndUpdateModeHandler } from '../extension';
import { Mode } from '../src/mode/mode';
import { ModeHandler } from '../src/mode/modeHandler';
import { taskQueue } from '../src/taskQueue';
import { Configuration } from './testConfiguration';
import { setupWorkspace } from './testUtils';

// These are event-boundary tests: the supplied event is deliberately older
// than the editor's real selection. They do not simulate a physical mouse.
suite('Selection event ordering', () => {
  let editor: vscode.TextEditor;
  let handler: ModeHandler;
  const drain = async () => {
    await new Promise<void>((resolve) => taskQueue.enqueueTask(async () => resolve()));
  };

  setup(async () => {
    await setupWorkspace({ fileContent: ['0123456789'], forceNewFile: true });
    editor = vscode.window.activeTextEditor!;
    editor.selection = new vscode.Selection(0, 0, 0, 0);
    handler = (await getAndUpdateModeHandler())!;
    handler.syncCursors();
    await vscode.commands.executeCommand('type', { text: 'i' });
    await drain();
  });

  test('a delayed input caret cannot rewind the Normal cursor after Escape', async () => {
    editor.selection = new vscode.Selection(0, 4, 0, 4);
    await drain();
    handler.syncCursors();
    await vscode.commands.executeCommand('extension.vim_escape');
    await drain();
    assert.strictEqual(handler.vimState.currentMode, Mode.Normal);
    assert.strictEqual(editor.selection.active.character, 3);
    await handler.handleSelectionChange({
      textEditor: editor,
      selections: [new vscode.Selection(0, 4, 0, 4)],
      kind: vscode.TextEditorSelectionChangeKind.Command,
    });
    assert.strictEqual(handler.vimState.cursorStopPosition.character, 3);
    assert.strictEqual(editor.selection.active.character, 3);
  });

  test('an older selection with the opposite direction cannot overwrite the live typing range', async () => {
    editor.selection = new vscode.Selection(0, 5, 0, 2);
    await drain();
    await handler.handleSelectionChange({
      textEditor: editor,
      selections: editor.selections,
      kind: vscode.TextEditorSelectionChangeKind.Command,
    });
    await handler.handleSelectionChange({
      textEditor: editor,
      selections: [new vscode.Selection(0, 2, 0, 5)],
      kind: vscode.TextEditorSelectionChangeKind.Command,
    });
    assert.strictEqual(handler.vimState.currentMode, Mode.Insert);
    assert.strictEqual(handler.vimState.cursorStartPosition.character, 5);
    assert.strictEqual(handler.vimState.cursorStopPosition.character, 2);
    assert.ok(editor.selection.isReversed);
  });
});

suite('Mouse selection at end of line', () => {
  let editor: vscode.TextEditor;
  let handler: ModeHandler;

  setup(async () => {
    await setupWorkspace({
      fileContent: ['abc', 'x😀', '', 'def'],
      forceNewFile: true,
      // The test configuration normally overrides the Normal cursor to a line.
      config: {
        cursorStylePerMode: { ...new Configuration().cursorStylePerMode, normal: undefined },
      },
    });
    editor = vscode.window.activeTextEditor!;
    handler = (await getAndUpdateModeHandler())!;
  });

  const mouse = async (selection: vscode.Selection) => {
    await handler.handleSelectionChange({
      textEditor: editor,
      selections: [selection],
      kind: vscode.TextEditorSelectionChangeKind.Mouse,
    });
  };

  test('pointer jitter after clamping a click keeps the Normal block on the last character', async () => {
    await mouse(new vscode.Selection(0, 3, 0, 3));
    for (let i = 0; i < 2; i++) {
      await mouse(new vscode.Selection(0, 2, 0, 3));
      assert.strictEqual(handler.vimState.currentMode, Mode.Normal);
      assert.ok(editor.selection.isEmpty);
      assert.strictEqual(editor.selection.active.character, 2);
      assert.strictEqual(editor.options.cursorStyle, vscode.TextEditorCursorStyle.Block);
    }
  });

  test('a real drag back from the clamped position includes the final character', async () => {
    await mouse(new vscode.Selection(0, 3, 0, 3));
    await mouse(new vscode.Selection(0, 2, 0, 3));
    await mouse(new vscode.Selection(0, 2, 0, 0));
    assert.strictEqual(handler.vimState.currentMode, Mode.Visual);
    assert.strictEqual(editor.document.getText(editor.selection), 'abc');
  });

  test('a click on the last character can select it by dragging to EOL', async () => {
    await mouse(new vscode.Selection(0, 2, 0, 2));
    await mouse(new vscode.Selection(0, 2, 0, 3));
    assert.strictEqual(handler.vimState.currentMode, Mode.Visual);
  });

  test('a selection on another line does not inherit the EOL anchor', async () => {
    await mouse(new vscode.Selection(0, 3, 0, 3));
    await mouse(new vscode.Selection(3, 2, 3, 3));
    assert.strictEqual(handler.vimState.currentMode, Mode.Visual);
    assert.strictEqual(handler.vimState.cursorStartPosition.character, 2);
  });

  test('clamping respects the full final character and leaves empty lines at column zero', async () => {
    await mouse(new vscode.Selection(1, 3, 1, 3));
    assert.strictEqual(handler.vimState.cursorStopPosition.character, 1);
    await mouse(new vscode.Selection(1, 1, 1, 3));
    assert.strictEqual(handler.vimState.currentMode, Mode.Normal);
    await mouse(new vscode.Selection(2, 0, 2, 0));
    assert.ok(editor.selection.active.isEqual(new vscode.Position(2, 0)));
  });
});
