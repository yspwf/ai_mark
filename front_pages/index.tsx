import React, { StrictMode, lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';

const root  = document.getElementById('root') as HTMLElement;

import './index.css';

// import App from './App1';
// import ChatComponent from './chat';
// import Virtual from './virtual/virtual';

// import UserRadarChart from './userRadarChart';
// import KnowledgeGraphChart from './knowledgeGraphChart';

import Editor from './editor/index';
import RQCenterClient from './RQCenterClient';

// import { DiffEditor } from '@monaco-editor/react';

// const App = () => {
//     const originalCode = 'const a = 1;';
//     const modifiedCode = 'const a = 2;';
    
//     return (
//         <DiffEditor
//         original={originalCode}
//         modified={modifiedCode}
//         height="500px"
//         language="javascript"
//         />
//     );
// }

// const DiffEditor = lazy(() =>
//   import("@monaco-editor/react").then((mod) => ({
//     default: mod.DiffEditor,
//   }))
// );

// // 使用
// function DiffPanel() {
//   return (
//     <Suspense fallback={<div>loading diff…</div>}>
//       <DiffEditor
//         original="const a = 1"
//         modified="const a = 2"
//         height="400px"
//         theme="vs-dark"
//       />
//     </Suspense>
//   );
// }

createRoot(root).render(
    <StrictMode>
        <RQCenterClient/>
        {/* <DiffPanel/> */}

        {/* <UserRadarChart/>
        <KnowledgeGraphChart/> */}
        {/* <App/> */}
        {/* <ChatComponent/> */}
        {/* <Virtual/> */}
    </StrictMode>
)