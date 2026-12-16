'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

export function UserDetails({ id }: { id: string }) {
  const [results, setResults] = useState<unknown[]>([]);

  useEffect(() => {
    void Promise.all(
      ['profile', 'posts', 'friends'].map(part => fetch(`/api/user/${id}?part=${part}`).then(res => res.json())),
    ).then(setResults);
  }, [id]);

  return (
    <section>
      <pre id="client-results">{JSON.stringify(results)}</pre>
      <Link id="next-user" href={id === '456' ? '/users/123' : '/users/456'}>
        {id === '456' ? 'User 123' : 'User 456'}
      </Link>
    </section>
  );
}
