//基本
// import MonacoEditor from '@monaco-editor/react';

// function Editor() {
//   const code = `console.log("hello world");`;

//   return <MonacoEditor
//     height={'100vh'}
//     language={"typescript"}
//     theme='vs-dark'
//     options={{
//       fontSize: 18,
//       fontFamily: 'monospace',
//     }}
//     value={code}
//     path='main.ts'
//   />
// }

// export default Editor;


// import React, { useState } from 'react';
// import MonacoEditor from '@monaco-editor/react';

// function Editor() {
//   // 定义文档类型
//   const [docs, setDocs] = useState<{id: number;
//     name: string;
//     language: string;
//     content: string;}[]>([
//     { id: 1, name: 'script.js', language: 'javascript', content: "console.log('Hello');" },
//     { id: 2, name: 'style.css', language: 'css', content: "body { color: red; }" },
//     { id: 3, name: 'index.html', language: 'html', content: "<div>content</div>" }
//   ]);
  
//   const [activeDocId, setActiveDocId] = useState(1); // 当前活动文档ID

//   // 获取当前活动文档
//   const activeDoc = docs.find(doc => doc.id === activeDocId);

//   // 处理文档内容变更
//   const handleEditorChange = (newValue: string | undefined) => {
//     if (newValue === undefined) return;
//     setDocs(previousDocs => previousDocs.map(doc =>
//       doc.id === activeDocId ? { ...doc, content: newValue } : doc
//     ));
//   };

//   // 切换活动文档
//   const switchDoc = (docId:number) => {
//     setActiveDocId(docId);
//   };

//   return (
//     <div>
//       {/* 文档切换标签页 */}
//       <div style={{ display: 'flex' }}>
//         {docs.map(doc => (
//           <button 
//             key={doc.id} 
//             onClick={() => switchDoc(doc.id)}
//             style={{ fontWeight: activeDocId === doc.id ? 'bold' : 'normal' }}
//           >
//             {doc.name}
//           </button>
//         ))}
//       </div>

//       {/* Monaco 编辑器 */}
//       {activeDoc ? (
//         <MonacoEditor
//           height="80vh"
//           language={activeDoc.language}
//           value={activeDoc.content}
//           onChange={handleEditorChange}
//           options={{
//             minimap: { enabled: false },
//             automaticLayout: true
//           }}
//         />
//       ) : (
//         <div>未找到当前文档</div>
//       )}
//     </div>
//   );
// }

// export default Editor;


import React, { useState, useRef } from 'react';
import Editor from '@monaco-editor/react';

// 定义文件类型
interface FileItem {
  id: string;
  name: string;
  content: string;
  language: string;
}

function MultiDocEditor() {
  const [files, setFiles] = useState<FileItem[]>([]);
  const [activeFileId, setActiveFileId] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const activeFile = files.find(file => file.id === activeFileId);

  // 根据文件名获取语言
  const getLanguageFromFileName = (fileName: string): string => {
    const extension = fileName.split('.').pop()?.toLowerCase();
    switch (extension) {
      case 'js':
        return 'javascript';
      case 'tsx':
      case 'ts':
        return 'typescript';
      case 'json':
        return 'json';
      case 'less':
        return 'less';
      default:
        return 'text'; // 默认文本
    }
  };

  // 处理文件上传
  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const uploadedFiles = Array.from(event.target.files ?? []);
    event.target.value = '';
    if (uploadedFiles.length === 0) return;

    try {
      const newFiles = await Promise.all(uploadedFiles.map(async file => ({
        id: crypto.randomUUID(),
        name: file.name,
        content: await file.text(),
        language: getLanguageFromFileName(file.name),
      })));
      setFiles(prevFiles => [...prevFiles, ...newFiles]);
      setActiveFileId(newFiles.at(-1)?.id ?? null);
      setUploadError(null);
    } catch {
      setUploadError('文件读取失败，请重试。');
    }
  };

  // 更新文件内容
  const handleEditorChange = (value: string | undefined) => {
    if (activeFileId === null || value === undefined) return;
    console.log(value);
    setFiles(prevFiles => prevFiles.map(file =>
      file.id === activeFileId ? { ...file, content: value } : file,
    ));
  };

  // 关闭文件
  const handleCloseFile = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (activeFileId === id) {
      const index = files.findIndex(file => file.id === id);
      setActiveFileId((files[index - 1] ?? files[index + 1])?.id ?? null);
    }
    setFiles(prevFiles => prevFiles.filter(file => file.id !== id));
  };

  return (
    <div>
      <button onClick={() => fileInputRef.current?.click()}>上传文件</button>
      <input
        type="file"
        ref={fileInputRef}
        style={{ display: 'none' }}
        multiple
        onChange={handleFileUpload}
        accept=".js,.ts,.tsx,.json,.less"
      />
      {uploadError && <div role="alert">{uploadError}</div>}

      {/* 标签栏 */}
      <div style={{ display: 'flex' }}>
        {files.map(file => (
          <div
            key={file.id}
            style={{
              padding: '5px',
              border: file.id === activeFileId ? '1px solid blue' : '1px solid gray',
              cursor: 'pointer',
            }}
            onClick={() => setActiveFileId(file.id)}
          >
            {file.name}
            <span style={{ marginLeft: '10px' }} onClick={(e) => handleCloseFile(file.id, e)}>x</span>
          </div>
        ))}
      </div>

      {/* 编辑器 */}
      {activeFile && (
        <Editor
          height="90vh"
          path={activeFile.id}
          language={activeFile.language}
          value={activeFile.content}
          theme="vs-dark"
          onChange={handleEditorChange}
          options={{  
                // https://microsoft.github.io/monaco-editor/api/interfaces/monaco.editor.IEditorConstructionOptions.html  
                minimap: {  
                    enabled: false,  
                },  
                lineNumbers: 'on',  
                scrollBeyondLastLine: false,  
                hideCursorInOverviewRuler: true,  
                matchBrackets: 'never',  
                overviewRulerBorder: false,  
                renderLineHighlight: 'none',  
                wordWrap: 'on',  
                tabSize: 2,
                fontSize: 14,
            }}
        />
      )}
    </div>
  );
}

export default MultiDocEditor;
