// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { initFlightRecorder } from './lib/flightRecorderInit';
import { createRoot } from 'react-dom/client';
import App from './App';
import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { TopicProvider } from './topic/TopicProvider';
import { CampColorTokens } from './topic/CampColorTokens';
import './styles.css';

initFlightRecorder();

const root = createRoot(document.getElementById('root')!);
// t/1972: the edge fills the topic provider with the built-in AI context; components read it through useTopic().
root.render(
  <TopicProvider topic={BUILTIN_AI_CONTEXT}>
    <CampColorTokens />
    <App />
  </TopicProvider>,
);
