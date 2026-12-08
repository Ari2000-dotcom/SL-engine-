import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.scss';
import './arc-bridge.scss';
import './terminal.scss';
import './desk-theme.scss';
import './simple.scss';
import './desk.scss';
import './flat.scss';
import './broker.scss';
import './workbench.scss';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
