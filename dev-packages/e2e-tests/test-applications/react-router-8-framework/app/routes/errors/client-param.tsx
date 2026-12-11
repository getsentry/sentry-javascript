import { useEffect, useState } from 'react';
import type { Route } from './+types/client-param';

export default function ClientErrorParamPage({ params }: Route.ComponentProps) {
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);

  return (
    <div>
      <h1>Client Error Param Page</h1>
      <button
        id="throw-on-click"
        disabled={!hydrated}
        onClick={() => {
          throw new Error(`¡Madre mía de ${params['client-param']}!`);
        }}
      >
        Throw Error
      </button>
    </div>
  );
}
