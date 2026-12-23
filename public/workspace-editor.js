import {editor, KeyCode, KeyMod, Uri} from 'monaco-editor/editor/editor.api.js';
import 'monaco-editor/editor/contrib/find/browser/findController.js';
import 'monaco-editor/languages/definitions/register.all.js';
import 'monaco-editor/languages/features/json/register.js';

globalThis.MonacoEnvironment = {
  getWorker(_module, label) {
    const name = label === 'json' ? 'json.worker.js' : 'editor.worker.js';
    return new Worker(new URL(name, import.meta.url), {type: 'module'});
  },
};

export function createWorkspaceEditor(host, path, text, {label, compareLabels, onChange, onSave}) {
  const model = editor.createModel(text, undefined, Uri.file(path));
  const options = {
    automaticLayout: true, theme: 'vs-dark', fontSize: 13,
    minimap: {enabled: false}, scrollBeyondLastLine: false, wordWrap: 'on',
  };
  const editorPane = document.createElement('div');
  host.append(editorPane);
  const input = editor.create(editorPane, {...options, model, ariaLabel: label});
  const save = KeyMod.CtrlCmd | KeyCode.KeyS;
  input.addCommand(save, onSave);
  const change = model.onDidChangeContent(onChange);
  let comparison, comparisonPane, original;

  function closeComparison() {
    comparison?.setModel(null);
    comparison?.dispose();
    original?.dispose();
    comparisonPane?.remove();
    comparison = comparisonPane = original = null;
    editorPane.hidden = false;
  }

  return {
    value: () => model.getValue(undefined, true),
    compare(baseline) {
      if (baseline == null) {
        closeComparison();
        input.focus();
        return;
      }
      if (!comparison) {
        editorPane.hidden = true;
        host.append(comparisonPane = document.createElement('div'));
        original = editor.createModel(baseline, model.getLanguageId());
        comparison = editor.createDiffEditor(comparisonPane, {
          ...options, renderSideBySide: true, useInlineViewWhenSpaceIsLimited: true,
          originalEditable: false, renderMarginRevertIcon: false,
          originalAriaLabel: compareLabels[0], modifiedAriaLabel: compareLabels[1],
        });
        comparison.setModel({original, modified: model});
        comparison.getModifiedEditor().addCommand(save, onSave);
        comparison.focus();
      } else {
        original.setValue(baseline);
      }
    },
    dispose() {
      closeComparison();
      change.dispose();
      input.dispose();
      model.dispose();
      editorPane.remove();
    },
  };
}
