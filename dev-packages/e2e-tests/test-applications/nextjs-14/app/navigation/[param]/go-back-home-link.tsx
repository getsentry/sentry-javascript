'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

export function GoBackHomeLink() {
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setHydrated(true);
  }, []);

  return (
    <Link href="/navigation" aria-disabled={!hydrated}>
      Go back home
    </Link>
  );
}
