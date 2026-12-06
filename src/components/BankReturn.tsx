import { useEffect } from 'react';
import { translations, type Language } from '../i18n/translations';
import { desktopReturnUrl } from '../lib/bankReturn';
import { Card } from './ui/Card';
import { Button } from './ui/Button';

// The page of bank-return.html (entry: src/bankReturn.tsx). It opens the desktop
// app with the bank's answer, and shows the paste fallback in case it can't.
export default function BankReturn() {
  const lang: Language = /^(nb|nn|no)\b/i.test(navigator.language) ? 'nb' : 'en';
  const t = translations[lang].bankReturn;
  const target = desktopReturnUrl(window.location.search);

  useEffect(() => {
    document.documentElement.lang = lang;
    if (target) window.location.href = target;
  }, [lang, target]);

  return (
    <main className="min-h-dvh grid place-items-center p-6">
      <Card className="max-w-md w-full space-y-3">
        <h1 className="text-[20px]" style={{ fontFamily: 'var(--font-serif)' }}>{t.title}</h1>
        {target ? (
          <>
            <p className="text-[14px]">{t.opening}</p>
            <Button variant="primary" onClick={() => { window.location.href = target; }}>{t.openButton}</Button>
            <p className="text-[13px]" style={{ color: 'var(--text-2)' }}>{t.fallback}</p>
          </>
        ) : (
          <p className="text-[14px]">{t.noAnswer}</p>
        )}
      </Card>
    </main>
  );
}
