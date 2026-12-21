import React from 'react';
import { createRoot } from 'react-dom/client';
import 'katex/dist/katex.min.css';
import App from './App.jsx';
import './style.css';
import './reading-workspace.css';
import './themes.css';
import './v2-layout.css';
import './notebook.css';

createRoot(document.getElementById('root')).render(<App />);
