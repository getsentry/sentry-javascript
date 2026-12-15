import { useEffect, useState } from 'react';
import { Form } from 'react-router';

export function clientAction() {
  throw new Error('Madonna mia! Che casino nella Client Action!');
}

export default function ClientActionErrorPage() {
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);

  return (
    <div>
      <h1>Client Error Action Page</h1>
      <Form method="post">
        <button id="submit" type="submit" disabled={!hydrated}>
          Submit
        </button>
      </Form>
    </div>
  );
}
