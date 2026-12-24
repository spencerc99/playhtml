// ABOUTME: Entry point for the extension options page.
// ABOUTME: Mounts the full settings experience into the options HTML page.

import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../styles/options.scss';
import "@fontsource/martian-mono/latin-400.css";
import "@fontsource/martian-mono/latin-500.css";
import "@fontsource/martian-mono/latin-600.css";
import "@fontsource/martian-mono/latin-700.css";
import { OptionsPage } from '../../components/OptionsPage';
import { followTheme } from '../../utils/theme';

followTheme();

const container = document.getElementById('root');
if (container) {
  const root = createRoot(container);
  root.render(<OptionsPage />);
}
