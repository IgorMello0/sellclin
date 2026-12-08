import { useLayoutEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';

export function ScrollToTop() {
  const { pathname, search, hash } = useLocation();
  const previousPathname = useRef<string>(undefined);

  useLayoutEffect(() => {
    const staysInSettings = pathname === '/configuracoes' && previousPathname.current === pathname;
    previousPathname.current = pathname;
    if (hash || staysInSettings) return;

    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  }, [pathname, search, hash]);

  return null;
}
