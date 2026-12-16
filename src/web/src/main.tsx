import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { ErrorBoundary } from './components/ErrorBoundary.js';
import { installPageErrorReporting } from './state/page-errors.js';
import './styles/tokens.css';
import './styles/global.css';
import './ui/ui.css';
import './styles/dashboard.css';
import './styles/pages/repos.css';
import './styles/pages/time.css';
import './styles/pages/cleanup.css';
import './styles/pages/accounts.css';
import './styles/pages/settings.css';
import './styles/pages/welcome.css';
import './styles/pages/start.css';
import './styles/pages/issues.css';
import './styles/pages/today.css';
import './styles/pages/inbox.css';
import './styles/pages/sessions.css';
import './styles/pages/session.css';
import './styles/pages/rail.css';
import './styles/pages/reviews.css';
import './styles/pages/plan.css';
import './styles/pages/plan-diagram.css';
import './styles/pages/plan-data-model.css';
import './styles/pages/plan-code.css';
import './styles/pages/plan-decisions.css';
import './styles/pages/plan-threads.css';
import './styles/pages/plan-result.css';
import './styles/pages/plan-focus.css';
import './styles/pages/tour.css';
import './styles/diff.css';
import './styles/review.css';
import './styles/hljs.css';

// What goes wrong in the page goes to the debug log (page-errors.ts): before, a render error left an empty window and no trace.
installPageErrorReporting();
const container = document.getElementById('root');
if (!container) throw new Error('No #root element found');
createRoot(container).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
