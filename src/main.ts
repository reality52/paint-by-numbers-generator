// ─── Application Entry Point ────────────────────────────────────────
import './styles/main.css';
import { App } from './ui/app';

// Bootstrap the application
const root = document.getElementById('app');
if (!root) {
  throw new Error('Missing #app element');
}

const app = new App(root);
app.init();

// Register service worker for offline support
if ('serviceWorker' in navigator) {
  window.addEventListener('load', async () => {
    try {
      const registration = await navigator.serviceWorker.register('/sw.js', { type: 'module' });
      console.log('SW registered:', registration.scope);
    } catch (err) {
      console.warn('SW registration failed:', err);
    }
  });
}
