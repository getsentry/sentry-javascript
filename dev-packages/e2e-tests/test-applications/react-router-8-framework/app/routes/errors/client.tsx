import { useEffect, useState } from 'react';
export default function ClientErrorPage() {
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);

  return (
    <div>
      <h1>Client Error Page</h1>
      <button
        id="throw-on-click"
        disabled={!hydrated}
        onClick={() => {
          throw new Error('¡Madre mía!');
        }}
      >
        Throw Error
      </button>
    </div>
  );
}
