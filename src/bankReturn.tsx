// Entry for bank-return.html: the https page Enable Banking sends the browser to
// when the desktop app links a bank. It hands the bank's answer to the app over
// the headroom:// scheme (see lib/bankReturn.ts). No app state and no API calls:
// the page can be served by any Headroom, the public one included.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './fonts';
import './index.css';
import BankReturn from './components/BankReturn';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BankReturn />
  </StrictMode>,
);
