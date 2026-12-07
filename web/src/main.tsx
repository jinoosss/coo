import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import { dropExpiredRequest } from './lib/adenaMobile';
import { WalletProvider } from './wallet/WalletContext';
import './index.css';

// An Adena app request whose answer never came keeps a link secret: gone once it expires.
dropExpiredRequest();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <WalletProvider>
      <App />
    </WalletProvider>
  </StrictMode>,
);
