import React, { useState, useRef, useEffect } from "react";
import type { editor } from "monaco-editor";
const MonacoEditor = React.lazy(() => import('@monaco-editor/react'));

type FileItem = {
  uri: string;
  name: string;
  content: string;
  isLocal?: boolean; // 标记是否是用户选择的本地文件
};

export default function Editor() {

  const [files, setFiles] = useState<FileItem[]>([
    { uri: "mem://app.js", name: "app.js", content: "// 初始内存文件" },
    { uri: "mem://main.ts", name: "main.ts", content: `console.log("hello world");` },
  ]);
  const [activeUri, setActiveUri] = useState<string | null>(null);

  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const monacoRef = useRef<typeof import("monaco-editor") | null>(null);
  const modelCache = useRef<Map<string, editor.ITextModel>>(new Map());

  const getLanguage = (name: string) => {
    if (name.endsWith(".ts") || name.endsWith(".tsx")) return "typescript";
    if (name.endsWith(".js") || name.endsWith(".jsx")) return "javascript";
    if (name.endsWith(".json")) return "json";
    return "plaintext";
  };

  // 销毁全部缓存 model
  const disposeAllModels = () => {
    modelCache.current.forEach((m) => m.dispose());
    modelCache.current.clear();
  };

  // 按 uri 销毁单个 model
  const disposeModel = (uri: string) => {
    const m = modelCache.current.get(uri);
    if (m) {
      m.dispose();
      modelCache.current.delete(uri);
    }
  };

  const getOrCreateModel = (file: FileItem): editor.ITextModel | undefined => {
    const monaco = monacoRef.current;
    if (!monaco) return undefined;

    if (modelCache.current.has(file.uri)) {
      return modelCache.current.get(file.uri)!;
    }

    const lang = getLanguage(file.name);
    const monacoUri = monaco.Uri.parse(file.uri);
    const model = monaco.editor.createModel(file.content, lang, monacoUri);
    modelCache.current.set(file.uri, model);
    return model;
  };

  const switchFile = (uri: string) => {
    const editor = editorRef.current;
    const monaco = monacoRef.current;
    if (!editor || !monaco) return;

    const file = files.find((f) => f.uri === uri);
    if (!file) return;

    const model = getOrCreateModel(file);
    if (!model) return;

    editor.setModel(model);
    monaco.editor.setModelLanguage(model, getLanguage(file.name));
    setActiveUri(uri);
  };

  // 编辑器变更同步回 files
  const handleEditorChange = () => {
    const editor = editorRef.current;
    if (!editor) return;
    const model = editor.getModel();
    if (!model) return;
    const uri = model.uri.toString();
    const content = model.getValue();

    setFiles((prev) =>
      prev.map((f) => (f.uri === uri ? { ...f, content } : f))
    );
  };

  // 新增内存文件
  const addMemFile = () => {
    const name = `file-${Date.now()}.js`;
    const uri = `mem://${name}`;
    setFiles((prev) => [...prev, { uri, name, content: "// new file" }]);
    setTimeout(() => switchFile(uri), 0);
  };

  // 删除文件 + dispose model
  const removeFile = (uri: string) => {
    disposeModel(uri);
    setFiles((prev) => prev.filter((f) => f.uri !== uri));

    // 如果删的是当前激活文件，自动切到剩下第一个
    if (activeUri === uri) {
      const remaining = files.filter((f) => f.uri !== uri);
      const nextFile = remaining[0];
      if (nextFile) {
        setTimeout(() => switchFile(nextFile.uri), 0);
      } else {
        setActiveUri(null);
        editorRef.current?.setModel(null);
      }
    }
  };

  // 读取用户选中的本地真实文件
  const handleLocalFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList) return;
    const monaco = monacoRef.current;
    if (!monaco) return;

    for (const rawFile of Array.from(fileList)) {
      const content = await rawFile.text();
      // 构造唯一标识，这里用 blob url 或者自定义本地 uri
      const uri = `local://${rawFile.name}-${Date.now()}`;
      const newFile: FileItem = {
        uri,
        name: rawFile.name,
        content,
        isLocal: true,
      };
      setFiles((prev) => [...prev, newFile]);
      setTimeout(() => switchFile(uri), 0);
    }
    // 清空 input，方便重复选同一个文件
    e.target.value = "";
  };

  const handleMount = (editor: editor.IStandaloneCodeEditor, monaco: typeof import("monaco-editor")) => {

    // monaco.editor.defineTheme('my-theme', {
    //     base: 'vs-dark',
    //     inherit: true,
    //     rules: [],
    //     colors: {
    //         'editor.foreground': '#e6edf3', // 默认文字颜色
    //         'editor.background': '#1e1e1e', // 编辑器背景色
    //     },
    // })

    monaco.languages.registerCompletionItemProvider('javascript', {
            provideCompletionItems: (model, position) => {
                const word = model.getWordUntilPosition(position);
                const range = {
                  startLineNumber: position.lineNumber,
                  endLineNumber: position.lineNumber,
                  startColumn: word.startColumn,
                  endColumn: word.endColumn,
                };
                return {
                suggestions: [
                    {
                    label: 'console.log',
                    range,
                    kind: monaco.languages.CompletionItemKind.Function,
                    insertText: 'console.log(${1:value});',
                    insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet
                    }
                ]
                };
            }
    });

    //editor.foreground 控制默认文字颜色；代码中的关键字、字符串、注释等可能仍由语法高亮规则单独着色。如果也要修改这些颜色，可以添加 rules
    monaco.editor.defineTheme('myTheme', {
        base: 'vs',
        inherit: true,
        rules: [
            { token: 'comment', foreground: '6A9955' },
            { token: 'string', foreground: 'CE9178' },
            { token: 'keyword', foreground: '569CD6' },
        ],
        colors: {
            'editor.foreground': '#000000',
            'editor.background': '#EDF9FA',
            'editorCursor.foreground': '#8B0000',
            'editor.lineHighlightBackground': '#0000FF20',
            'editorLineNumber.foreground': '#008800',
            'editor.selectionBackground': '#88000030',
            'editor.inactiveSelectionBackground': '#88000015'
        }
    });
    monaco.editor.setTheme('myTheme');

    document.body.style.fontFamily = "'JetBrains Mono', 'Microsoft YaHei', 'PingFang SC', monospace";

    editor.addAction({
      id: 'format-document',
      label: '代码格式化',
      keybindings: [monaco.KeyMod.Alt | monaco.KeyMod.Shift | monaco.KeyCode.KeyF],
      run: (currentEditor) => currentEditor.getAction('editor.action.formatDocument')?.run(),
    });

    editor.addAction({
        id: 'save-shortcut',  // 唯一标识符
        label: '保存文件',    // 操作名称
        
        // 快捷键绑定：Ctrl+S/Cmd+S
        keybindings: [
            monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS
        ],
        
        // 快捷键触发函数
        run: function(editor) {
            console.log('触发保存操作');
            // 在此处添加保存逻辑
        }
    })

    editorRef.current = editor;
    monacoRef.current = monaco;
    const firstFile = files[0];
    if (firstFile) switchFile(firstFile.uri);
  };

  // 组件卸载清理
  useEffect(() => {
    return () => {
      disposeAllModels();
    };
  }, []);

  return (
    <div style={{ display: "flex", height: "100vh" }}>
      <div style={{ width: 220, background: "#1e1e1e", color: "#fff", padding: 8, display: "flex", flexDirection: "column", gap: 6 }}>
        <button onClick={addMemFile}>+ 新建内存文件</button>
        <label style={{ background: "#333", padding: 4, cursor: "pointer", textAlign: "center" }}>
          选择本地文件
          <input type="file" multiple style={{ display: "none" }} onChange={handleLocalFileSelect} />
        </label>
        <div style={{ flex: 1, overflow: "auto" }}>
          {files.map((file) => (
            <div
              key={file.uri}
              style={{
                display: "flex",
                justifyContent: "space-between",
                padding: "4px 6px",
                background: activeUri === file.uri ? "#37373d" : "transparent",
                cursor: "pointer",
              }}
              onClick={() => switchFile(file.uri)}
            >
              <span>{file.name}</span>
              <span
                onClick={(ev) => {
                  ev.stopPropagation();
                  removeFile(file.uri);
                }}
                style={{ color: "#f87171" }}
              >
                ×
              </span>
            </div>
          ))}
        </div>
      </div>

      <div style={{ flex: 1 }}>
        <MonacoEditor
          height="100%"
          theme="vs-dark"
          onMount={handleMount}
          onChange={handleEditorChange}
          options={{
             fontFamily: "monospace",
             minimap: {  
                    enabled: false,
                    scale: 10
                },  
                lineNumbers: 'on',  
                scrollBeyondLastLine: false,  
                hideCursorInOverviewRuler: true,  
                matchBrackets: 'never',  
                overviewRulerBorder: false,  
                renderLineHighlight: 'none',  
                wordWrap: 'on',  
                tabSize: 1,
                fontSize: 16,
                formatOnType: true,
                autoClosingBrackets: 'languageDefined',
          }}
        />
      </div>
    </div>
  );
}
