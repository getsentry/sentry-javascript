import { useEffect, useState } from 'react';

export default function ClickError() {
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    setHydrated(true);
  }, []);
  return (
    <div>
      <button
        disabled={!hydrated}
        onClick={() => {
          throw new Error('ClickError');
        }}
        id="click-error"
      >
        Throw error on click
      </button>
    </div>
  );
}
